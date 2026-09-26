import type { FormSchema } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { type AttributeDef, effectiveValues, type Options, valueText } from "../records/values.ts";
import { one, type Tx } from "../session/index.ts";
import type { LoadedCase } from "./load-state.ts";

/**
 * What a person needs to recognise a Case away from the app, as an emailed notice and the emailed
 * page show it: the Process and Object names and the key facts, meaning every Attribute value the
 * Case holds and the intake answers that name no Attribute.
 */
export interface CaseSummary {
  processName: string;
  objectName: string;
  facts: { label: string; value: string }[];
}

const optionsOf = (a: AttributeDef): Options => (a.config.options as Options | undefined) ?? [];

export async function caseSummary(tx: Tx, loaded: LoadedCase): Promise<CaseSummary> {
  const names = await one<{ process_name: string; object_name: string }>(
    tx,
    sql`SELECT p.name AS process_name, o.name AS object_name
          FROM processes p JOIN objects o ON o.id = p.object_id WHERE p.id = ${loaded.row.process_id}`,
  );
  const shown = loaded.attributes.filter((a) => !a.archived_at);
  const values = await effectiveValues(tx, loaded.row, shown, null);
  const actorName = (id: string) => loaded.state.names.actors[id] ?? "Someone";
  const facts: CaseSummary["facts"] = [];
  for (const a of shown) {
    const text = valueText(a.type, values[a.slug], { options: optionsOf(a), actorName });
    if (text) facts.push({ label: a.name, value: text });
  }
  if (loaded.row.intake_form_response_id) {
    const intake = await one<{ values: Record<string, unknown>; schema: FormSchema }>(
      tx,
      sql`SELECT fr.values, fv.schema FROM form_responses fr JOIN form_versions fv ON fv.id = fr.form_version_id
           WHERE fr.id = ${loaded.row.intake_form_response_id}`,
    );
    for (const field of intake?.schema.fields ?? []) {
      if (field.attribute) continue;
      const text = valueText(field.type, intake?.values[field.slug], {
        options: field.options ?? [],
        actorName,
      });
      if (text) facts.push({ label: field.label, value: text });
    }
  }
  return {
    processName: names?.process_name ?? "",
    objectName: names?.object_name ?? "",
    facts,
  };
}
