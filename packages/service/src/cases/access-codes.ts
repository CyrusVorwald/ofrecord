import { SOMEONE } from "@ofrecord/engine";
import type { Requirement } from "@ofrecord/schemas";
import type { AccessCodeState } from "@ofrecord/schemas/contracts/cases";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { enqueue } from "../jobs/queue.ts";
import type { OperationContext } from "../registry/definition.ts";
import type { Scope } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import { RequirementCatalog } from "./catalog.ts";
import { starterIdOf } from "./starter.ts";

/**
 * Where External Participants' access codes stand on a case (wave 7; email/access-codes.ts says
 * what the code is): the current row, whether a proof still opens it, and the states `get-case`
 * answers. Reads only, so the case's read and its commands take it without the page's writes.
 */

/** The task that asks for a participant's code while an ask of theirs waits for it (wave 7). */
export const codeNeededId = (actorId: string) => `access-code-needed-${actorId}`;
/** The task a locked code raises, by the code's row, which a new code withdraws. */
export const codeLockedId = (codeId: string) => `access-code-locked-${codeId}`;

/** A participant's own name, without their Party, as a code's sentences name them. */
export const participantName = async (tx: Tx, actorId: string): Promise<string> =>
  (
    await one<{ display_name: string }>(
      tx,
      sql`SELECT display_name FROM actors WHERE id = ${actorId}`,
    )
  )?.display_name ?? SOMEONE;

/** Whether a Requirement asks its participants for an access code. */
export const requiresAccessCode = (spec: Pick<Requirement, "requireAccessCode"> | undefined) =>
  spec?.requireAccessCode === true;

export interface CodeRow {
  id: string;
  code_hash: string;
  failed_attempts: number;
  locked_at: Date | null;
  created_at: Date;
  created_by_actor_id: string;
}

/** The participant's current code on the case, its row locked when `forUpdate`. */
export const currentCode = (tx: Tx, caseId: string, actorId: string, forUpdate = false) =>
  one<CodeRow>(
    tx,
    sql`SELECT id, code_hash, failed_attempts, locked_at, created_at, created_by_actor_id FROM access_codes
         WHERE case_id = ${caseId} AND actor_id = ${actorId} AND replaced_at IS NULL
         ${forUpdate ? sql`FOR UPDATE` : sql``}`,
  );

/**
 * Whether the proof a browser holds still opens the link's Requirement: it names the current code,
 * which no wrong try has locked. Checked under the Case lock for every post (`checkMagicLink`).
 */
export async function proofHolds(
  tx: Tx,
  link: { caseId: string; actorId: string },
  proof: string | undefined,
): Promise<boolean> {
  if (!proof) return false;
  const row = await currentCode(tx, link.caseId, link.actorId);
  return row?.id === proof && row.locked_at === null;
}

type State = z.output<typeof AccessCodeState>;

/** A case as these reads take it: its row, its definition and changes, and its facts, as a loaded case holds them. */
interface CodeCase {
  row: {
    id: string;
    project_id: string;
    created_by_actor_id: string;
    requested_for_actor_id?: string | null;
  };
  definition: Parameters<typeof RequirementCatalog.of>[0];
  state: { changes: Parameters<typeof RequirementCatalog.of>[1]; facts: Record<string, unknown> };
}

/** The Requirements of a case that ask a party's people for an access code, with the Attribute naming the party. */
const codeAskingSpecs = (loaded: Pick<CodeCase, "definition" | "state">) =>
  RequirementCatalog.of(loaded.definition, loaded.state.changes)
    .all()
    .flatMap((r) =>
      requiresAccessCode(r) && "partyAttribute" in r.assignment
        ? [{ id: r.id, partyAttribute: r.assignment.partyAttribute }]
        : [],
    );

/**
 * The people a case asks, or will ask, for an access code, by actor id and name: the enabled
 * participants of the Party each code-asking Requirement names, open or not yet, so a code can be
 * set as soon as the case starts; and anyone already asked on one, whose code stays listed.
 */
