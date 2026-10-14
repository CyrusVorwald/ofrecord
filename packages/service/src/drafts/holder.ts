import { createHash } from "node:crypto";
import { canonical } from "@ofrecord/engine";
import { assistantOf, type Drafted, type DraftReason } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { confirmationText } from "../cases/confirmation.ts";
import { notPermitted } from "../errors.ts";
import type { CallerContext, Operation, OperationContext } from "../registry/definition.ts";
import { one, type Tx } from "../session/index.ts";

/**
 * Drafts at the boundary (ADR 0013, sections 1 to 4; ADR 0017, section 8; docs/api-surface.md, The
 * assistant and MCP clients, and Drafts). The service, never the client, decides what an outside
 * client's write does: it acts, or it answers with a Draft for the person to confirm in OfRecord.
 *
 * This file is the seam with the package that stores Drafts (wave 5, slice A): `DraftGate` decides
 * whether a write is held and why, and `DraftHolder` holds it. Slice A replaces `previewHolder`
 * with the stored Draft and its page, and adds the sensitivity findings and permission rules to the
 * gate; the answer's shape (`Drafted`) and the channels it applies to stay.
 */

/** The channels of a client OfRecord does not run: an MCP client, `mcp:<client>`. */
export const isOutsideClient = (channel: string): boolean => channel.startsWith("mcp:");

/**
 * How an outside client's writes are treated, ADR 0013, section 9's modes: `read_only` refuses every
 * write, `draft_all` drafts every write above tier 1, `default` applies the tiers. Until the
 * findings that draft a sensitive 2a write run (slice A), an outside client is at `draft_all`, so no
 * write above tier 1 acts on a client's word alone.
 */
export type ChannelMode = "read_only" | "draft_all" | "default";
const OUTSIDE_CLIENT_MODE: ChannelMode = "draft_all";

/** One write the gate held, for the holder to make a Draft of. */
export interface DraftRequest {
  op: Operation;
  input: Record<string, unknown>;
  caller: CallerContext;
  why: DraftReason[];
}

/** Makes the Draft a held write answers with. Slice A's stores it; this slice's previews it. */
export interface DraftHolder {
  hold(request: DraftRequest): Promise<Drafted["draft"]>;
}

/** Why a sensitive tier 2 operation (2b) is drafted, from the closed list (DECISIONS.md). */
const sensitiveReasons: Partial<Record<string, DraftReason>> = {
  "invite-external-participant": "outside",
  "create-comment": "text",
  "update-comment": "text",
  "save-policy-version": "text",
  "save-process-version": "irreversible",
  "save-form-version": "irreversible",
  "enable-template": "irreversible",
  "recompute-deadlines": "irreversible",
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
 * Whether a write from an outside client is held, and why; an empty list lets it act. Reads tier 1
 * writes as acting in every mode but `read_only`, since they change nothing on the record.
 */
export function gate(op: Operation, mode: ChannelMode = OUTSIDE_CLIENT_MODE): DraftReason[] {
  if (mode === "read_only") throw notPermitted("This client may only read.");
  const reasons = tierReasons(op);
  if (reasons.length > 0 || op.tier === 1 || mode === "default") return reasons;
  return ["permission"];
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

/**
 * A Draft's id that a retried call answers again: the same person, client, operation, and input
 * give the same id, so a client that retries learns of the same Draft (docs/api-surface.md, MCP).
 */
export function draftId(request: Pick<DraftRequest, "op" | "input" | "caller">): string {
  const { caller } = request;
  const hex = createHash("sha256")
    .update(
      canonical([
        caller.session.organizationId,
        caller.actor.id,
        caller.channel,
        request.op.name,
        request.input,
      ]),
    )
    .digest("hex");
  // Laid out as a UUID of version 8, the layout RFC 9562 leaves to the implementation.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Where the person acts on a held write in OfRecord: the Case it names, else the home page. */
export async function draftUrl(
  ctx: Pick<OperationContext, "tx" | "publicUrl">,
  input: Record<string, unknown>,
): Promise<string> {
  const origin = new URL(ctx.publicUrl).origin;
  if (typeof input.case_id !== "string") return `${origin}/`;
  const found = await one<{ slug: string }>(
    ctx.tx,
    sql`SELECT p.slug FROM cases c JOIN projects p ON p.id = c.project_id WHERE c.id = ${input.case_id}`,
  );
  return found ? `${origin}/projects/${found.slug}/cases/${input.case_id}` : `${origin}/`;
}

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
