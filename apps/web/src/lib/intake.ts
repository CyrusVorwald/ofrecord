import type { FormField, FormSchema } from "@ofrecord/schemas";
import { queryOptions } from "@tanstack/react-query";
import { apiFetch } from "./api";
import { keys } from "./keys";
import { processes } from "./tables";

// Starting a case from its process's intake form (docs/client-architecture.md, starting a case).

/** The Project's processes a case can start under, by the predicate `start-case` finds them with. */
export const startableProcesses = (projectId: string) =>
  processes.listOptions({ project_id: projectId, startable: true, limit: 200 });

/** One process with its intake form, which the new case page lays out. */
export const processOptions = (projectId: string, processId: string) =>
  queryOptions({
    queryKey: keys.process(projectId, processId),
    queryFn: ({ signal }) =>
      apiFetch("get-process", { project_id: projectId, process_id: processId }, { signal }),
  });

/**
 * The intake values `start-case` takes, from the form as the reader filled it: each field's value in
 * its type's shape, and nothing for a field left empty. Nothing is checked here: a value that cannot
 * be shaped is sent as typed, and the server says why it is refused.
 */
export function intakeValues(schema: FormSchema, data: FormData): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of schema.fields) {
    const value = shape(field, data);
    if (value !== undefined) values[field.slug] = value;
  }
  return values;
}

function shape(field: FormField, data: FormData): unknown {
  if (field.type === "multi_select") {
    const chosen = data.getAll(field.slug).map(String);
    return chosen.length ? chosen.map((option_id) => ({ option_id })) : undefined;
  }
  const typed = data.get(field.slug);
  if (typeof typed !== "string" || typed.trim() === "") return undefined;
  switch (field.type) {
    case "number": {
      const number = Number(typed);
      return Number.isFinite(number) ? number : typed;
    }
    case "currency":
      return { amount: typed, currency: field.currency };
    // The browser's field holds a local time without its offset; the API takes an instant.
    case "timestamp": {
      const instant = new Date(typed);
      return Number.isNaN(instant.getTime()) ? typed : instant.toISOString();
    }
    case "checkbox":
      return typed === "true";
    case "select":
      return { option_id: typed };
    default:
      return typed;
  }
}