async function codePeople(tx: Tx, loaded: CodeCase): Promise<Map<string, string>> {
  const specs = codeAskingSpecs(loaded);
  // Whoever a task to set a code was raised for stays listed, so their code can still be set after
  // a migration that no longer asks for one (wave 7).
  const raisedFor = loaded.state.changes.flatMap((c) =>
    c.kind === "added" && c.spec?.completedBy ? [c.spec.completedBy.setAccessCode] : [],
  );
  if (!specs.length && !raisedFor.length) return new Map();
  const parties = [
    ...new Set(
      specs.flatMap((s) => {
        const id = loaded.state.facts[s.partyAttribute];
        return typeof id === "string" ? [id] : [];
      }),
    ),
  ];
  const ids = new Set(specs.map((s) => s.id));
  const found = await rows<{ actor_id: string; name: string }>(
    tx,
    sql`SELECT ep.actor_id, a.display_name AS name FROM external_participants ep JOIN actors a ON a.id = ep.actor_id
         WHERE a.disabled_at IS NULL AND ep.party_record_id = ANY(${uuidArray(parties)})
        UNION
        SELECT a.assignee_actor_id, ac.display_name FROM assignments a
          JOIN actors ac ON ac.id = a.assignee_actor_id
          JOIN case_requirements cr ON cr.id = a.case_requirement_id
         WHERE a.case_id = ${loaded.row.id} AND ac.kind = 'external_participant'
           AND cr.requirement_id = ANY(${textArray([...ids])})
        UNION
        SELECT a.id, a.display_name FROM actors a WHERE a.id = ANY(${uuidArray(raisedFor)})`,
  );
  return new Map(found.map((f) => [f.actor_id, f.name]));
}

/**
 * Where each participant's code stands on a case (`get-case`'s `access_codes`), by name, for those
 * the case asks or will ask for one: not set, set by whom and when, or locked; whether an ask of
 * theirs waits for the code (its email held); and whether the reader may set it: the person the case
 * is for (`starterIdOf`), or whoever manages the Project's assignments.
 */
export async function accessCodeStates(ctx: OperationContext, loaded: CodeCase): Promise<State[]> {
  const people = await codePeople(ctx.tx, loaded);
  if (!people.size) return [];
  const caseId = loaded.row.id;
  const codes = await rows<CodeRow & { actor_id: string; set_by: string | null }>(
    ctx.tx,
    sql`SELECT k.id, k.actor_id, k.failed_attempts, k.locked_at, k.created_at, k.created_by_actor_id, a.display_name AS set_by
          FROM access_codes k LEFT JOIN actors a ON a.id = k.created_by_actor_id
         WHERE k.case_id = ${caseId} AND k.replaced_at IS NULL`,
  );
  // An open ask of theirs on a Requirement asking for a code waits for one while none is set.
  const waiting = await rows<{ actor_id: string }>(
    ctx.tx,
    sql`SELECT DISTINCT a.assignee_actor_id AS actor_id FROM assignments a
          JOIN case_requirements cr ON cr.id = a.case_requirement_id
         WHERE a.case_id = ${caseId} AND a.status = 'open'
           AND cr.requirement_id = ANY(${textArray(codeAskingSpecs(loaded).map((r) => r.id))})`,
  );
  const maySet = maySetCode(ctx, loaded.row);
  return [...people]
    .sort(([, a], [, b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([actorId, name]) => {
      const k = codes.find((x) => x.actor_id === actorId);
      return {
        actor_id: actorId,
        name,
        state: !k ? "unset" : k.locked_at ? "locked" : "set",
        set_by_name: k?.set_by ?? null,
        set_at: k ? k.created_at.toISOString() : null,
        waiting: !k && waiting.some((w) => w.actor_id === actorId),
        may_set: maySet,
      };
    });
}

/** Whether the caller may set a code on the case: the person it is for, or whoever manages the Project's assignments. */
export const maySetCode = (
  ctx: OperationContext,
  c: { project_id: string; created_by_actor_id: string; requested_for_actor_id?: string | null },
) =>
  ctx.actor.id === starterIdOf(c) ||
  ctx.permissions.project(c.project_id).has("project.assignments.manage");

/**
 * The job that asks for a participant's code once an ask of theirs waits for it, by name, for the
 * notice's send, which may not import the acknowledgement it raises (email/access-codes.ts).
 */
export const ACCESS_CODE_ASK_JOB = "access-code-ask";
export const askKey = (caseId: string, actorId: string) => `access-code-ask:${caseId}:${actorId}`;

/** Queues the ask for a participant's code on a case, one waiting at a time. */
export const queueAskForCode = (tx: Tx, scope: Scope, caseId: string, actorId: string) =>
  enqueue(tx, scope, {
    kind: ACCESS_CODE_ASK_JOB,
    payload: { case_id: caseId, actor_id: actorId },
    key: askKey(caseId, actorId),
  });
