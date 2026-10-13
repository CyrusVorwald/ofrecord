import type { z } from "zod";
import { type ApiVersion, FIRST_API_VERSION } from "./api-versions.ts";
import type { PermissionName } from "./lists.ts";
import type { RefusalCode } from "./refusal.ts";

/** One registry entry emits a REST route, an OpenAPI operation, and an MCP tool. See docs/api-surface.md. */
type SafetyTier = 1 | 2 | 3 | 4;

/**
 * Every write is classified (ADR 0003): a `read` writes nothing, a `write` is soft data the service
 * writes directly, a `command` goes through the engine under the Case row lock and is never optimistic.
 */
type OperationKind = "read" | "write" | "command";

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
  method: "GET" | "POST" | "PATCH" | "DELETE";
  /**
   * Answered without sign-in too, with what the deployment says of itself to anyone
   * (docs/security.md, What is answered without sign-in), and then with no `meta`: `get-meta`, so a
   * client can choose an API version before it holds a credential, as GitHub's `GET /versions` lets it.
   */
  anonymous?: true;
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
   * Plain-language template for tiers 2 to 4: `{field}` reads the input, and `{difference}` says
   * what the command does, as the rest of the sentence the template opens ("{outcome} {difference}":
   * "Approve satisfies Budget review.").
   */
  confirmation?: string;
  /** Refusal codes the operation can answer with 422, beyond the uniform errors. */
  errors?: readonly RefusalCode[];
  /**
   * A write or command whose input names a project is refused `project-archived` in an archived
   * one, at the registry, before its handler; `allowed` exempts it, and any write that names no
   * project declares it too, so every write says how it meets an archived project.
   */
  archived?: "allowed";
  /** Reaches a port that can be away, such as a document source: answers 503 while it is. */
  unavailable?: true;
  /**
   * The API version the operation arrived in (ADR 0019); the first API version when absent. An
   * operation added after a snapshot carries a later one, or `pnpm api:compat` refuses it.
   */
  since?: ApiVersion;
  /** Set once the operation is deprecated: from when, its sunset, and what replaces it. */
  deprecation?: { since: ApiVersion; sunset: string | null; replacement: string | null };
  /** Ends or removes something: MCP `destructiveHint`. */
  destructive?: true;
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
export const sinceOf = (op: Pick<OperationDefinition, "name" | "since">): ApiVersion =>
  op.since ?? FIRST_API_VERSION;
