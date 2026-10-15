import { z } from "zod";
import { since } from "../api-versions.ts";
import { filterFor } from "../case-query.ts";
import {
  named,
  nullableProject,
  oneFieldSet,
  optionalInstant,
  rowId,
  searchQuery,
  slug,
} from "../inputs.ts";
import { attributeOwnerKinds, attributeTypeNames, emailAddressStates } from "../lists.ts";
import { countedPage, page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { CaseListItem, Fact, ValueCounts, valueCountInput } from "./cases.ts";

/** Data group (docs/api-surface.md, Data): Objects, Attributes, Records, and their values. */

export const ObjectRow = z
  .object({
    id: z.string(),
    project_id: z.string().nullable(),
    name: z.string(),
    plural_name: z.string(),
    slug: z.string(),
    is_builtin: z.boolean(),
    archived_at: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .meta({ id: "ObjectRow" });

export const AttributeRow = z
  .object({
    id: z.string(),
    project_id: z.string().nullable(),
    owner_kind: z.enum(attributeOwnerKinds),
    object_id: z.string().nullable(),
    process_id: z.string().nullable(),
    name: z.string(),
    slug: z.string(),
    type: z.enum(attributeTypeNames),
    is_required: z.boolean(),
    is_unique: z.boolean(),
    is_multi_value: z.boolean(),
    is_builtin: z.boolean(),
    default_value: z.unknown().nullable(),
    config: z.record(z.string(), z.unknown()),
    archived_at: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .meta({ id: "AttributeRow" });

export const RecordRow = z
  .object({
    id: z.string(),
    object_id: z.string(),
    project_id: z.string().nullable(),
    archived_at: z.string().nullable(),
    created_at: z.string(),
    values: z.record(z.string(), z.unknown()),
    /** The display name: its first text value, on one line, or null when it holds none. */
    title: z.string().nullable(),
    /** The slug of the Attribute whose value is the title, or null when untitled. */
    title_slug: z.string().nullable(),
    /** Each value it holds as a person reads it, by Attribute, in creation order, the archived left out. */
    facts: z.array(Fact),
  })
  .meta({ id: "RecordRow" });

/**
 * An External Participant invited for a Party's Record (2; docs/api-surface.md, Organization): who
 * invited them and when; when they last acted on a case the reader reads; and when they were
 * disabled and by whom, null while they act by link.
 */
export const ParticipantRow = z
  .object({
    actor_id: z.string(),
    display_name: z.string(),
    email: z.string(),
    party_record_id: z.string(),
    invited_by_actor_id: z.string(),
    invited_at: z.string(),
    last_acted_at: z.string().nullable(),
    disabled_at: z.string().nullable(),
    disabled_by_actor_id: z.string().nullable(),
    /** Whether mail to their address is failing (wave 5), as a Member's `email_state` says. */
    email_state: z.enum(emailAddressStates).nullable(),
  })
  .meta({ id: "ParticipantRow" });

/**
 * A person on a Party's page (2): to a reader who may disable them, while enabled, what disabling
 * them would close, the open cases that ask them and how many of those would then ask no one, and
 * the confirmation that says so; null otherwise.
 */
const PartyPerson = ParticipantRow.extend({
  disabling: z
    .object({ open_cases: z.int(), unasked_cases: z.int(), confirmation: z.string() })
    .nullable(),
}).meta({ id: "PartyPerson" });

/** A Record by id, a Party's with the people invited for it (2), the enabled first. */
const RecordWithPeople = RecordRow.extend({
  people: z.array(PartyPerson).optional(),
}).meta({ id: "RecordWithPeople" });

export const ValueRow = z
  .object({
    id: z.string(),
    attribute_id: z.string(),
    attribute: z.string(),
    attribute_name: z.string(),
    value: z.unknown(),
    /** The value as a person reads it, as the Audit package prints it. */
    text: z.string(),
    ordinal: z.int(),
    active_from: z.string(),
    active_until: z.string().nullable(),
    channel: z.string(),
    history_id: z.string().nullable(),
    created_by_actor_id: z.string(),
    /** Set when a Case on the Record held the value rather than the Record itself. */
    case_id: z.string().nullable(),
    case_number: z.int().nullable(),
    /** The Project of the Case that held the value, or null when the Record held it. */
    project_id: z.string().nullable(),
  })
  .meta({ id: "ValueRow" });

const attributeBody = {
  name: named(),
  slug,
  type: z.enum(attributeTypeNames),
  is_required: z.boolean().optional(),
  is_unique: z.boolean().optional(),
  is_multi_value: z.boolean().optional(),
  default_value: z.unknown().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
};

export const listObjects = contract({
  name: "list-objects",
  group: "data",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/objects",
  input: z.strictObject({ project_id: nullableProject, ...pageInput }),
  output: page(ObjectRow),
  permissions: ["project.read"],
  description: "The objects the caller can see: organization-level ones and those of a project.",
});

export const listAttributeDefinitions = contract({
  name: "list-attribute-definitions",
  group: "data",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/attributes",
  input: oneFieldSet(
    z
      .strictObject({ object_id: rowId.optional(), process_id: rowId.optional(), ...pageInput })
      .refine(
        (v) => v.object_id !== undefined || v.process_id !== undefined,
        "Name an object or a process.",
      ),
    ["object_id"],
    ["process_id"],
    ["object_id", "process_id"],
  ),
  output: page(AttributeRow),
  permissions: ["project.read"],
  description: "The attributes of an object, a process, or both together.",
});

export const createObject = contract({
  name: "create-object",
  group: "data",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/objects",
  input: z.strictObject({
    project_id: nullableProject,
    name: named(),
    plural_name: named("plural name"),
    slug,
  }),
  output: ObjectRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Create the object {name}.",
  errors: ["project-archived"],
  description: "Creates an object, organization-level or in a project.",
});

export const updateObject = contract({
  name: "update-object",
  group: "data",
  kind: "write",
  tier: 2,
  idempotent: true,
  method: "PATCH",
  path: "/objects/{object_id}",
  input: z.strictObject({
    object_id: rowId,
    name: named().optional(),
    plural_name: named("plural name").optional(),
  }),
  output: ObjectRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Change the object's names.",
  errors: ["project-archived"],
  description: "Renames an object.",
});

export const createAttribute = contract({
  name: "create-attribute",
  group: "data",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/attributes",
  input: oneFieldSet(
    z
      .strictObject({ object_id: rowId.optional(), process_id: rowId.optional(), ...attributeBody })
      .refine(
        (v) => (v.object_id === undefined) !== (v.process_id === undefined),
        "Name an object or a process.",
      ),
    ["object_id"],
    ["process_id"],
  ),
  output: AttributeRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Add the attribute {name}.",
  errors: ["project-archived"],
  description: "Adds an attribute to an object or a process.",
});

export const updateAttribute = contract({
  name: "update-attribute",
  group: "data",
  kind: "write",
  tier: 2,
  idempotent: true,
  method: "PATCH",
  path: "/attributes/{attribute_id}",
  input: z.strictObject({
    attribute_id: rowId,
    name: named().optional(),
    is_required: z.boolean().optional(),
    is_unique: z.boolean().optional(),
    default_value: z.unknown().optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  }),
  output: AttributeRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Change the attribute.",
  errors: ["project-archived"],
  description:
    "Changes an attribute's name, requiredness, uniqueness, default, or options. Turning uniqueness on fails while duplicates exist.",
});

export const archiveAttribute = contract({
  name: "archive-attribute",
  group: "data",
  kind: "write",
  tier: 2,
  sensitive: ["removes"],
  method: "POST",
  path: "/attributes/{attribute_id}/archive",
  input: z.strictObject({ attribute_id: rowId }),
  output: AttributeRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Archive the attribute. Its values stay readable.",
  destructive: true,
  errors: ["attribute-in-use", "project-archived"],
  description:
    "Archives an attribute; built-in attributes cannot be archived, nor one the current version of a process or of an intake form uses.",
});

export const listRecords = contract({
  name: "list-records",
  group: "data",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/records",
  input: z.strictObject({
    object_id: rowId,
    project_id: nullableProject,
    /** Keeps the Records whose display name (`title`) contains it, whatever its case, ranked by how it matches. */
    q: since(searchQuery.optional(), "2026-10-11"),
    /**
     * The case query over the Object's Records (docs/api-surface.md, The case query): its name,
     * when it was made, and its Attributes. As JSON, or its JSON text in a query string.
     */
    filter: filterFor("records").optional(),
    as_of: optionalInstant,
    ...pageInput,
  }),
  output: page(RecordRow),
  permissions: ["project.read"],
  description:
    "The records of an object with their current values, or their values as of a time; with a filter, those it keeps; with q, those whose display name contains it, the name itself first, then names that start with it.",
});

export const getRecordsByIds = contract({
  name: "get-records-by-ids",
  group: "data",
  kind: "read",
  tier: 1,
  method: "POST",
  path: "/records/by-ids",
  input: z.strictObject({ ids: z.array(rowId).min(1).max(200), as_of: optionalInstant }),
  output: z.object({ items: z.array(RecordWithPeople) }),
  permissions: ["project.read"],
  description:
    "Records by id, with their values; ids the caller cannot see are left out. A party's record lists the people invited for it.",
});

export const getRecordHistory = contract({
  name: "get-record-history",
  group: "data",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/records/{record_id}/history",
  input: z.strictObject({ record_id: rowId, as_of: optionalInstant, ...pageInput }),
  output: page(ValueRow),
  permissions: ["project.read"],
  description:
    "Every value a record and its cases have held, with the interval each was active. As of a time, a value closed later reads as still active.",
});

export const listRecordCases = contract({
  name: "list-record-cases",
  group: "data",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/records/{record_id}/cases",
  input: z.strictObject({ record_id: rowId, ...pageInput }),
  output: countedPage(CaseListItem).extend({
    /** On the first page, each Project the cases are in, with how many, in the order the rows run. */
    projects: z
      .array(z.object({ id: z.string(), name: z.string(), slug: z.string(), total: z.int() }))
      .nullable(),
  }),
  permissions: ["project.read"],
  description:
    "The cases about a record or holding it in a current value, in every project the caller can read, grouped by project and newest first, each as the project's case list shows it.",
});

export const createRecord = contract({
  name: "create-record",
  group: "data",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/records",
  input: z.strictObject({
    object_id: rowId,
    values: z.record(z.string(), z.unknown()).default({}),
  }),
  output: RecordRow,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Create the record.",
  errors: ["project-archived"],
  description: "Creates a record of an object with its first values.",
});

export const updateRecord = contract({
  name: "update-record",
  group: "data",
  kind: "write",
  tier: 2,
  method: "PATCH",
  path: "/records/{record_id}",
  input: z.strictObject({ record_id: rowId, values: z.record(z.string(), z.unknown()) }),
  output: RecordRow,
  permissions: ["project.write"],
  confirmation: "Change the record's values. Earlier values are kept.",
  errors: ["project-archived"],
  description:
    "Sets values on a record; every earlier value stays in its history. Open cases about the record are re-evaluated. Every problem is named at once, each at its value; a value another record holds for a unique attribute answers 409.",
});

/**
 * Per-value counts for a records list's filter menu, as `count-case-values` counts a case list's:
 * over the Records the list's other filters keep, at its instant, among those the caller reads.
 */
export const countRecordValues = contract({
  name: "count-record-values",
  group: "data",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/record-values",
  input: z.strictObject({
    object_id: rowId,
    project_id: nullableProject,
    filter: filterFor("records").optional(),
    as_of: optionalInstant,
    ...valueCountInput,
  }),
  output: ValueCounts,
  permissions: ["project.read"],
  description:
    "How many of the records a list's filters keep hold each of some values of one attribute, and how many hold none, at an instant if one is given, counted over the records the caller can read. A filter menu shows them beside each value.",
});

export const dataContracts = [
  listObjects,
  listAttributeDefinitions,
  createObject,
  updateObject,
  createAttribute,
  updateAttribute,
  archiveAttribute,
  listRecords,
  getRecordsByIds,
  getRecordHistory,
  listRecordCases,
  createRecord,
  updateRecord,
  countRecordValues,
];
