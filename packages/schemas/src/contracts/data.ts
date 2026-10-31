import { z } from "zod";
import { since } from "../api-versions.ts";
import { valuesByName } from "../bounded.ts";
import { attributeKey, filterFor } from "../case-query.ts";
import { Issue } from "../envelope.ts";
import {
  named,
  nullableProject,
  oneFieldSet,
  optionalInstant,
  queryBoolean,
  rowId,
  searchQuery,
  slug,
} from "../inputs.ts";
import { UPDATE_RECORDS_MAX } from "../limits.ts";
import {
  attributeOwnerKinds,
  attributeTypeNames,
  emailAddressStates,
  recordSorts,
  sortDirections,
} from "../lists.ts";
import { countedPage, page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { CaseListItem, Fact, RecordLink, ValueCounts, valueCountInput } from "./cases.ts";

/** Data group (docs/api-surface.md, Data): Objects, Attributes, Records, and their values. */

export const ObjectRow = z
  .object({
    id: z.string(),
    project_id: z.string().nullable(),
    name: z.string(),
    plural_name: z.string(),
    slug: z.string(),
    is_builtin: z.boolean(),
    /**
     * The Attribute whose value names each Record (wave 7), chosen in the Object's settings; null
     * keeps the rule, its first text or record Attribute, in the order they were made, that holds a value.
     */
    title_attribute_id: since(z.string().nullable(), "2026-10-21"),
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
const disabling = z
  .object({ open_cases: z.int(), unasked_cases: z.int(), confirmation: z.string() })
  .nullable();
const PartyPerson = ParticipantRow.extend({ disabling }).meta({ id: "PartyPerson" });

/**
 * A person outside the organization, in the list of all of them (wave 7, SET-X4), as Slack's admin
 * lists its guests: their party's name beside its Record, when a case last asked them (their newest
 * Assignment), and what disabling them would close, as on the party's page.
 */
export const ParticipantListRow = ParticipantRow.extend({
  party_name: z.string(),
  last_asked_at: z.string().nullable(),
  disabling,
}).meta({ id: "ParticipantListRow" });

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
    /** For a reference the reader can see, the Record it names, so the value links to it (wave 7). */
    reference: since(RecordLink.nullable(), "2026-10-21"),
    /**
     * For a value an import wrote or put back, that import, when the reader reads it, so the
     * history says "by import parties.csv" with a link (records-lists RL-6); else null.
     */
    import: since(z.object({ id: z.string(), file_name: z.string() }).nullable(), "2026-10-21"),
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
  config: valuesByName().optional(),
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
  dryRun: true,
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
    /**
     * The text or record Attribute of the object whose value names each record; null goes back to
     * the rule, its first such Attribute that holds a value. Left as it is when absent.
     */
    title_attribute_id: since(rowId.nullable().optional(), "2026-10-21"),
  }),
  output: ObjectRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Change the object's names, or which attribute names each record.",
  errors: ["project-archived"],
  description:
    "Renames an object, or chooses the attribute that names each of its records. Choosing one names every case about its records again.",
});

export const createAttribute = contract({
  name: "create-attribute",
  group: "data",
  kind: "write",
  dryRun: true,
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
  dryRun: true,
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
    config: valuesByName().optional(),
  }),
  output: AttributeRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Change the attribute.",
  errors: ["attribute-in-use", "project-archived"],
  description:
    "Changes an attribute's name, requiredness, uniqueness, default, or options. Turning uniqueness on fails while duplicates exist, and clearing a default fails while a step of a current process would then never apply.",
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

export const restoreAttribute = contract({
  name: "restore-attribute",
  group: "data",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  path: "/attributes/{attribute_id}/restore",
  input: z.strictObject({ attribute_id: rowId }),
  output: AttributeRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Bring the attribute back. Records and forms can use it again.",
  idempotent: true,
  errors: ["project-archived"],
  description:
    "Brings an archived attribute back, its values as they were; where archiving it gave its object's naming back to the rule and no naming was chosen since, it names the object's records again. Restoring one that is not archived changes nothing.",
});

/**
 * What uses an Attribute (wave 7, OR-10): each Process the caller sees whose current version names
 * it, by the parts that do, each intake Form they see whose current version sets it, and how many
 * uses they cannot see, as `archive-attribute` counts them. For an Organization's Object, each names
 * its Project, since its Processes may be in any.
 */
