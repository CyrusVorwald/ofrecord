import { sql } from "drizzle-orm";
import { sha256Hex } from "../hash.ts";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * Where each cited source stands now (ADR 0013, section 8): read when an answer is shown, not only
 * when it was made, as the reader, so a row since deleted or one they can no longer read is
 * "Source unavailable", never its old label, and one since replaced names what replaced it. A
 * citation's own id, version, and hash stay as the answer stored them.
 */
type Standing = "current" | "superseded" | "unavailable";

interface Cited {
  kind: string;
  id: string;
  hash: string;
}
export interface Stood {
  standing: Standing;
  /** What replaced it, in words: "Desk quote, version 3", "Decided again since". */
  newer_label: string | null;
}

const UUID = /^[0-9a-f-]{36}$/;
const ids = (cited: readonly Cited[], kind: string) => [
  ...new Set(cited.filter((c) => c.kind === kind && UUID.test(c.id)).map((c) => c.id)),
];

/** Evidence: gone, or replaced by a newer item, named by its Document and version. */
async function evidenceStanding(tx: Tx, list: string[]) {
  const found = await rows<{ id: string; newer: string | null; newer_label: string | null }>(
    tx,
    sql`SELECT e.id, n.id AS newer,
               CASE WHEN n.id IS NULL THEN NULL ELSE d.name || ', version ' || dv.version_number END AS newer_label
          FROM evidence e
          LEFT JOIN evidence n ON n.supersedes_evidence_id = e.id
          LEFT JOIN document_versions dv ON dv.id = n.document_version_id
          LEFT JOIN documents d ON d.id = dv.document_id
         WHERE e.id = ANY(${uuidArray(list)})`,
  );
  return new Map(
    found.map((r): [string, Stood] => [
      r.id,
      r.newer
        ? { standing: "superseded", newer_label: r.newer_label ?? "a newer item" }
        : { standing: "current", newer_label: null },
    ]),
  );
}

/** Decisions: gone, or superseded by a later one. */
async function decisionStanding(tx: Tx, list: string[]) {
  const found = await rows<{ id: string; superseded: boolean }>(
    tx,
    sql`SELECT id, superseded_by_history_id IS NOT NULL AS superseded FROM decisions WHERE id = ANY(${uuidArray(list)})`,
  );
  return new Map(
    found.map((r): [string, Stood] => [
      r.id,
      r.superseded
        ? { standing: "superseded", newer_label: "Decided again since" }
        : { standing: "current", newer_label: null },
    ]),
  );
}

/** Comments: deleted, or edited since the turn read them (their text no longer the hash read). */
async function commentStanding(tx: Tx, list: string[], hashes: Map<string, string>) {
  const found = await rows<{ id: string; body: string; deleted: boolean }>(
    tx,
    // A comment's body now is its newest version's (comment_versions keeps every edit).
    sql`SELECT c.id, c.deleted_at IS NOT NULL AS deleted,
               COALESCE((SELECT v.body FROM comment_versions v WHERE v.comment_id = c.id
                          ORDER BY v.created_at DESC, v.id DESC LIMIT 1), c.body) AS body
          FROM comments c WHERE c.id = ANY(${uuidArray(list)})`,
  );
  return new Map(
    found.map((r): [string, Stood] => {
      if (r.deleted) return [r.id, { standing: "unavailable", newer_label: null }];
      return [
        r.id,
        sha256Hex(r.body) === hashes.get(r.id)
          ? { standing: "current", newer_label: null }
          : { standing: "superseded", newer_label: "Edited since" },
      ];
    }),
  );
}

/** Rows that never change once written: present and readable, or not. */
async function presentIn(
  tx: Tx,
  table: "case_history" | "cases" | "document_versions",
  list: string[],
) {
  const found = await rows<{ id: string }>(
    tx,
    sql`SELECT id FROM ${sql.raw(table)} WHERE id = ANY(${uuidArray(list)})`,
  );
  return new Map(
    found.map((r): [string, Stood] => [r.id, { standing: "current", newer_label: null }]),
  );
}

/** Each cited source's standing now, keyed `<kind>:<id>`, read as the reader. */
export async function standingsOf(tx: Tx, cited: readonly Cited[]): Promise<Map<string, Stood>> {
  const hashes = new Map(cited.filter((c) => c.kind === "comment").map((c) => [c.id, c.hash]));
  const caseIds = [
    ...ids(cited, "case"),
    ...cited.filter((c) => c.kind === "requirement").map((c) => c.id.split("/")[0] ?? ""),
  ].filter((id) => UUID.test(id));
  // One transaction's queries run one at a time.
  const byKind: Record<string, Map<string, Stood>> = {
    evidence: await evidenceStanding(tx, ids(cited, "evidence")),
    decision: await decisionStanding(tx, ids(cited, "decision")),
    comment: await commentStanding(tx, ids(cited, "comment"), hashes),
    history: await presentIn(tx, "case_history", ids(cited, "history")),
    case: await presentIn(tx, "cases", caseIds),
    document_version: await presentIn(tx, "document_versions", ids(cited, "document_version")),
  };
  const out = new Map<string, Stood>();
  for (const c of cited) {
    const key = c.kind === "requirement" ? (c.id.split("/")[0] ?? "") : c.id;
    const table = byKind[c.kind === "requirement" ? "case" : c.kind];
    // A kind read nowhere here (a page block, a Policy version, a Record) stands as it was cited.
    const stood = table ? table.get(key) : { standing: "current" as const, newer_label: null };
    out.set(`${c.kind}:${c.id}`, stood ?? { standing: "unavailable", newer_label: null });
  }
  return out;
}
