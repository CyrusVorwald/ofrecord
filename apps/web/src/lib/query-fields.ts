import {
  attributeKind,
  builtInField,
  builtInFields,
  conditionsOf,
  evidenceStates,
  evidenceWords,
  type QueryField,
  type QuerySubject,
  timelinessValues,
  timelinessWords,
} from "@ofrecord/schemas/query";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { requirementStatusLabels } from "./format";
import { processOptions } from "./intake";
import { namingAttribute } from "./record-display";
import type { SubjectSearch } from "./subject-search";
import { type Attribute, attributeList, processList } from "./tables";

// The fields a filter of a list may name (docs/client/lists.md, The case list, Views, and My work, the filter bar): a subject's
// built-in fields and the Attributes of its Records, each with what it holds, so the Filter menu,
// a chip, and a refusal word one field the same way the server does (`@ofrecord/schemas/query`).

/** A built-in field the code names by a constant key; a key the subject does not have is a mistake. */
export function fieldOf(subject: QuerySubject, key: string): QueryField {
  const field = builtInField(subject, key);
  if (!field) throw new Error(`The ${subject} have no field ${key}.`);
  return field;
}

/** A field the list offers, with its options where it holds a closed set, by id and label. */
export interface ListField extends QueryField {
  options?: { id: string; label: string }[];
  /** The Attribute it is, for a value's own control. */
  attribute?: Attribute;
  /** The Object a built-in reference's values are records of: the Party Object, say. */
  recordObjectId?: string | undefined;
}

/** An Attribute as a field, or none for one no filter can test (an address) or one archived. */
export function attributeField(a: Attribute): ListField | null {
  const kind = attributeKind(a.type, a.is_multi_value);
  if (!kind || a.archived_at) return null;
  const { options } = a.config;
  return {
    key: `attribute:${a.id}`,
    name: a.name,
    ...kind,
    ...(options ? { options } : {}),
    attribute: a,
  };
}

/** The built-in fields the Filter menu offers by name beside the controls it has for the rest. */
const offered: Record<QuerySubject, readonly string[]> = {
  cases: ["number", "title", "started", "finished", "updated"],
  requirements: [],
  decisions: [],
  records: ["title", "created"],
};

/** A subject's built-in fields the menu offers, by name. */
const builtIns = (subject: QuerySubject): ListField[] =>
  builtInFields[subject].filter((f) => offered[subject].includes(f.key));

/**
 * The fields a Project's case list may filter by: its built-in fields and the Attributes of every
 * Process's Object and of each Process, read while `enabled` (the Filter menu open, or a filter
 * that names one shown).
 */
export function useCaseFields(projectId: string, enabled: boolean) {
  const processes = useQuery({ ...processList(projectId), enabled }).data?.items ?? [];
  const owners = [
    ...new Set(processes.map((p) => `object:${p.object_id}`)),
    ...processes.map((p) => `process:${p.id}`),
  ];
  const lists = useQueries({
    queries: owners.map((owner) => {
      const [kind, id] = owner.split(":") as ["object" | "process", string];
      return {
        ...attributeList(kind === "object" ? { object_id: id } : { process_id: id }),
        enabled,
      };
    }),
  });
  const attributes = lists.flatMap((l) => l.data?.items ?? []);
  return useFields("cases", attributes);
}

/**
 * The fields an Object's record list may filter by. Where a text Attribute names each record, the
 * built-in Name is left out of the menu, which lists that Attribute, so a Party lists one Name
 * (wave 7); where the name comes from a reference, or no Attribute names records, the built-in
 * Name, the name each record shows, stays. A filter saved on either still reads as its chip.
 */
export function useRecordQueryFields(
  objectId: string,
  enabled = true,
  titleAttributeId: string | null = null,
) {
  const attributes = useQuery({ ...attributeList({ object_id: objectId }), enabled }).data?.items;
  const { fields, fieldOf } = useFields("records", attributes ?? []);
  return {
    fields: withoutBuiltInName(fields, attributes ?? [], titleAttributeId),
    fieldOf,
  };
}

