import { assistantOf, type DraftReason } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { confirmationText } from "../cases/confirmation.ts";
import type { Operation } from "../registry/definition.ts";
import { one, type Tx } from "../session/index.ts";

/**
 * The tiers at the boundary (ADR 0013, section 3; docs/api-surface.md, Safety tiers): which channels
 * are outside clients, and why the registry alone holds an operation for a person. The gateway
 * (gateway.ts) reads these with the findings, the channel's mode, and the permission rules.
 */

/** The channels of a client OfRecord does not run: an MCP client, `mcp:<client>`, or a REST OAuth one, `api:<client>`. */
export const isOutsideClient = (channel: string): boolean =>
  channel.startsWith("mcp:") || channel.startsWith("api:");

/** Why a sensitive tier 2 operation (2b) is drafted, from the closed list (DECISIONS.md). */
const sensitiveReasons: Partial<Record<string, DraftReason>> = {
  "invite-external-participant": "outside",
  "send-notice-again": "outside",
  "create-webhook": "outside",
  "update-webhook": "outside",
  "redeliver-webhook": "outside",
  "ping-webhook": "outside",
  "create-comment": "text",
  "update-comment": "text",
  "save-policy-version": "text",
  "save-process-version": "irreversible",
  "save-form-version": "irreversible",
  "enable-template": "irreversible",
  "recompute-deadlines": "irreversible",
  // Access changes that also end something: access, which nothing loosens, not a removal.
  "revoke-oauth-client": "access",
  "disconnect-connection": "access",
  "remove-permission-rule": "access",
  "remove-chat-workspace": "access",
  "uninstall-app": "access",
};

/** Why the tiers alone hold an operation for a person, or nothing when they let it act. */
export function tierReasons(op: Operation): DraftReason[] {
  const mode = assistantOf(op);
  if (mode === "person") return ["judgement"];
  if (op.tier === 3) return ["command"];
  if (mode === "draft")
    return [sensitiveReasons[op.name] ?? (op.destructive ? "removes" : "access")];
  return [];
}

/**
 * The kind of the Requirement a `decide` or `reconfirm` acts on, which sets its tier: 4 on a review
 * or an approval, 3 otherwise. Null when the input names none the caller can read.
 */
export async function requirementKindOf(
  tx: Tx,
  op: Pick<Operation, "name">,
  input: Record<string, unknown>,
): Promise<string | null> {
  const found =
    op.name === "reconfirm"
      ? await one<{ kind: string }>(
          tx,
          sql`SELECT r.kind FROM decisions d JOIN case_requirements r ON r.id = d.case_requirement_id
               WHERE d.id = ${String(input.decision_id)}`,
        )
      : await one<{ kind: string }>(
          tx,
          sql`SELECT kind FROM case_requirements WHERE case_id = ${String(input.case_id)} AND requirement_id = ${String(input.requirement_id)}`,
        );
  return found?.kind ?? null;
}

export const judgementKinds = new Set(["review", "approval"]);

/** The confirmation a held write shows: its template filled from its input. */
export const confirmationOf = (op: Operation, input: Record<string, unknown>): string =>
  confirmationText(
    op.confirmation ?? "",
    Object.fromEntries(
      Object.entries(input).filter(
        (e): e is [string, string | number] => typeof e[1] === "string" || typeof e[1] === "number",
      ),
    ),
  );
