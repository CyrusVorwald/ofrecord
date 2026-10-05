import { z } from "zod";
import { asOf, nullableProject, rowId, slug } from "../inputs.ts";
import { page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";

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

/** What an Attribute belongs to: an Object, or one Process's own facts. */
export const attributeOwnerKinds = ["object", "process"] as const;

/**
 * The Attribute types, in the order the service's type rules declare them (packages/service,
 * records/values.ts); a service test holds the two lists equal.
 */
export const attributeTypeNames = [
  "text",
  "email",
  "phone",
  "number",
  "rating",
  "currency",
  "date",
  "timestamp",
  "checkbox",
  "select",
  "multi_select",
  "location",
  "record_reference",
  "actor_reference",
] as const;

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
    updated_at: z.string(),
    values: z.record(z.string(), z.unknown()),
  })
  .meta({ id: "RecordRow" });

export const ValueRow = z
  .object({
    id: z.string(),
    attribute_id: z.string(),
    attribute: z.string(),
    value: z.unknown(),
    ordinal: z.number().int(),
    active_from: z.string(),
    active_until: z.string().nullable(),
    channel: z.string(),
    history_id: z.string().nullable(),
    created_by_actor_id: z.string(),
    /** Set when a Case on the Record held the value rather than the Record itself. */
    case_id: z.string().nullable(),
  })
  .meta({ id: "ValueRow" });

const attributeBody = {
  name: z.string().min(1),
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
  input: z.object({ project_id: nullableProject, ...pageInput }),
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
  input: z
    .object({ object_id: rowId.optional(), process_id: rowId.optional(), ...pageInput })
    .refine(
      (v) => v.object_id !== undefined || v.process_id !== undefined,
      "Name an object or a process.",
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
  input: z.object({
    project_id: nullableProject,
    name: z.string().min(1),
    plural_name: z.string().min(1),
    slug,
  }),
  output: ObjectRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Create the object {name}.",
  description: "Creates an object, organization-level or in a project.",
});

export const updateObject = contract({
  name: "update-object",
  group: "data",
  kind: "write",
  tier: 2,
  method: "PATCH",
  path: "/objects/{object_id}",
  input: z.object({
    object_id: rowId,
    name: z.string().min(1).optional(),
    plural_name: z.string().min(1).optional(),
  }),
  output: ObjectRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Rename the object.",
  description: "Renames an object.",
});

export const createAttribute = contract({
  name: "create-attribute",
  group: "data",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/attributes",
  input: z
    .object({ object_id: rowId.optional(), process_id: rowId.optional(), ...attributeBody })
    .refine(
      (v) => (v.object_id === undefined) !== (v.process_id === undefined),
      "Name an object or a process, not both.",
    ),
  output: AttributeRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Add the attribute {name}.",
  description: "Adds an attribute to an object or a process.",
});

export const updateAttribute = contract({
  name: "update-attribute",
  group: "data",
  kind: "write",
  tier: 2,
  method: "PATCH",
  path: "/attributes/{attribute_id}",
  input: z.object({
    attribute_id: rowId,
    name: z.string().min(1).optional(),
    is_required: z.boolean().optional(),
    is_unique: z.boolean().optional(),
    default_value: z.unknown().optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  }),
  output: AttributeRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Change the attribute.",
  description:
    "Changes an attribute's name, requiredness, uniqueness, default, or options. Turning uniqueness on fails while duplicates exist.",
});

export const archiveAttribute = contract({
  name: "archive-attribute",
  group: "data",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/attributes/{attribute_id}/archive",
  input: z.object({ attribute_id: rowId }),
  output: AttributeRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Archive the attribute. Its values stay readable.",
  destructive: true,
  description: "Archives an attribute; built-in attributes cannot be archived.",
});

export const listRecords = contract({
  name: "list-records",
  group: "data",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/records",
  input: z.object({
    object_id: rowId,
    project_id: nullableProject,
    as_of: asOf,
    ...pageInput,
  }),
  output: page(RecordRow),
  permissions: ["project.read"],
  description: "The records of an object with their current values, or their values as of a time.",
});

export const getRecordsByIds = contract({
  name: "get-records-by-ids",
  group: "data",
  kind: "read",
  tier: 1,
  method: "POST",
  path: "/records/by-ids",
  input: z.object({ ids: z.array(rowId).min(1).max(200), as_of: asOf }),
  output: z.object({ items: z.array(RecordRow) }),
  permissions: ["project.read"],
  description: "Records by id, with their values; ids the caller cannot see are left out.",
});

export const getRecordHistory = contract({
  name: "get-record-history",
  group: "data",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/records/{record_id}/history",
  input: z.object({ record_id: rowId, as_of: asOf, ...pageInput }),
  output: page(ValueRow),
  permissions: ["project.read"],
  description:
    "Every value a record and its cases have held, with the interval each was active. As of a time, a value closed later reads as still active.",
});

export const createRecord = contract({
  name: "create-record",
  group: "data",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/records",
  input: z.object({
    object_id: rowId,
    project_id: nullableProject,
    values: z.record(z.string(), z.unknown()).default({}),
  }),
  output: RecordRow,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Create the record.",
  description: "Creates a record of an object with its first values.",
});

export const updateRecord = contract({
  name: "update-record",
  group: "data",
  kind: "write",
  tier: 2,
  method: "PATCH",
  path: "/records/{record_id}",
  input: z.object({ record_id: rowId, values: z.record(z.string(), z.unknown()) }),
  output: RecordRow,
  permissions: ["project.write"],
  confirmation: "Change the record's values. Earlier values are kept.",
  description:
    "Sets values on a record; every earlier value stays in its history. Open cases about the record are re-evaluated.",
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
  createRecord,
  updateRecord,
];
