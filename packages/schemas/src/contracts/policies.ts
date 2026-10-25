import { z } from "zod";
import { since } from "../api-versions.ts";
import { isoDate, named, nullableProject, rowId, slug, versionReason } from "../inputs.ts";
import { page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { published, versionedHeader } from "./forms.ts";

/** Policies (docs/api-surface.md): versioned governing texts with the dates each was in force. */
export const PolicyRow = z
  .object({
    id: z.string(),
    project_id: z.string().nullable(),
    ...versionedHeader,
    citation: z.string().nullable(),
  })
  .meta({ id: "PolicyRow" });

export const PolicyVersionRow = z
  .object({
    id: z.string(),
    policy_id: z.string(),
    version_number: z.int(),
    text: z.string(),
    effective_from: z.iso.date(),
    effective_until: z.iso.date().nullable(),
    source_url: z.string().nullable(),
    /** The earlier version it was restored from, whose text it copied (wave 7, AU-3); null otherwise. */
    restored_from_version_id: since(z.string().nullable(), "2026-10-21"),
    ...published,
  })
  .meta({ id: "PolicyVersionRow" });

export const listPolicies = contract({
  name: "list-policies",
  group: "policies",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/policies",
  input: z.strictObject({ project_id: nullableProject, ...pageInput }),
  output: page(PolicyRow),
  permissions: ["project.read"],
  description: "The policies the caller can see.",
});

export const getPolicy = contract({
  name: "get-policy",
  group: "policies",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/policies/{policy_id}",
  input: z.strictObject({ policy_id: rowId, as_of: isoDate.optional() }),
  output: z.object({
    policy: PolicyRow,
    /** The version in force on the day, or the current one when no day is given. */
    version: PolicyVersionRow.nullable(),
    versions: z.array(PolicyVersionRow),
  }),
  permissions: ["project.read"],
  description: "One policy with the version in force on a day and every version it has had.",
});

export const createPolicy = contract({
  name: "create-policy",
  group: "policies",
  kind: "write",
  dryRun: true,
  tier: 2,
  method: "POST",
  path: "/policies",
  input: z.strictObject({
    project_id: nullableProject,
    name: named(),
    slug,
    citation: named("citation").optional(),
  }),
  output: PolicyRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Create the policy {name}.",
  errors: ["project-archived"],
  description: "Creates a policy; its text arrives with its first version.",
});

export const savePolicyVersion = contract({
  name: "save-policy-version",
  group: "policies",
  kind: "write",
  dryRun: true,
  tier: 2,
  sensitive: ["text"],
  method: "POST",
  path: "/policies/{policy_id}/versions",
  input: z
    .strictObject({
      policy_id: rowId,
      text: z.string({ error: "Enter the text." }).trim().min(1, "Enter the text."),
      effective_from: isoDate,
      effective_until: isoDate.nullable().optional(),
      source_url: z.httpUrl("Enter a web address, such as https://example.gov/policy.").optional(),
      /**
       * The latest version of this Policy when the editor opened (null for none): a save after
       * another was saved since is refused, so two editors never save over each other unseen (wave
       * 7, AUT-X3). Absent, nothing is refused.
       */
      base_version_id: since(rowId.nullable().optional(), "2026-10-21"),
      /** The earlier version of this policy the text was restored from (wave 7, AU-3). */
      restored_from_version_id: since(rowId.optional(), "2026-10-21"),
      /** Why this version is published, kept with it (wave 7, AU-13); blank or absent is none. */
      reason: since(versionReason, "2026-10-21"),
    })
    .refine((v) => !v.effective_until || v.effective_until > v.effective_from, {
      path: ["effective_until"],
      message: "The version must end after it starts.",
      // Judged beside the other fields' problems once both days are days, so all come back at once.
      when: ({ issues }) =>
        !issues.some((i) => ["effective_from", "effective_until"].includes(String(i.path?.[0]))),
    }),
  output: PolicyVersionRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Publish a new version of the policy, in force from {effective_from}.",
  errors: ["policy-archived", "policy-changed", "project-archived"],
  description:
    "Saves a new policy version with the dates it is in force and makes it current; with `base_version_id`, refuses the save when another version was saved since.",
});

export const renamePolicy = contract({
  name: "rename-policy",
  group: "policies",
  kind: "write",
  dryRun: true,
  tier: 2,
  since: "2026-10-21",
  method: "PATCH",
  path: "/policies/{policy_id}",
  input: z.strictObject({ policy_id: rowId, name: named() }),
  output: PolicyRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Rename the policy to {name}.",
  errors: ["project-archived"],
  idempotent: true,
  description:
    "Renames a policy. Its slug, which requirements cite it by, and its versions stay; decisions keep the versions they were made under.",
});

export const archivePolicy = contract({
  name: "archive-policy",
  group: "policies",
  kind: "write",
  tier: 2,
  sensitive: ["removes"],
  since: "2026-10-21",
  method: "POST",
  path: "/policies/{policy_id}/archive",
  input: z.strictObject({ policy_id: rowId }),
  output: PolicyRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Archive the policy. No requirement can cite it.",
  errors: ["policy-in-use", "project-archived"],
  destructive: true,
  idempotent: true,
  description:
    "Archives a policy, so no requirement can cite it; refused while a requirement of the current version of a process that is not archived does, naming each. Its versions and the decisions made under them stay readable.",
});

export const restorePolicy = contract({
  name: "restore-policy",
  group: "policies",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  path: "/policies/{policy_id}/restore",
  input: z.strictObject({ policy_id: rowId }),
  output: PolicyRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Bring the policy back.",
  errors: ["project-archived"],
  idempotent: true,
  description: "Brings an archived policy back, so requirements can cite it again.",
});

export const policyContracts = [
  listPolicies,
  getPolicy,
  createPolicy,
  savePolicyVersion,
  renamePolicy,
  archivePolicy,
  restorePolicy,
];