/** A records list's fields less the built-in Name, where a text Attribute names each record. */
export function withoutBuiltInName(
  fields: ListField[],
  attributes: readonly Attribute[],
  titleAttributeId: string | null,
) {
  const naming = namingAttribute({ title_attribute_id: titleAttributeId }, attributes);
  return naming?.type === "text" ? fields.filter((f) => f.key !== "title") : fields;
}

/** A subject's fields: its built-in ones, then each Attribute once, in the order read. */
function useFields(subject: QuerySubject, attributes: Attribute[]) {
  const seen = new Set<string>();
  const fields = [
    ...builtIns(subject),
    ...attributes.flatMap((a) => {
      if (seen.has(a.id)) return [];
      seen.add(a.id);
      return attributeField(a) ?? [];
    }),
  ];
  return { fields, fieldOf: (key: string) => fields.find((f) => f.key === key) };
}

/**
 * The Project's processes and the definitions of their current versions, read while `enabled`:
 * where a list names their requirements, and Insights their stages.
 */
export function useProcessDefinitions(projectId: string, enabled: boolean) {
  const processes = useQuery({ ...processList(projectId), enabled }).data?.items ?? [];
  const versions = useQueries({
    queries: processes.map((p) => ({ ...processOptions(projectId, p.id), enabled })),
  });
  const definitions = versions.flatMap((v) => {
    const definition = v.data?.current_version?.definition;
    return definition ? [definition] : [];
  });
  return { processes, definitions };
}

/**
 * The fields the Decisions and Requirements lists filter by (wave 7, CL-6), each a built-in field of
 * the subject with its values where they are a closed set: the requirements of the Project's
 * processes by name, a status, a timeliness, how evidence was opened, and the processes; a person
 * opens its own editor. Read while `enabled`.
 */
function useSubjectFields(
  projectId: string,
  subject: "requirements" | "decisions",
  enabled: boolean,
): ListField[] {
  const { processes, definitions } = useProcessDefinitions(projectId, enabled);
  const requirements = new Map<string, string>();
  for (const d of definitions)
    for (const r of d.requirements) if (!requirements.has(r.id)) requirements.set(r.id, r.name);
  const field = (key: string, options?: { id: string; label: string }[]): ListField => ({
    ...fieldOf(subject, key),
    ...(options ? { options } : {}),
  });
  const shared = {
    requirement: field(
      "requirement",
      [...requirements].map(([id, label]) => ({ id, label })),
    ),
    process: field(
      "process",
      processes.map((p) => ({ id: p.id, label: p.name })),
    ),
  };
  return subject === "requirements"
    ? [
        shared.requirement,
        field(
          "status",
          Object.entries(requirementStatusLabels).map(([id, label]) => ({ id, label })),
        ),
        field(
          "timeliness",
          timelinessValues.map((id) => ({ id, label: timelinessWords[id] })),
        ),
        field("waiting_on"),
        shared.process,
      ]
    : [
        shared.requirement,
        field(
          "evidence",
          evidenceStates.map((id) => ({ id, label: evidenceWords[id] })),
        ),
        field("decided_by"),
        shared.process,
      ];
}

/**
 * The Filter menu's fields for a subject's list, whose requirement and process values read every
 * process's definition: read once the Filter control is reached for (`onReach`), or at once when the
 * address's filter names a requirement or a process, so its chip can name it.
 */
export function useSubjectListFields(
  projectId: string,
  subject: "requirements" | "decisions",
  search: SubjectSearch,
) {
  const [reached, setReached] = useState(false);
  const named =
    search.filter !== undefined &&
    conditionsOf(search.filter).some((c) => c.field === "requirement" || c.field === "process");
  const fields = useSubjectFields(projectId, subject, reached || named);
  return { fields, onReach: () => setReached(true) };
}
