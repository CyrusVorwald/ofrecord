import type { z } from "zod";
import { type ApiVersion, FIRST_API_VERSION, type LaterApiVersion } from "./api-versions.ts";
import type { PermissionName, SensitiveReason } from "./lists.ts";
import type { RefusalCode } from "./refusal.ts";

type SafetyTier = 1 | 2 | 3 | 4;

/**
 * Every write is classified (ADR 0003): a `read` writes nothing, a `write` is soft data the service
 * writes directly, a `command` goes through the engine under the Case row lock and is never optimistic.
 */
type OperationKind = "read" | "write" | "command";

/** One registry entry emits a REST route, an OpenAPI operation, and an MCP tool. See docs/api-surface.md. */
export interface OperationDefinition<
  In extends z.ZodType = z.ZodType,
  Out extends z.ZodType = z.ZodType,
> {
  /** Kebab-case; the MCP tool name and the OpenAPI operationId. */
  name: string;
  group: string;
  kind: OperationKind;
  tier: SafetyTier;
  /**
   * For `decide` and `reconfirm`: the tier is 4 on review and approval Requirements and 3 on
   * submission and acknowledgement ones, resolved at runtime from the Requirement's kind.
   */
  tierByRequirementKind?: true;
  /**
   * For `start-case` and `decide` (A): the input may carry `check_overrides`, and with any it is
   * tier 4 and taken from a person only.
   */
  overridesChecks?: true;
  /**
   * For the commands that judge the Case as the caller saw it (`decide`, `reconfirm`, `set-fact`,
   * `waive-requirement`, `override-veto`, `reopen-requirement`): the web app sends the version its
   * screen showed as `expected_version`, which the server checks when sent (quality web C-12).
   */
  versioned?: true;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  /**
   * Answered without sign-in too, with what the deployment says of itself to anyone
   * (docs/security.md, What is answered without sign-in), and then with no `meta`: `get-meta`, so a
   * client can choose an API version before it holds a credential, as GitHub's `GET /versions` lets it.
   * It names what an unsigned request is answered, the deployment's facts, so no other operation
   * can be marked and answered get-meta's body by mistake (quality api A-9).
   */
  anonymous?: "deployment-meta";
  /** HTTP status of a success; 200 when absent. */
  status?: 200 | 201 | 202;
  /**
   * Under `/api/v1`. Fields in braces name input fields sent in the path; the rest travel in the
   * query on GET and in the JSON body otherwise.
   */
  path: string;
  input: In;
  output: Out;
  permissions: readonly PermissionName[];
  /**
   * Permissions some inputs need beyond `permissions`, which the handler checks (wave 7, eow-c
   * C5): a bulk form's `project.export`, as a package of several cases needs. An App granted the
   * operation holds them with it, as it holds `permissions`, so asking for the operation asks for
   * them.
   */
  bulkPermissions?: readonly PermissionName[];
  /**
   * Whom the handler refuses with 403 beyond `permissions`, one sentence, so the status is
   * documented where the contract alone cannot say it: an export read by its requester, refused to
   * anyone else who holds its link (clarity review, minor 10).
   */
  forbidden?: string;
  /**
   * Plain-language template for tiers 2 to 4: `{field}` reads the input, and `{difference}` says
   * what the command does, as the rest of the sentence the template opens ("{outcome} {difference}":
   * "Approve satisfies Budget review.").
   */
  confirmation?: string;
  /** Refusal codes the operation can answer with 422, beyond the uniform errors. */
  errors?: readonly RefusalCode[];
  /**
   * How a write meets an archived project: `allowed`, or else it lists `project-archived`, refused
   * at the registry before its handler when its input names the project, and by its handler after
   * the read otherwise; every write says one, never both.
   */
  archived?: "allowed";
  /** Reaches a port that can be away, such as a document source: answers 503 while it is. */
  unavailable?: true;
  /** Is held to a limit per person: answers 429 `too_many_requests` past it, with its wait. */
  limited?: true;
  /**
   * The API version the operation arrived in (ADR 0015); the first API version when absent. An
   * operation added after a snapshot carries a later one, or `pnpm api:compat` refuses it.
   */
  since?: LaterApiVersion;
  /** Set once the operation is deprecated: from when, its sunset, and what replaces it. */
  deprecation?: { since: ApiVersion; sunset: string | null; replacement: string | null };
  /**
   * Only the person's own session on OfRecord's pages calls it (ADR 0013, sections 4 to 6): sending
   * or editing their Draft, opening one for audit, and recording that they opened a case. An
   * outside client is refused it, so an MCP client is never listed it (docs/api-surface.md, MCP:
   * never listed and then refused).
   */
  ownPagesOnly?: true;
  /**
   * A write that takes `dry_run` (owner, 24 October): run as its caller and
   * rolled back, answering what it would answer, so a form the browser refused hears in one round
   * what only the server knows. Only a write whose whole effect is rows in its own transaction
   * takes it: no `prepare`, no outside call, no storage or signed link, not a recorded read (tier
   * 1), not `ownPagesOnly` (`registry/dry-run.test.ts` holds this). Every other write refuses
   * `dry_run`; a command's dry run is the engine's preview, a mechanism of its own.
   */
  dryRun?: true;
  /** Ends or removes something: MCP `destructiveHint`. */
  destructive?: true;
  /**
   * Calling it again with the same input changes nothing more: MCP `idempotentHint`. Said of the
   * updates that set fields to values and the marks that only move one way.
   */
  idempotent?: true;
  /**
   * Why a tier 2 operation is sensitive (2b), drafted for the assistant and outside clients and
   * refused to an App its Installation was not granted (ADR 0013, section 3): each reason it has,
   * never fewer than one. `access` is never loosened, and `outside` makes the MCP tool open-world.
   * Absent on a 2a operation; every other tier's mode follows from the tier (`assistantOf`).
   */
  sensitive?: readonly [SensitiveReason, ...SensitiveReason[]];
  /**
   * Input fields a secret travels in, an access code (wave 7): never stored, and in the hash an
   * idempotency key keeps of the request only through scrypt salted by that key, so a stored row is
   * as slow to try guesses against as the secret's own hash.
   */
  secret?: readonly string[];
  /**
   * Names the operation had before a rename or merge (ADR 0015, section 10): an MCP client calling
   * one is answered by this operation, with a warning. Never listed as tools.
   */
  aliases?: readonly string[];
  description: string;
}

