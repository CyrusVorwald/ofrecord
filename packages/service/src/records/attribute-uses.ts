import { attributeUses, refusals, verify } from "@ofrecord/engine";
import { type ProcessDefinition, StoredProcessDefinition } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/data";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { notFound } from "../errors.ts";
import { findIntakeForm, loadFormVersion } from "../forms/index.ts";
import { idKey, pagedRowsBy } from "../pagination.ts";
import { asSystem } from "../permissions.ts";
import { resolveReferences, skippedSteps } from "../processes/references.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/** Whose Attributes: an Object's, read by its Processes in every Project, or one Process's own. */
type Owner = { object_id: string } | { process_id: string };

/** A current version that may name an Owner's Attributes, with the Fields its intake Form sets. */
export interface Reader {
  id: string;
  name: string;
  project_name: string;
  definition: ProcessDefinition;
  form: { id: string; name: string; sets: Set<string> } | undefined;
}

const ownedBy = (owner: Owner) =>
  "process_id" in owner ? sql`id = ${owner.process_id}` : sql`object_id = ${owner.object_id}`;

/**
 * Every current version that may name an Owner's Attributes, in every Project, read as the System
 * so a use the caller cannot see still counts. With `lock`, the Processes are held first, in a
 * statement of their own, and their versions read in the next, so a save that committed while the
 * lock waited is read as it now stands (review S1); each intake Form is held as it is read.
 */
function readersOf(ctx: OperationContext, owner: Owner, lock: boolean): Promise<Reader[]> {
  return asSystem(ctx.tx, ctx.session, async (tx: Tx) => {
    if (lock)
      await tx.execute(sql`SELECT id FROM processes WHERE ${ownedBy(owner)} ORDER BY id FOR SHARE`);
    const found = await rows<{
      id: string;
      name: string;
      project_id: string;
      project_name: string;
      definition: unknown;
    }>(
      tx,
      sql`SELECT p.id, p.name, p.project_id, pr.name AS project_name, v.definition
            FROM processes p JOIN process_versions v ON v.id = p.current_version_id
            JOIN projects pr ON pr.id = p.project_id
           WHERE p.${ownedBy(owner)}
           ORDER BY pr.name, p.name, p.id`,
    );
    const readers: Reader[] = [];
    for (const p of found) {
      const definition = StoredProcessDefinition.parse(p.definition);
      const form =
        "process_id" in owner ? undefined : await intakeOf(tx, p.project_id, definition, lock);
      readers.push({ id: p.id, name: p.name, project_name: p.project_name, definition, form });
    }
    return readers;
  });
}

/** The intake Form a Process's current version names in its Project, with the Attributes it sets. */
async function intakeOf(tx: Tx, projectId: string, definition: ProcessDefinition, lock: boolean) {
  const form = await findIntakeForm(
    tx,
    projectId,
    definition.intake,
    lock ? sql`FOR SHARE` : sql``,
  );
  if (!form?.current_version_id) return undefined;
  const { fields } = (await loadFormVersion(tx, form.current_version_id)).schema;
  return {
    id: form.id,
    name: form.name,
    sets: new Set(fields.flatMap((f) => (f.attribute ? [f.attribute] : []))),
  };
}

/** Which of the readers' Processes and Forms the caller sees, read as the caller. */
async function seenBy(ctx: OperationContext, readers: Reader[]) {
  const ids = (list: (string | undefined)[]) => uuidArray(list.filter((x) => x !== undefined));
  const processes = await rows<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM processes WHERE id = ANY(${ids(readers.map((r) => r.id))})`,
  );
  const forms = await rows<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM forms WHERE id = ANY(${ids(readers.map((r) => r.form?.id))})`,
  );
  return new Set([...processes, ...forms].map((r) => r.id));
}

/**
 * What uses the Attribute `slug` among `readers`: each Process the caller sees by the parts that
 * name it, each intake Form they see that sets it, once, and how many uses they cannot see, which
 * are counted and never named (review S2). Each names its Project where the Attribute is an
 * Organization's.
 */
export function usesIn(readers: Reader[], seen: Set<string>, slug: string, shared: boolean) {
  const place = (r: Reader) => (shared ? r.project_name : null);
  const processes: { name: string; project_name: string | null; parts: string[] }[] = [];
  const forms = new Map<string, { name: string; project_name: string | null }>();
  const hidden = new Set<string>();
  for (const r of readers) {
    const parts = attributeUses(r.definition, slug);
    if (parts.length && seen.has(r.id))
      processes.push({ name: r.name, project_name: place(r), parts });
    else if (parts.length) hidden.add(r.id);
    if (!r.form?.sets.has(slug)) continue;
    if (seen.has(r.form.id))
      forms.set(`${place(r)}\u0000${r.form.id}`, { name: r.form.name, project_name: place(r) });
    else hidden.add(r.form.id);
  }
  return { processes, forms: [...forms.values()], hidden: hidden.size };
}
type Uses = ReturnType<typeof usesIn>;

/** A Process or Form as a sentence names it: "Subaward monitoring in Grants" for an Organization's. */
const placed = (u: { name: string; project_name: string | null }) =>
  u.project_name ? `${u.name} in ${u.project_name}` : u.name;

const inUse = (uses: Uses) => uses.processes.length + uses.forms.length + uses.hidden > 0;

/** Why archiving is refused while `uses` stand, in `archive-attribute`'s words. */
const refusalOf = (attribute: string, uses: Uses) =>
  refusals.attributeInUse(
    attribute,
    uses.processes.map((p) => ({ process: placed(p), parts: p.parts })),
    uses.forms.map(placed),
    uses.hidden,
  );

