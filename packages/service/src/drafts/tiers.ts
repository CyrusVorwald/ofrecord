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

/**
 * The channels the gateway decides (ADR 0013, section 2; ADR 0014, section 1): the assistant, an
 * outside client (`isClientChannel`), and an App acting through its Installation (`app:<slug>`). A
 * person's own channels (`web`, `email`, `teams`, `slack`) and OfRecord's own (`system`, `import`,
 * `check`, `fac`, an API token's `api`) are not gated.
 */
export const isGatedChannel = (channel: string): boolean =>
  channel === "assistant" || isClientChannel(channel) || channel.startsWith("app:");

/**
 * An outside client's channel, which a token it holds identifies: an MCP client's `mcp:<client>`,
 * or ADR 0013's REST OAuth client's `api:<client>`, which is not built and which the Channel schema
 * cannot hold yet; it is gated and identified as a client's already, so building it changes neither.
 * The one test of a client's channel, which the gateway and the identification at decision share.
 */
export const isClientChannel = (channel: string): boolean =>
  channel.startsWith("mcp:") || channel.startsWith("api:");

/**
 * Whether only a person's own session in OfRecord calls `op`, never an outside client or an App:
 * sending, editing, and auditing a Draft, and recording that the person opened a case (ADR 0013,
 * sections 5 and 6). Read from the contract's `ownPagesOnly`, the flag the MCP tool list reads too,
 * so a client is refused exactly what it is never offered (wave 5 OA-8, X-N6).
 */
export const ownSessionOnly = (op: Pick<Operation, "name" | "ownPagesOnly">): boolean =>
  op.ownPagesOnly === true;

/** Why the tiers alone hold an operation for a person, or nothing when they let it act. */
export function tierReasons(op: Operation): DraftReason[] {
  const mode = assistantOf(op);
  if (mode === "person") return ["judgement"];
  if (op.tier === 3) return ["command"];
  // A 2b operation's reasons are its contract's, each named there (static review A2).
  if (mode === "draft") return [...(op.sensitive ?? ["access"])];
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
