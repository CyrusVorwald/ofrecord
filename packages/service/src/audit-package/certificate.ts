import type {
  AuditBundle,
  AuditCase,
  AuditDecision,
  AuditNotice,
  AuditOpen,
} from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";

/**
 * The certificate of one Case (docs/audit-package.md, Certificate), as DocuSign's certificate of
 * completion lists each signer: per person asked, opening, or deciding, a line per Decision they
 * recorded and per Requirement they were asked on and did not decide, with when they were asked,
 * first opened it, and decided; then the files they opened. Read from the bundle alone, in its
 * orders, so the same bundle gives the same certificate.
 */
export interface CertificateLine {
  requirementId: string;
  /** When the first Assignment that asked them on the Requirement opened; null when none did. */
  askedAt: string | null;
  /**
   * The first notice of an Assignment that asked them, sent by `as_of`; `pool` when the Assignment
   * asked a Role, whose notices went to each of its people and do not name whom.
   */
  notified: (AuditNotice & { pool: boolean }) | null;
  /** Their first open of an Assignment of the Requirement. */
  opened: AuditOpen | null;
  /** The Decision the line is for; null for a Requirement asked and not decided. */
  decision: AuditDecision | null;
}

export interface CertificatePerson {
  actorId: string;
  lines: CertificateLine[];
  /** Their first open of each cited Version, by when. */
  files: AuditOpen[];
}

type Assignment = AuditCase["assignments"][number];

/** The earliest of some instants as the bundle writes them (ISO, so text order is time order). */
const earliest = (instants: readonly string[]): string | null =>
  instants.length ? ([...instants].sort(byCodeUnit)[0] ?? null) : null;

/** The Assignments that asked a person on a Requirement: those naming them, else any pool. */
function askedOn(assignments: readonly Assignment[], actorId: string, requirementId: string) {
  const onIt = assignments.filter((a) => a.requirement_id === requirementId);
  const named = onIt.filter((a) => a.assignee_actor_id === actorId);
  return named.length ? named : onIt.filter((a) => a.assignee_actor_id === null);
}

/** The Requirements a person was asked on by name, opened an Assignment of, or decided. */
function requirementsOf(c: AuditCase, actorId: string, opens: readonly AuditOpen[]): string[] {
  const byAssignment = new Map(c.assignments.map((a) => [a.id, a.requirement_id]));
  const ids = new Set<string>();
  for (const a of c.assignments) if (a.assignee_actor_id === actorId) ids.add(a.requirement_id);
  for (const o of opens) {
    const requirementId = o.assignment_id ? byAssignment.get(o.assignment_id) : undefined;
    if (requirementId) ids.add(requirementId);
  }
  for (const d of c.decisions) if (d.actor_id === actorId) ids.add(d.requirement_id);
  return [...ids];
}

/** The lines of one person on one Requirement: one per Decision, or one saying none was made. */
function linesOn(
  c: AuditCase,
  actorId: string,
  requirementId: string,
  opens: readonly AuditOpen[],
): CertificateLine[] {
  const asked = askedOn(c.assignments, actorId, requirementId);
  const ids = new Set(
    c.assignments.filter((a) => a.requirement_id === requirementId).map((a) => a.id),
  );
  const askedIds = new Set(asked.map((a) => a.id));
  const notice = c.notices.find((n) => askedIds.has(n.assignment_id));
  const base = {
    requirementId,
    askedAt: earliest(asked.map((a) => a.created_at)),
    notified: notice ? { ...notice, pool: asked.every((a) => a.assignee_actor_id === null) } : null,
    opened: opens.find((o) => o.assignment_id !== null && ids.has(o.assignment_id)) ?? null,
  };
  const decided = c.decisions.filter(
    (d) => d.actor_id === actorId && d.requirement_id === requirementId,
  );
  return decided.length
    ? decided.map((decision) => ({ ...base, decision }))
    : [{ ...base, decision: null }];
}

/** When a line happened first: asked, else decided, which orders a person's lines. */
const firstAt = (l: CertificateLine) => l.askedAt ?? l.decision?.occurred_at ?? "";

/** The certificate of one Case, its people in the order the bundle lists its Actors. */
export function certificateOf(bundle: AuditBundle, c: AuditCase): CertificatePerson[] {
  return bundle.actors.flatMap((actor) => {
    const opens = c.opens.filter((o) => o.actor_id === actor.id);
    const lines = requirementsOf(c, actor.id, opens)
      .flatMap((r) => linesOn(c, actor.id, r, opens))
      .sort(
        (a, b) =>
          byCodeUnit(firstAt(a), firstAt(b)) ||
          byCodeUnit(a.requirementId, b.requirementId) ||
          byCodeUnit(a.decision?.id ?? "", b.decision?.id ?? ""),
      );
    const files = opens.filter((o) => o.document_version_id !== null);
    return lines.length || files.length ? [{ actorId: actor.id, lines, files }] : [];
  });
}
