import { z } from "zod";
import { PermissionDecision, RuleRef } from "../drafts.ts";
import { APP_SLUG_PATTERN, answeredInstant, definitionRef, named, rowId, slug } from "../inputs.ts";
import { channelKinds, channelModes, permissionEffects, ruleLayers } from "../lists.ts";
import { contract } from "../registry.ts";

/**
 * Permission rules and modes (ADR 0013, section 9; docs/api-surface.md, Permission rules): what the
 * assistant and outside clients may do by themselves, in three layers, the Organization's (the
 * managed one), a Project's, and a person's, each lower layer only tightening. A rule matches
 * registry names and structured fields, never text, and carries example acts checked when it is
 * saved. `explain-permission` answers what the write path would decide, by the same code.
 */

/**
 * A channel a rule or an explanation names: a kind, or one client's or one App's channel, which
 * every kind but the assistant has (`mcp:<client>`, `api:<client>`, `app:<slug>`); an App's by
 * the App slug's own rule (schemas E-1).
 */
const channel = z
  .string()
  .regex(
    new RegExp(
      `^(${[
        ...channelKinds,
        ...channelKinds
          .filter((k) => k !== "assistant")
          .map((k) => `${k}:${k === "app" ? APP_SLUG_PATTERN : "[a-z0-9-]{1,48}"}`),
      ].join("|")})$`,
    ),
    "That is not a channel.",
  );

/** A registry name, as a rule and an explanation name one operation. */
const REGISTRY_NAME = "[a-z][a-z0-9-]{0,63}";
const operation = z.string().regex(new RegExp(`^${REGISTRY_NAME}$`), "That is not an operation.");

/** An operation a rule names: a registry name, `group:<group>`, or `*` for every operation. */
const operationName = z
  .string()
  .regex(new RegExp(`^(\\*|group:[a-z-]{1,40}|${REGISTRY_NAME})$`), "That is not an operation.");

/** An input field, or one value of an object input by its key, `values.amount` (static review N3). */
const fieldName = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,63}(\.[a-z][a-z0-9_-]{0,63})?$/, "That is not a field.");
/** A process by its slug, as create-process takes it (schemas A-1). */
const processSlug = slug;

/** An act a rule's author expects it to decide one way, checked when the rule is saved. */
const RuleExample = z
  .strictObject({
    operation,
    channel,
    project_id: rowId.optional(),
    process: processSlug.optional(),
    fields: z.array(fieldName).max(50).optional(),
    expect: z.enum(permissionEffects),
  })
  .meta({ id: "PermissionRuleExample" });

/**
 * An example as a saved rule holds it, read back with no request rule on its channel or process, so
 * a rule saved before those rules tightened still lists (review 3).
 */
const StoredRuleExample = RuleExample.extend({
  channel: z.string(),
  process: z.string().optional(),
}).meta({ id: "StoredPermissionRuleExample" });

const PermissionRule = z
  .object({
    rule_id: z.string(),
    version: z.int(),
    layer: z.enum(ruleLayers),
    project_id: z.string().nullable(),
    owner_actor_id: z.string().nullable(),
    effect: z.enum(permissionEffects),
    name: z.string(),
    operations: z.array(z.string()),
    channels: z.array(z.string()),
    processes: z.array(z.string()),
    fields: z.array(z.string()),
    judge_required: z.boolean(),
    examples: z.array(StoredRuleExample),
    removed: z.boolean(),
    /** Set on the rule that is an App's Installation's grants, which only its Installation changes. */
    installation_id: z.string().nullable(),
    created_at: answeredInstant,
    created_by_actor_id: z.string(),
  })
  .meta({ id: "PermissionRule" });

const PermissionMode = z
  .object({
    layer: z.enum(ruleLayers),
    project_id: z.string().nullable(),
    owner_actor_id: z.string().nullable(),
    channel_kind: z.enum(channelKinds),
    /** The Organization's: the modes lower layers may choose from. A Project's or a person's: its choice. */
    modes: z.array(z.enum(channelModes)),
  })
  .meta({ id: "PermissionMode" });

/** Where a rule or a mode is set: the Organization, a Project, or the caller's own. */
const layerInput = {
  layer: z.enum(ruleLayers),
  /** The Project, at the project layer only. */
  project_id: rowId.optional(),
};

export const listPermissionRules = contract({
  name: "list-permission-rules",
  group: "permissions",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/permission-rules",
  input: z.strictObject({}),
  output: z.object({ rules: z.array(PermissionRule), modes: z.array(PermissionMode) }),
  permissions: [],
  description:
    "The permission rules in force for the assistant and outside clients, each at its newest version, and each layer's mode per channel: the organization's and every project's, and the caller's own.",
});

