import type { FormSchema } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { type AttributeDef, readValues } from "../records/values.ts";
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

type Options = { id: string; label: string }[] | undefined;

/** One stored value as a person reads it; empty when there is nothing to show. */
export function displayValue(type: string, value: unknown, options?: Options): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) {
    return value
      .map((v) => displayValue(type, v, options))
      .filter(Boolean)
      .join(", ");
  }
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value !== "object") return "";
  const v = value as Record<string, unknown>;
  if (type === "currency" && typeof v.amount === "string") {
    return `${v.amount} ${typeof v.currency === "string" ? v.currency : ""}`.trim();
  }
  if (typeof v.option_id === "string") {
    return options?.find((o) => o.id === v.option_id)?.label ?? v.option_id;
  }
  if (typeof v.e164 === "string") return v.e164;
  return "";
}

const optionsOf = (a: AttributeDef): Options => a.config.options as Options;

export async function caseSummary(tx: Tx, loaded: LoadedCase): Promise<CaseSummary> {
  const names = await one<{ process_name: string; object_name: string }>(
    tx,
    sql`SELECT p.name AS process_name, o.name AS object_name
          FROM processes p JOIN objects o ON o.id = p.object_id WHERE p.id = ${loaded.row.process_id}`,
  );
  const shown = loaded.attributes.filter((a) => !a.archived_at);
  const recordValues = await readValues(
    tx,
    { record_id: loaded.row.record_id },
    shown.filter((a) => a.process_id === null),
    null,
  );
  const caseValues = await readValues(tx, { case_id: loaded.row.id }, shown, null);
  const facts: CaseSummary["facts"] = [];
  for (const a of shown) {
    const own = caseValues[a.slug];
    const value =
      own === null || own === undefined || (Array.isArray(own) && own.length === 0)
        ? recordValues[a.slug]
        : own;
    const text = displayValue(a.type, value, optionsOf(a));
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
      const text = displayValue(field.type, intake?.values[field.slug], field.options);
      if (text) facts.push({ label: field.label, value: text });
    }
  }
  return {
    processName: names?.process_name ?? "",
    objectName: names?.object_name ?? "",
    facts,
  };
}