/**
 * Whether only a person may call the operation: a fixed tier 4, or reasons to submit past a held
 * Check in `input`; with no input, whether some input may need a person.
 */
export const personOnly = (
  op: Pick<OperationDefinition, "tier" | "tierByRequirementKind" | "overridesChecks">,
  input?: { check_overrides?: unknown },
) =>
  (op.tier === 4 && !op.tierByRequirementKind) ||
  (op.overridesChecks === true && (input === undefined || input.check_overrides !== undefined));

/** Why anyone else is refused: submitting past a held Check, or anything else only a person does. */
export const personOnlyMessage = (op: Pick<OperationDefinition, "overridesChecks">) =>
  op.overridesChecks ? "Only a person can submit past a check." : "Only a person can do this.";

/** What a client sends to an operation and what it answers, typed from its contract. */
export type InputOf<D extends OperationDefinition> = z.input<D["input"]>;
export type OutputOf<D extends OperationDefinition> = z.output<D["output"]>;

/** The input fields a path template names, in order. */
export const pathFields = (path: string): string[] =>
  [...path.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1] as string);

/**
 * One operation's public contract: every field of its registry entry but the handler and where its
 * permission check happens, which the service adds when it implements it. The identity, typed so
 * the name, path, and schemas keep their literal types for clients.
 */
export const contract = <const D extends OperationDefinition>(definition: D): D => definition;

/** The API version an operation arrived in: its own `since`, else the first API version. */
export const sinceOf = (op: OperationDefinition): ApiVersion => op.since ?? FIRST_API_VERSION;

/**
 * What the assistant and an outside client may do with an operation by themselves (ADR 0013,
 * section 3; docs/api-surface.md, The assistant and MCP clients): `direct` for tier 1 and 2a, `draft`
 * for 2b and tier 3, `person` for tier 4. `decide` and `reconfirm` are `person`, since their tier is
 * 4 on the Requirements a judgement is made on.
 */
export type AssistantMode = "direct" | "draft" | "person";

export const assistantOf = (op: Pick<OperationDefinition, "tier" | "sensitive">): AssistantMode => {
  if (op.tier === 4) return "person";
  if (op.tier === 3) return "draft";
  return op.sensitive ? "draft" : "direct";
};

/** Whether the operation reaches someone or something outside the Organization: MCP `openWorldHint`. */
export const reachesOutsideAlways = (op: Pick<OperationDefinition, "sensitive">): boolean =>
  op.sensitive?.includes("outside") ?? false;