export const savePermissionRule = contract({
  name: "save-permission-rule",
  group: "permissions",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  method: "POST",
  path: "/permission-rules",
  status: 201,
  input: z
    .strictObject({
      /** The rule a new version replaces; absent for a new rule. */
      rule_id: rowId.optional(),
      /**
       * The rule's version when its editor opened, required with `rule_id`; a save over a newer one
       * is refused (runtime R1-6).
       */
      base_version: z.int().min(1).optional(),
      ...layerInput,
      effect: z.enum(permissionEffects),
      name: named(),
      operations: z.array(operationName).min(1).max(100),
      channels: z.array(channel).max(20).optional(),
      processes: z.array(processSlug).max(50).optional(),
      fields: z.array(fieldName).max(50).optional(),
      judge_required: z.boolean().optional(),
      examples: z.array(RuleExample).min(1).max(20),
    })
    // An edit names the version it was made from, as GitHub's contents API takes a file's `sha`
    // to update it: a rule changes who may act, so no edit saves over one it never saw (R1-6).
    .refine((v) => v.rule_id === undefined || v.base_version !== undefined, {
      path: ["base_version"],
      error: "Say which version you edited.",
      // Judged beside the other fields' problems, so all come back at once.
      when: ({ issues }) =>
        !issues.some((i) => ["rule_id", "base_version"].includes(String(i.path?.[0]))),
    })
    // The same rule in the schema a client reads (JSON Schema `dependentRequired`), which a
    // refinement alone leaves out of the generated document and the MCP tool's input.
    .meta({ dependentRequired: { rule_id: ["base_version"] } }),
  output: PermissionRule,
  permissions: [],
  confirmation: "Save the rule {name}.",
  archived: "allowed",
  errors: ["permission-rule-changed"],
  description:
    "Saves a permission rule as a new version: the organization's under org.manage, a project's under project.manage there, or the caller's own. A lower layer may only tighten, so a rule that would loosen what the layer above set is refused, naming it. Each example must get the effect it expects from the whole set with this rule in it, or the rule is refused. A removed rule is not saved again. An edit, with `rule_id`, names `base_version`, the version it was made from, and is refused when another version was saved since. A rule changes who may act, so its edit must name its base, where a policy, form or process version's `base_version_id` stays optional.",
});

export const removePermissionRule = contract({
  name: "remove-permission-rule",
  group: "permissions",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  destructive: true,
  method: "POST",
  path: "/permission-rules/{rule_id}/remove",
  input: z.strictObject({ rule_id: rowId }),
  output: PermissionRule,
  permissions: [],
  confirmation: "Remove this rule.",
  archived: "allowed",
  description:
    "Removes a permission rule by saving a version that matches nothing, so the record still names every version an act was decided by.",
});

export const setPermissionMode = contract({
  name: "set-permission-mode",
  group: "permissions",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  idempotent: true,
  method: "POST",
  path: "/permission-modes",
  input: z.strictObject({
    ...layerInput,
    channel_kind: z.enum(channelKinds),
    /**
     * The organization's: the modes a project or a person may choose from. A project's or a
     * person's: one mode from that set, no looser than the layer above; none clears the choice.
     */
    modes: z.array(z.enum(channelModes)).max(3),
  }),
  output: z.object({ modes: z.array(PermissionMode) }),
  permissions: [],
  confirmation: "Change how the assistant and outside clients may act.",
  archived: "allowed",
  description:
    "Sets a layer's mode for the assistant, MCP clients, or REST OAuth clients: read only, draft every write, or the default tiers. The organization names the modes lower layers may choose; a project or a person picks one of them, never looser than the layer above. Sending a draft never changes a mode.",
});

export const explainPermission = contract({
  name: "explain-permission",
  group: "permissions",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/permission-rules/explain",
  input: z.strictObject({
    operation,
    channel,
    project_id: rowId.optional(),
    process: processSlug.optional(),
    /** The input fields the act would set, separated by commas. */
    fields: z
      .string()
      .regex(/^[a-z0-9_,.-]{0,800}$/, "Name fields separated by commas.")
      .optional(),
    /**
     * For `decide` and `reconfirm`: the Case and Requirement the act names, whose kind sets its tier,
     * 3 on a submission or acknowledgement and 4 on a review or approval, as the write path reads
     * it (static review N2); a judgement when absent.
     */
    case_id: rowId.optional(),
    requirement_id: definitionRef.optional(),
  }),
  output: PermissionDecision.extend({
    /** Each layer's part: its mode for the channel and the rules of it that matched. */
    chain: z.array(
      z.object({
        layer: z.string(),
        mode: z.enum(channelModes).nullable(),
        rules: z.array(RuleRef),
      }),
    ),
    /** The decision as a sentence. */
    sentence: z.string(),
  }),
  permissions: [],
  description:
    "What the assistant or an outside client calling an operation as the caller would get, act, draft, or deny, with why, the rule that decided it, every rule that matched, and each layer's part. The same code decides a real call. The tiers' own findings about an input, such as free text, are not read here.",
});

export const permissionContracts = [
  listPermissionRules,
  savePermissionRule,
  removePermissionRule,
  setPermissionMode,
  explainPermission,
] as const;