export const AttributeUses = z
  .object({
    attribute_id: z.string(),
    processes: z.array(
      z.object({
        name: z.string(),
        project_name: z.string().nullable(),
        /** The parts that name it: "Legal review", "the rule table Vendor risk", "the check Within budget". */
        parts: z.array(z.string()),
      }),
    ),
    forms: z.array(z.object({ name: z.string(), project_name: z.string().nullable() })),
    /** How many uses the caller cannot see: counted, never named (review S2). */
    hidden: z.int(),
    /** Why archiving it is refused while these use it, as `archive-attribute` says it. */
    archive_refusal: z.string(),
  })
  .meta({ id: "AttributeUses" });

export const listAttributeUses = contract({
  name: "list-attribute-uses",
  group: "data",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/attribute-uses",
  input: oneFieldSet(
    z
      .strictObject({ object_id: rowId.optional(), process_id: rowId.optional() })
      .refine(
        (v) => (v.object_id === undefined) !== (v.process_id === undefined),
        "Name an object or a process.",
      ),
    ["object_id"],
    ["process_id"],
  ),
  output: z.object({ items: z.array(AttributeUses) }),
  permissions: ["project.definitions.manage"],
  description:
    "What uses each attribute of an object or a process: the processes the caller sees whose current version names it, by the parts that do, the intake forms they see that set it, and how many uses in every project they cannot see, with the sentence archiving it would be refused with. Attributes nothing uses are left out.",
});

/**
 * The link of each reference value on a page of Records (wave 7): the Record holding it, the
 * Attribute's key, and the Record it names, one the caller can read. Beside the rows, which the
 * change feed replicates unchanged.
 */
const ReferenceLinks = since(
  z.array(z.object({ record_id: z.string(), slug: z.string(), reference: RecordLink })).optional(),
  "2026-10-21",
);

/** The case a records list shows beside a record (wave 7): its latest open case, else its latest. */
const RecordCase = z
  .object({
    record_id: z.string(),
    case: CaseListItem,
    project_slug: z.string(),
    /** How many more cases about the record the caller can read. */
    more: z.int(),
  })
  .meta({ id: "RecordCase" });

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
    /** The order: as the records were made, or by one attribute's value, which `sort_attribute` names (wave 7). */
    sort: since(z.enum(recordSorts).default("created"), "2026-10-21"),
    sort_attribute: since(attributeKey.optional(), "2026-10-21"),
    direction: since(z.enum(sortDirections).default("asc"), "2026-10-21"),
    /** Whether each record on the page comes with the case shown for it in `cases` (wave 7). */
    cases: since(queryBoolean.optional(), "2026-10-21"),
    ...pageInput,
  }),
  output: page(RecordRow).extend({
    /** On the first page, how many records the filter and search keep; null on later pages. */
    total: since(z.int().nullable(), "2026-10-21"),
    /**
     * With `cases`, for each record on the page that has a case the caller can read: its latest
     * open case, else its latest, and how many more it has.
     */
    cases: since(z.array(RecordCase).optional(), "2026-10-21"),
    /** The link of each reference value on the page the caller can follow. */
    links: ReferenceLinks,
  }),
  permissions: ["project.read"],
  description:
    "The records of an object with their current values, or their values as of a time, as they were made or by an attribute's value, a record with none last; with a filter, those it keeps; with q, those whose display name contains it, the name itself first, then names that start with it. The first page counts them all.",
});

/**
 * Records found by name across a Project (wave 7): those of its objects and of the Organization's,
 * as the command palette finds them.
 */
export const searchRecords = contract({
  name: "search-records",
  group: "data",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/record-search",
  input: z.strictObject({
    /** The Project whose Objects to search, with the Organization's; every open Project the caller reads when left out. */
    project_id: rowId.optional(),
    q: searchQuery,
    limit: z.coerce.number().int().min(1).max(50).default(5),
  }),
  output: z.object({
    items: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        object_id: z.string(),
        object_slug: z.string(),
        object_name: z.string(),
        /** The Project the Record is in; null for a Record of an Organization's Object, such as a Party. */
        project_id: z.string().nullable(),
      }),
    ),
    /** How many Records match in all, of which `items` are the best. */
    total: z.int(),
  }),
  permissions: [],
  description:
    "Records whose display name contains q, the name itself first, then names that start with it, then the rest, those the caller can read: of a project's objects and the organization's, or, with no project, of every open project the caller reads and the organization's. The answer says how many match in all.",
});

export const getRecordsByIds = contract({
  name: "get-records-by-ids",
  group: "data",
  kind: "read",
  tier: 1,
  method: "POST",
  path: "/records/by-ids",
  input: z.strictObject({ ids: z.array(rowId).min(1).max(200), as_of: optionalInstant }),
  output: z.object({ items: z.array(RecordWithPeople), links: ReferenceLinks }),
  permissions: ["project.read"],
  description:
    "Records by id, with their values; ids the caller cannot see are left out. A party's record lists the people invited for it. `links` names, for each value that refers to a record the caller can read, that record and its object.",
});

