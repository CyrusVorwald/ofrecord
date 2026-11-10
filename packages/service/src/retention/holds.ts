import { uuidv7 } from "@ofrecord/db/ids";
import { caseLabel, holdStanding } from "@ofrecord/engine";
import {
  type HeldMaterialKind,
  HOLD_RELEASE_DELAY_DAYS,
  heldMaterialKinds,
  type LegalHold,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/holds";
import { type SQL, sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { signedFile } from "../documents/files.ts";
import { reserveStored, storeReserved } from "../documents/stored.ts";
import { databaseCode, invalid, notFound, refused } from "../errors.ts";
import { idKey, pagedRowsBy } from "../pagination.ts";
import { runAs } from "../registry/context.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { writeZip } from "../zip.ts";

/**
 * Legal holds (ADR 0018, section 8; docs/api-surface.md, Records): placed, listed, released, and
 * exported by a records officer (`org.records.manage`, which the registry checks Organization-wide
 * and row security again). Whether a hold covers any item is the database's one check
 * (`hold_ids_covering`); nothing here decides it.
 */

interface HoldRow {
  id: string;
  name: string;
  kind: LegalHold["kind"];
  reason: string;
  case_ids: string[];
  meeting_ids: string[];
  custodian_actor_ids: string[];
  starts_on: string | null;
  ends_on: string | null;
  released_at: Date | null;
  released_by_actor_id: string | null;
  protection_ended_at: Date | null;
  whole_organization: boolean;
  search_terms: string | null;
  created_at: Date;
  created_by_actor_id: string;
}

interface ExportRow {
  id: string;
  legal_hold_id: string;
  counts: Record<string, number>;
  file_id: string | null;
  created_at: Date;
  created_by_actor_id: string;
}

const holdColumns = sql`id, name, kind, reason, case_ids, meeting_ids, custodian_actor_ids,
  starts_on::text AS starts_on, ends_on::text AS ends_on, released_at, released_by_actor_id,
  protection_ended_at, whole_organization, search_terms,
  created_at, created_by_actor_id`;

type Labels = Map<string, string>;

/** How the caller sees each Case, Meeting, and person a hold names; one it cannot read is absent. */
async function labelsOf(ctx: OperationContext, holds: readonly HoldRow[]) {
  const all = (pick: (h: HoldRow) => string[]) => uuidArray([...new Set(holds.flatMap(pick))]);
  // In turn: a transaction's one client runs one statement at a time (exploratory F2).
  const cases = await rows<{ id: string; number: number }>(
    ctx.tx,
    sql`SELECT id, number FROM cases WHERE id = ANY(${all((h) => h.case_ids)})`,
  );
  const meetings = await rows<{ id: string; title: string }>(
    ctx.tx,
    sql`SELECT id, title FROM meetings WHERE id = ANY(${all((h) => h.meeting_ids)})`,
  );
  const people = await rows<{ id: string; display_name: string }>(
    ctx.tx,
    sql`SELECT id, display_name FROM actors WHERE id = ANY(${all((h) => h.custodian_actor_ids)})`,
  );
  return {
    cases: new Map(cases.map((c) => [c.id, caseLabel(c.number)])) as Labels,
    meetings: new Map(meetings.map((m) => [m.id, m.title])) as Labels,
    people: new Map(people.map((p) => [p.id, p.display_name])) as Labels,
  };
}

const named = (ids: string[], labels: Labels, unread: string) =>
  ids.map((id) => {
    const label = labels.get(id);
    return { id, label: label ?? unread, readable: label !== undefined };
  });

function shown(
  now: Date,
  h: HoldRow,
  labels: Awaited<ReturnType<typeof labelsOf>>,
  exports: readonly ExportRow[],
): LegalHold {
  const standing = holdStanding({
    releasedAt: h.released_at,
    protectionEndedAt: h.protection_ended_at,
    now,
  });
  return {
    id: h.id,
    name: h.name,
    kind: h.kind,
    reason: h.reason,
    whole_organization: h.whole_organization,
    search_terms: h.search_terms,
    cases: named(h.case_ids, labels.cases, "A case you cannot read"),
    meetings: named(h.meeting_ids, labels.meetings, "A meeting you cannot read"),
    custodians: named(h.custodian_actor_ids, labels.people, "Someone you cannot see"),
    starts_on: h.starts_on,
    ends_on: h.ends_on,
    state: standing.state,
    placed_at: h.created_at.toISOString(),
    placed_by_actor_id: h.created_by_actor_id,
    released_at: h.released_at?.toISOString() ?? null,
    released_by_actor_id: h.released_by_actor_id,
    protection_ended_at: h.protection_ended_at?.toISOString() ?? null,
    deletion_resumes_at: standing.deletionResumesAt?.toISOString() ?? null,
    exports: exports
      .filter((x) => x.legal_hold_id === h.id)
      .map((x) => ({
        id: x.id,
        exported_at: x.created_at.toISOString(),
        exported_by_actor_id: x.created_by_actor_id,
        counts: x.counts,
        file_id: x.file_id,
      })),
  };
}

/** A page of the holds the caller reads, newest first, or the one named. */
async function holdsOf(
  ctx: OperationContext,
  input: { limit: number; cursor?: string | undefined },
  id?: string,
): Promise<{ items: LegalHold[]; next_cursor: string | null }> {
  // Newest first, by the id the server mints, which is creation order.
  const { items: found, next_cursor } = await pagedRowsBy<HoldRow>(
    ctx.tx,
    input,
    { name: contracts.listLegalHolds.name, direction: "desc", keys: [idKey(sql`id`)] },
    (p) =>
      sql`SELECT ${holdColumns} FROM legal_holds WHERE ${id ? sql`id = ${id}` : sql`true`} AND ${p.after} ${p.tail}`,
  );
  if (!found.length) return { items: [], next_cursor };
  const exports = await rows<ExportRow>(
    ctx.tx,
    sql`SELECT id, legal_hold_id, counts, file_id, created_at, created_by_actor_id FROM hold_exports
         WHERE legal_hold_id = ANY(${uuidArray(found.map((h) => h.id))}) ORDER BY created_at DESC, id DESC`,
  );
  const labels = await labelsOf(ctx, found);
  // A hold is dated and judged by the database's clock, as the one hold check judges it (F11).
  const now = (await one<{ now: Date }>(ctx.tx, sql`SELECT now() AS now`))?.now ?? ctx.now;
  return { items: found.map((h) => shown(now, h, labels, exports)), next_cursor };
}

async function holdOf(ctx: OperationContext, id: string): Promise<LegalHold> {
  const [hold] = (await holdsOf(ctx, { limit: 1 }, id)).items;
  if (!hold) throw notFound("That hold was not found.");
  return hold;
}

/** Ids among `ids` the caller cannot read in `table`, each at its place in the input. */
async function unreadable(
  ctx: OperationContext,
  table: "cases" | "meetings" | "actors",
  field: string,
  ids: readonly string[],
) {
  if (!ids.length) return [];
  const found = new Set(
    (
      await rows<{ id: string }>(
        ctx.tx,
        sql`SELECT id FROM ${sql.identifier(table)} WHERE id = ANY(${uuidArray([...ids])})`,
      )
    ).map((r) => r.id),
  );
  return ids.flatMap((id, i) =>
    found.has(id) ? [] : [{ path: [field, i], message: "That was not found." }],
  );
}

const listLegalHolds = implement(contracts.listLegalHolds, {
  scope: "organization",
  async handler(ctx, input) {
    return holdsOf(ctx, input);
  },
});

/** Of each Project the caller reads, its newest `CHOICES` rows the caller reads, by `order`. */
const CHOICES = 200;
const newestOfEach = (columns: SQL, from: SQL, order: SQL) =>
  sql`SELECT ${columns} FROM (
        SELECT ${columns}, row_number() OVER (PARTITION BY project_id ORDER BY ${order}) AS place
          FROM ${from}) ranked
       WHERE place <= ${CHOICES} ORDER BY project_id, place`;

/**
 * What the Place hold dialog offers, in one read, as each Project's own lists would answer it:
 * the newest cases by number and the newest meetings by start that row security lets the caller
 * read, in every Project they read, archived ones too.
 */
const listHoldChoices = implement(contracts.listHoldChoices, {
  scope: "organization",
  async handler(ctx) {
    const readable = (column: SQL) => sql`organization_id = ${ctx.session.organizationId}
      AND ${ctx.permissions.projectFilter("project.read", column)}`;
    const cases = await rows<{ id: string; project_id: string; number: number; title: string }>(
      ctx.tx,
      newestOfEach(
        sql`id, project_id, number, title`,
        sql`cases WHERE ${readable(sql`project_id`)}`,
        sql`number DESC`,
      ),
    );
    const meetings = await rows<{ id: string; project_id: string; title: string; starts_at: Date }>(
      ctx.tx,
      newestOfEach(
        sql`id, project_id, title, starts_at`,
        sql`meetings WHERE ${readable(sql`project_id`)} AND archived_at IS NULL`,
        sql`starts_at DESC, id`,
      ),
    );
    return {
      cases,
      meetings: meetings.map((m) => ({ ...m, starts_at: m.starts_at.toISOString() })),
    };
  },
});

/**
 * Places a hold over what the caller can read: a Case, a Meeting, or a person they cannot see is
 * refused at its place. Takes the Organization's records and placement locks first, so a removal
 * or an edit that keeps earlier words, running now, either finishes before the hold exists or sees
 * it.
 */
const placeLegalHold = implement(contracts.placeLegalHold, {
  scope: "organization",
  async handler(ctx, input) {
    const issues = [
      ...(await unreadable(ctx, "cases", "case_ids", input.case_ids)),
      ...(await unreadable(ctx, "meetings", "meeting_ids", input.meeting_ids)),
      ...(await unreadable(ctx, "actors", "custodian_actor_ids", input.custodian_actor_ids)),
    ];
    if (issues.length) throw invalid("Some of what this hold names was not found.", issues);
    // The records lock, which every removal takes, and placement's own, which every keeping of
    // earlier words takes shared: both wait for it, and edits wait for nothing else (db C-3; PR 2's
    // diff review, S1).
    await ctx.tx.execute(sql`SELECT records_lock_placement(${ctx.session.organizationId})`);
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO legal_holds (id, organization_id, name, kind, reason, case_ids, meeting_ids,
            custodian_actor_ids, whole_organization, search_terms, starts_on, ends_on, created_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${input.name}, ${input.kind}, ${input.reason},
            ${uuidArray([...new Set(input.case_ids)])}, ${uuidArray([...new Set(input.meeting_ids)])},
            ${uuidArray([...new Set(input.custodian_actor_ids)])}, ${input.whole_organization},
            ${input.search_terms ?? null},
            ${input.starts_on ?? null}::date,
            ${input.ends_on ?? null}::date, now(), ${ctx.actor.id})`,
    );
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "legal_hold.placed",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "legal_hold",
      subjectId: id,
      detail: {
        name: input.name,
        kind: input.kind,
        whole_organization: input.whole_organization,
        search_terms: input.search_terms ?? null,
        case_ids: input.case_ids,
        meeting_ids: input.meeting_ids,
        custodian_actor_ids: input.custodian_actor_ids,
        starts_on: input.starts_on ?? null,
        ends_on: input.ends_on ?? null,
      },
    });
    return holdOf(ctx, id);
  },
});

/**
 * Changes where a hold stands where `where` still holds, and audits the change once; a hold already
 * there is answered as it stands.
 */
async function standing(
  ctx: OperationContext,
  id: string,
  change: { set: SQL; where: SQL; kind: "released" | "reactivated" | "protection_ended" },
): Promise<LegalHold> {
  await ctx.tx.execute(sql`SELECT records_lock_placement(${ctx.session.organizationId})`);
  const changed = await one<{ id: string }>(
    ctx.tx,
    sql`UPDATE legal_holds SET ${change.set} WHERE id = ${id} AND ${change.where} RETURNING id`,
  );
  if (changed)
    await audit(ctx.tx, scopeOf(ctx), {
      kind: `legal_hold.${change.kind}`,
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "legal_hold",
      subjectId: changed.id,
    });
  return holdOf(ctx, id);
}

/** Releases a hold; a second release answers it as it stands. */
const releaseLegalHold = implement(contracts.releaseLegalHold, {
  scope: "organization",
  handler: (ctx, input) =>
    standing(ctx, input.legal_hold_id, {
      set: sql`released_at = now(), released_by_actor_id = ${ctx.actor.id}`,
      where: sql`released_at IS NULL`,
      kind: "released",
    }),
});

/** Puts a released hold back in force, as Slack's Activate does; one in force answers as it is. */
const reactivateLegalHold = implement(contracts.reactivateLegalHold, {
  scope: "organization",
  handler: (ctx, input) =>
    standing(ctx, input.legal_hold_id, {
      set: sql`released_at = NULL, released_by_actor_id = NULL, protection_ended_at = NULL,
               protection_ended_by_actor_id = NULL`,
      where: sql`released_at IS NOT NULL`,
      kind: "reactivated",
    }),
});

/**
 * Ends a released hold's 30 days of protection now, as Purview lets an administrator lift its
 * delay hold; refused while the hold is in force, and one whose protection is over answers as it is.
 */
const endHoldProtection = implement(contracts.endHoldProtection, {
  scope: "organization",
  async handler(ctx, input) {
    const hold = await holdOf(ctx, input.legal_hold_id);
    if (hold.state === "in_force")
      throw refused({
        code: "hold-in-force",
        message: "Release this hold before ending its protection.",
      });
    const days = `${HOLD_RELEASE_DELAY_DAYS} days`;
    return standing(ctx, hold.id, {
      set: sql`protection_ended_at = now(), protection_ended_by_actor_id = ${ctx.actor.id}`,
      where: sql`released_at IS NOT NULL AND protection_ended_at IS NULL AND released_at > now() - ${days}::interval`,
      kind: "protection_ended",
    });
  },
});

interface HeldItem {
  kind: HeldMaterialKind;
  id: string;
  /** The item as the database hashed it: its jsonb's own text, never reparsed (B-1). */
  content_text: string;
  sha256: string;
}

const encoder = new TextEncoder();
const json = (value: unknown) => encoder.encode(`${JSON.stringify(value, null, 2)}\n`);

/** Reads what the hold covers through the owner's export function, which records it first. */
async function readHeld(ctx: OperationContext, holdId: string, exportId: string) {
  try {
    return await rows<HeldItem>(
      ctx.tx,
      sql`SELECT kind, id, content::text AS content_text, sha256 FROM read_held_material(${holdId}, ${exportId})`,
    );
  } catch (error) {
    if (databaseCode(error) === "OFRHR")
      throw refused({
        code: "hold-released",
        message: "This hold was released, so it can no longer be exported.",
      });
    if (databaseCode(error) === "P0002") throw notFound("That hold was not found.");
    throw error;
  }
}

/**
 * Exports what a hold covers, private notes included: the owner's function records every item's
 * kind, id, and SHA-256 before it answers any, and the ZIP (a manifest, then each item) is stored
 * as a File only the exporting records officer can download. Each item's file is the exact text
 * the database hashed, so its SHA-256 is the manifest's, as a production's load file hashes each
 * file as produced. The ZIP's place is reserved in a commit of its own before the request's
 * transaction stores it, so bytes stored by a request that then dies are swept, never orphaned.
 */
const exportHeldMaterial = implement(contracts.exportHeldMaterial, {
  scope: "organization",
  prepare: (deps, caller) =>
    reserveStored(
      (fn) =>
        runAs(deps, caller, contracts.exportHeldMaterial.name, (ctx) => {
          ctx.require("org.records.manage", null);
          return fn(ctx);
        }),
      // Its size is known only once the items are read, in the transaction that records them.
      { projectId: null, contentType: "application/zip", sizeBytes: 0 },
    ),
  async handler(ctx, input, reserved) {
    const hold = await holdOf(ctx, input.legal_hold_id);
    const exportId = uuidv7();
    const items = await readHeld(ctx, hold.id, exportId);
    const counts = Object.fromEntries(
      heldMaterialKinds.map((k) => [k, items.filter((i) => i.kind === k).length]),
    ) as Record<HeldMaterialKind, number>;
    const zip = writeZip(
      [
        {
          path: "manifest.json",
          data: json({
            hold: { id: hold.id, name: hold.name, kind: hold.kind, reason: hold.reason },
            export_id: exportId,
            exported_at: ctx.now.toISOString(),
            exported_by_actor_id: ctx.actor.id,
            items: items.map(({ kind, id, sha256 }) => ({ kind, id, sha256 })),
          }),
        },
        ...items.map((i) => ({
          path: `items/${i.kind}/${i.id}.json`,
          data: encoder.encode(i.content_text),
        })),
      ],
      { modifiedAt: ctx.now },
    );
    await ctx.ports.storage.put(reserved.key, zip, reserved.contentType);
    const stored = await storeReserved(ctx, reserved, zip, {
      originalName: `legal-hold-${ctx.now.toISOString().slice(0, 10)}.zip`,
    });
    await ctx.tx.execute(
      sql`UPDATE hold_exports SET file_id = ${stored.id} WHERE id = ${exportId}`,
    );
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "legal_hold.exported",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "legal_hold",
      subjectId: hold.id,
      detail: { export_id: exportId, counts, file_id: stored.id, file_sha256: stored.sha256 },
    });
    const signed = await signedFile(ctx, stored.id);
    if (!signed) throw notFound("The export could not be read back.");
    return {
      export: {
        id: exportId,
        exported_at: ctx.now.toISOString(),
        exported_by_actor_id: ctx.actor.id,
        counts,
        file_id: stored.id,
      },
      counts,
      download_url: signed.url,
      download_url_expires_at: signed.expiresAt.toISOString(),
    };
  },
});

export const holdOperations = [
  listLegalHolds,
  listHoldChoices,
  placeLegalHold,
  releaseLegalHold,
  reactivateLegalHold,
  endHoldProtection,
  exportHeldMaterial,
] as const;
