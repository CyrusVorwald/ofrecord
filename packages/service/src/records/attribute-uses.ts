import { attributeUses, refusals } from "@ofrecord/engine";
import { ProcessDefinition } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/data";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { notFound } from "../errors.ts";
import { findIntakeForm, loadFormVersion } from "../forms/index.ts";
import { asSystem } from "../permissions.ts";
import { mayDefine } from "../projects.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";

/** Whose Attributes: an Object's, read by its Processes in every Project, or one Process's own. */
type Owner = { object_id: string } | { process_id: string };

/** A current version that may name an Owner's Attributes, with the Fields its intake Form sets. */
interface Reader {
  name: string;
  project_name: string;
  definition: ProcessDefinition;
  form: { name: string; sets: Set<string> } | undefined;
}

/**
 * The current versions that may name an Owner's Attributes, read as the System, so a Process in a
 * Project the caller cannot read still counts (wave 7, OBJ-X5); `lock` holds each Process and Form
 * against a save until the caller commits, as an archive needs.
 */
async function readersOf(ctx: OperationContext, owner: Owner, lock: boolean): Promise<Reader[]> {
  return asSystem(ctx.tx, ctx.session, async (tx: Tx) => {
    const found = await rows<{
      name: string;
      project_id: string;
      project_name: string;
      definition: unknown;
    }>(
      tx,
      sql`SELECT p.name, p.project_id, pr.name AS project_name, v.definition
            FROM processes p JOIN process_versions v ON v.id = p.current_version_id
            JOIN projects pr ON pr.id = p.project_id
           WHERE ${"process_id" in owner ? sql`p.id = ${owner.process_id}` : sql`p.object_id = ${owner.object_id}`}
           ORDER BY pr.name, p.name, p.id ${lock ? sql`FOR SHARE OF p` : sql``}`,
    );
    const readers: Reader[] = [];
    for (const p of found) {
      const definition = ProcessDefinition.parse(p.definition);
      const form =
        "process_id" in owner ? undefined : await intakeOf(tx, p.project_id, definition, lock);
      readers.push({ name: p.name, project_name: p.project_name, definition, form });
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
    name: form.name,
    sets: new Set(fields.flatMap((f) => (f.attribute ? [f.attribute] : []))),
  };
}

/**
 * What uses the Attribute `slug` among `readers`: each Process by the parts that name it, and each
 * intake Form that sets it, once. Each names its Project where the Attribute is an Organization's.
 */
function usesIn(readers: Reader[], slug: string, shared: boolean) {
  const processes = readers.flatMap((r) => {
    const parts = attributeUses(r.definition, slug);
    return parts.length
      ? [{ name: r.name, project_name: shared ? r.project_name : null, parts }]
      : [];
  });
  const forms = new Map<string, { name: string; project_name: string | null }>();
  for (const r of readers)
    if (r.form?.sets.has(slug)) {
      const project_name = shared ? r.project_name : null;
      forms.set(`${project_name}\u0000${r.form.name}`, { name: r.form.name, project_name });
    }
  return { processes, forms: [...forms.values()] };
}

/** A Process or Form as a sentence names it: "Subaward monitoring in Grants" for an Organization's. */
const placed = (u: { name: string; project_name: string | null }) =>
  u.project_name ? `${u.name} in ${u.project_name}` : u.name;

/** Why archiving is refused while `uses` stand, in `archive-attribute`'s words. */
const refusalOf = (attribute: string, uses: ReturnType<typeof usesIn>) =>
  refusals.attributeInUse(
    attribute,
    uses.processes.map((p) => ({ process: placed(p), parts: p.parts })),
    uses.forms.map(placed),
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
  const uses = usesIn(
    await readersOf(ctx, owner, true),
    a.slug,
    a.object_id !== null && a.project_id === null,
  );
  return uses.processes.length || uses.forms.length ? refusalOf(a.name, uses) : undefined;
}

/**
 * What uses each Attribute of an Object or a Process (wave 7, OR-10), for who may define it there:
 * what the Attributes tab says on each row and why Archive is not offered, as `archive-attribute`
 * would refuse it.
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
    await mayDefine(ctx, owner.project_id);
    const attributes = await rows<{ id: string; name: string; slug: string }>(
      ctx.tx,
      sql`SELECT id, name, slug FROM attributes
           WHERE ${input.object_id ? sql`object_id = ${input.object_id}` : sql`process_id = ${input.process_id ?? null}`}
             AND archived_at IS NULL ORDER BY created_at, id`,
    );
    const shared = input.object_id !== undefined && owner.project_id === null;
    const readers = await readersOf(
      ctx,
      input.object_id ? { object_id: input.object_id } : { process_id: input.process_id ?? "" },
      false,
    );
    const items: z.input<typeof contracts.AttributeUses>[] = [];
    for (const a of attributes) {
      const uses = usesIn(readers, a.slug, shared);
      if (uses.processes.length || uses.forms.length)
        items.push({
          attribute_id: a.id,
          ...uses,
          archive_refusal: refusalOf(a.name, uses).message,
        });
    }
    return { items };
  },
});