/**
 * The refusal `archive-attribute` answers while anything uses the Attribute, counted in every
 * Project and held until the archive commits; none when nothing does.
 */
export async function archiveRefusal(
  ctx: OperationContext,
  a: {
    name: string;
    slug: string;
    object_id: string | null;
    process_id: string | null;
    project_id: string | null;
  },
) {
  const owner: Owner = a.object_id
    ? { object_id: a.object_id }
    : { process_id: a.process_id ?? "" };
  const readers = await readersOf(ctx, owner, true);
  const uses = usesIn(
    readers,
    await seenBy(ctx, readers),
    a.slug,
    a.object_id !== null && a.project_id === null,
  );
  return inUse(uses) ? refusalOf(a.name, uses) : undefined;
}

/**
 * The refusal `update-attribute` answers when clearing the Attribute `a`'s default would leave a
 * step of an open process skipped on every case or asking no one (wave 7, the follow-up to
 * authoring-fixes review S6, as `save-form-version` refuses a form version that would): each open
 * process on its Object, or the one process that owns it, verified as the System with the default
 * and then without it; a blocking `never-applies` or `unsatisfiable` finding only the cleared
 * default gives is refused. Every process it breaks is told: those the caller sees named, with
 * their finding, the rest counted (review N3).
 */
export async function clearedDefaultRefusal(
  ctx: OperationContext,
  a: { name: string; slug: string; object_id: string | null; process_id: string | null },
) {
  const own = a.process_id !== null;
  const broken = await asSystem(ctx.tx, ctx.session, async (tx: Tx) => {
    const processes = await rows<{
      id: string;
      name: string;
      project_id: string;
      object_id: string;
      definition: unknown;
    }>(
      tx,
      sql`SELECT p.id, p.name, p.project_id, p.object_id, v.definition
            FROM processes p JOIN process_versions v ON v.id = p.current_version_id
           WHERE ${own ? sql`p.id = ${a.process_id}` : sql`p.object_id = ${a.object_id}`}
             AND p.archived_at IS NULL
           ORDER BY p.name, p.id`,
    );
    const found: { id: string; name: string; finding: string }[] = [];
    for (const p of processes) {
      const definition = StoredProcessDefinition.parse(p.definition);
      const references = await resolveReferences(tx, {
        projectId: p.project_id,
        objectId: p.object_id,
        processId: p.id,
      });
      const before = new Set(skippedSteps(verify(definition, references)).map((f) => f.message));
      const after = skippedSteps(
        verify(definition, {
          ...references,
          attributes: references.attributes.map((r) =>
            r.slug === a.slug && r.own === own ? { ...r, hasDefault: false } : r,
          ),
        }),
      ).find((f) => !before.has(f.message));
      if (after) found.push({ id: p.id, name: p.name, finding: after.message });
    }
    return found;
  });
  if (!broken.length) return undefined;
  const seen = new Set(
    (
      await rows<{ id: string }>(
        ctx.tx,
        sql`SELECT id FROM processes WHERE id = ANY(${uuidArray(broken.map((p) => p.id))})`,
      )
    ).map((p) => p.id),
  );
  const named = broken.filter((p) => seen.has(p.id));
  return refusals.defaultSkipsStep(
    a.name,
    named.map((p) => ({ process: p.name, finding: p.finding })),
    broken.length - named.length,
  );
}

/**
 * What uses each Attribute of an Object or a Process (wave 7, OR-10), for who may define it there:
 * what the Attributes tab says on each row and why Archive is not offered, as `archive-attribute`
 * would refuse it. A read: it takes no lock and answers for an archived Project too (review N3).
 */
export const listAttributeUses = implement(contracts.listAttributeUses, {
  scope: "handler",
  async handler(ctx, input) {
    const owner = await one<{ project_id: string | null }>(
      ctx.tx,
      input.object_id
        ? sql`SELECT project_id FROM objects WHERE id = ${input.object_id}`
        : sql`SELECT project_id FROM processes WHERE id = ${input.process_id ?? null}`,
    );
    if (!owner)
      throw notFound(
        input.object_id ? "That object was not found." : "That process was not found.",
      );
    ctx.permissions.requireOn(owner.project_id, "definitions");
    // A page of the live Attributes by creation; those in use are listed, so a page may be short.
    const { items: attributes, next_cursor } = await pagedRowsBy<{
      id: string;
      name: string;
      slug: string;
    }>(
      ctx.tx,
      input,
      { name: contracts.listAttributeUses.name, direction: "asc", keys: [idKey(sql`id`)] },
      (p) =>
        sql`SELECT id, name, slug FROM attributes
             WHERE ${input.object_id ? sql`object_id = ${input.object_id}` : sql`process_id = ${input.process_id ?? null}`}
               AND archived_at IS NULL AND ${p.after} ${p.tail}`,
    );
    const shared = input.object_id !== undefined && owner.project_id === null;
    const readers = await readersOf(
      ctx,
      input.object_id ? { object_id: input.object_id } : { process_id: input.process_id ?? "" },
      false,
    );
    const seen = await seenBy(ctx, readers);
    const items: z.input<typeof contracts.AttributeUses>[] = [];
    for (const a of attributes) {
      const uses = usesIn(readers, seen, a.slug, shared);
      if (inUse(uses))
        items.push({
          attribute_id: a.id,
          ...uses,
          archive_refusal: refusalOf(a.name, uses).message,
        });
    }
    return { items, next_cursor };
  },
});
