import type { FormField } from "@ofrecord/schemas";
import { addressParts, countedAttributeTypes } from "@ofrecord/schemas/lists";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { apiFetch, type Output } from "./api";
import { previewFor } from "./case";
import type { Body } from "./command";
import { keys } from "./keys";
import { useOnline } from "./online";
import { type Attribute, processes } from "./tables";

// Starting a case from its process's intake form (docs/client-architecture.md, starting a case).

/** The Project's processes a case can start under, by the predicate `start-case` finds them with. */
export const startableProcesses = (projectId: string) =>
  processes.listOptions({ project_id: projectId, startable: true, limit: 200 });

/** The process the new case page lays out: the only startable one, else the one `slug` names; none means choose. */
export const processToStart = <P extends { slug: string }>(startable: P[], slug?: string) =>
  startable.length === 1 ? startable[0] : startable.find((p) => p.slug === slug);

/** The new case page's address: the process it starts under, by slug, when several can. */
export const newCaseSearch = ({
  process,
}: Record<string, unknown>): { process?: string | undefined } => ({
  process: typeof process === "string" && process !== "" ? process : undefined,
});

/** How long a start's dry run of one body is taken as current, so hovering again asks nothing. */
const START_PREVIEW_MS = 30_000;
/** How long intent must rest on Start case before its dry run is asked for. */
const INTENT_MS = 150;

/**
 * A start's dry run, asked for with the body as it is then on Start case's intent, so the line under
 * it says what starting will do, which requirements it introduces and whom each asks (wave 7, CP-5),
 * and a start past a held Check (tier 4) is confirmed by it; `of` gives it for exactly the body
 * asked for. Intent asks once it rests a moment (`askSoon`), and one body's answer is kept briefly,
 * so passing over the button again runs no second start.
 */
export function useStartPreview(projectId: string) {
  const online = useOnline();
  const [asked, ask] = useState<Body<"start-case"> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const preview = useQuery({
    queryKey: keys.startPreview(projectId, asked ?? {}),
    queryFn: ({ signal }) =>
      apiFetch(
        "start-case",
        { ...(asked ?? { process_id: "" }), project_id: projectId },
        { dryRun: true, signal },
      ) as Promise<Extract<Output<"start-case">, { dry_run: true }>>,
    staleTime: START_PREVIEW_MS,
    enabled: asked !== null && online,
  });
  const askSoon = (body: Body<"start-case">) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => ask(body), INTENT_MS);
  };
  return {
    ask,
    askSoon,
    asked,
    of: (body: Body<"start-case">) => previewFor(preview, asked, body),
  };
}

/** One process with its intake form, which the new case page lays out. */
export const processOptions = (projectId: string, processId: string) =>
  queryOptions({
    queryKey: keys.process(projectId, processId),
    queryFn: ({ signal }) =>
      apiFetch("get-process", { project_id: projectId, process_id: processId }, { signal }),
  });

/**
 * A value's field as a form lays it out, from an intake form's field or a record's attribute: its
 * slug, label, and type; whether it is required; its description, options, and one currency;
 * whether it holds several values; a rating's maximum; the object a record is chosen from; and
 * whether a text answer runs to several lines.
 */
export interface ValueField {
  slug: string;
  label: string;
  type: string;
  required?: boolean | undefined;
  description?: string | undefined;
  options?: { id: string; label: string }[] | undefined;
  currency?: string | undefined;
  multiple?: boolean;
  max?: number | undefined;
  objectId?: string | undefined;
  long?: boolean;
  /** The record a form edits, which its record choices leave out. */
  self?: string | undefined;
}

/** An attribute a form's field may save to, as far as the field reads it. */
export type SavedTo = Pick<Attribute, "slug" | "config">;

/**
 * An intake form's field, whose text runs to several lines when it sets no attribute; a record
 * field chooses from the object of the attribute it saves to, one of `attributes`.
 */
export const fieldOfForm = (field: FormField, attributes: readonly SavedTo[] = []): ValueField => {
  const saved = attributes.find((a) => a.slug === field.attribute);
  return {
    ...field,
    long: !field.attribute,
    objectId: (saved?.config as { object_id?: string } | undefined)?.object_id,
  };
};

/** A record's attribute as its field; Choices take several values by their own control, and an address holds one. */
export function fieldOfAttribute(a: Attribute): ValueField {
  const config = a.config as Pick<ValueField, "options" | "currency" | "max"> & {
    object_id?: string;
  };
  return {
    slug: a.slug,
    label: a.name,
    type: a.type,
    required: a.is_required,
    options: config.options,
    currency: config.currency,
    // Choices and an address hold their own number of values.
    multiple: a.is_multi_value && !(countedAttributeTypes as readonly string[]).includes(a.type),
    max: config.max,
    objectId: config.object_id,
  };
}

/**
 * The values a form sends, from what the reader filled in: each field's value in its type's shape,
 * a list for one that holds several, and nothing for a field left empty. Nothing is checked here:
 * a value that cannot be shaped is sent as typed, and the server says why it is refused.
 */
export function formValues(fields: readonly ValueField[], data: FormData): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    const value = field.multiple ? several(field, data) : shape(field, data, field.slug);
    if (value !== undefined) values[field.slug] = value;
  }
  return values;
}

/** Each value the reader gave a field that holds several, in order; nothing for none. */
function several(field: ValueField, data: FormData) {
  const given = data
    .getAll(field.slug)
    .map((_, i) => shape(field, data, field.slug, i))
    .filter((v) => v !== undefined);
  return given.length ? given : undefined;
}

/** An address from its parts' fields, those left empty left out; nothing when all are. */
function address(data: FormData, name: string) {
  const parts = addressParts.flatMap((part) => {
    const typed = String(data.get(`${name}.${part}`) ?? "").trim();
    return typed ? [[part, typed]] : [];
  });
  return parts.length ? Object.fromEntries(parts) : undefined;
}

function shape(field: ValueField, data: FormData, name: string, index = 0): unknown {
  if (field.type === "multi_select") {
    const chosen = data.getAll(name).map(String);
    return chosen.length ? chosen.map((option_id) => ({ option_id })) : undefined;
  }
  if (field.type === "location") return address(data, name);
  const typed = data.getAll(name)[index];
  if (typeof typed !== "string" || typed.trim() === "") return undefined;
  switch (field.type) {
    case "number":
    case "rating": {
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
    case "record_reference":
      return { record_id: typed };
    case "actor_reference":
      return { actor_id: typed };
    default:
      return typed;
  }
}