export const getRecordHistory = contract({
  name: "get-record-history",
  group: "data",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/records/{record_id}/history",
  input: z.strictObject({
    record_id: rowId,
    as_of: optionalInstant,
    /** Only the values of the Attribute with this key, as a value's own history reads them (wave 7). */
    attribute: since(slug.optional(), "2026-10-21"),
    ...pageInput,
  }),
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
    /**
     * On the first page, whether a change to the record re-checks open cases (wave 7): every open
     * case about it or naming it, counted as the System counts them, with how many only when the
     * caller can read every one of them; null on later pages.
     */
    rechecks: since(
      z.object({ any: z.boolean(), count: z.int().nullable() }).nullable().optional(),
      "2026-10-21",
    ),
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
  dryRun: true,
  tier: 2,
  method: "POST",
  path: "/records",
  input: z.strictObject({
    object_id: rowId,
    values: valuesByName().prefault({}),
  }),
  output: RecordRow.extend({
    /**
     * The defaults the new record was made without because the check refuses them (an email
     * default set before email values were checked), each the attribute's key and why; absent when
     * none was (records-lists review R2-N8).
     */
    defaults_left_out: since(
      z.array(z.object({ attribute: z.string(), why: z.string() })).optional(),
      "2026-10-21",
    ),
  }).meta({ id: "CreatedRecord" }),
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
  dryRun: true,
  tier: 2,
  method: "PATCH",
  path: "/records/{record_id}",
  input: z.strictObject({
    record_id: rowId,
    values: valuesByName(),
    /**
     * What each named value must hold now for the change to apply, as an Undo sends it (wave 7):
     * a value someone changed since answers 409, naming who.
     */
    expected: since(valuesByName().optional(), "2026-10-21"),
  }),
  output: RecordRow,
  permissions: ["project.write"],
  confirmation: "Change the record's values. Earlier values are kept.",
  errors: ["project-archived"],
  description:
    "Sets values on a record; every earlier value stays in its history. Open cases about the record are re-evaluated once for the whole change. Every problem is named at once, each at its value; a value another record holds for a unique attribute answers 409, and so does a value that no longer holds what `expected` says, naming who changed it.",
});

/**
 * Several records' values changed in one request (wave 7, records-lists RL-7), as a list's
 * selection sends a bulk edit and its Undo: each record as `update-record` changes it, a refused
 * one leaving the others, and the open cases of every record changed re-evaluated together.
 */
export const updateRecords = contract({
  name: "update-records",
  group: "data",
  kind: "write",
  dryRun: true,
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  path: "/records/updates",
  input: z.strictObject({
    records: z
      .array(
        z.strictObject({
          record_id: rowId,
          values: valuesByName(),
          /** What each named value must hold now, as `update-record`'s `expected`. */
          expected: valuesByName().optional(),
        }),
      )
      .min(1)
      .max(UPDATE_RECORDS_MAX),
  }),
  output: z.object({
    /** Each record changed, or unchanged since it already held the values, as `update-record` answers it. */
    items: z.array(
      RecordRow.extend({
        /** What each value sent held before the change, which an Undo sends back. */
        previous: z.record(z.string(), z.unknown()),
        /** The keys of the values the change moved; empty when the record held them already. */
        changed: z.array(z.string()),
      }),
    ),
    /** Each record left as it was, with why: the sentence, and each problem at its value. */
    refused: z.array(
      z.object({
        record_id: z.string(),
        message: z.string(),
        issues: z.array(Issue),
      }),
    ),
    /**
     * The open cases the change re-checks, as `list-record-cases` counts them for one record:
     * whether any, and how many only when the caller reads every one of them.
     */
    rechecks: z.object({ any: z.boolean(), count: z.int().nullable() }),
  }),
  permissions: ["project.write"],
  confirmation: "Change the records' values. Earlier values are kept.",
  errors: ["project-archived"],
  description:
    "Sets values on several records, each as update-record sets them: every earlier value stays in its history, every problem with a record's values is named at its value, and a value that no longer holds what `expected` says is refused, naming who changed it. A record the caller cannot change, or whose values are refused, is answered in `refused` and the others are changed; when none may change, the request is refused as `update-record` refuses one record (not found, then not permitted, then refused). Each record changed answers `previous`, what its values held before, and `changed`, the keys the change moved. A unique attribute is set on one record at a time. The open cases of the records changed are re-evaluated once each for the whole change, and `rechecks` says how many.",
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
  restoreAttribute,
  listAttributeUses,
  listRecords,
  searchRecords,
  getRecordsByIds,
  getRecordHistory,
  listRecordCases,
  createRecord,
  updateRecord,
  updateRecords,
  countRecordValues,
];
