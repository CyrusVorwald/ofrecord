import { z } from "zod";
import { since } from "../api-versions.ts";
import { boundedRecord } from "../bounded.ts";
import { requirementStatuses } from "../evaluation.ts";
import { FormSchema } from "../form.ts";
import { named, optionalInstant, queryBoolean, rowId, slug, versionReason } from "../inputs.ts";
import { VALUES_MAX } from "../limits.ts";
import { page, pageInput } from "../pagination.ts";
import { NewProcessDefinition, ProcessDefinition } from "../process-definition.ts";
import { contract } from "../registry.ts";
import { ReturnAskAbout } from "../return-asks.ts";
import { DefinitionSentences, VerificationReport } from "../verification.ts";
import { AttributeRow } from "./data.ts";
import { published, versionedHeader } from "./forms.ts";

/** Processes (docs/api-surface.md, Processes and Cases; docs/process-definition.md, Verification and Versioning). */
export const ProcessRow = z
  .object({
    id: z.string(),
    project_id: z.string(),
    object_id: z.string(),
    ...versionedHeader,
  })
  .meta({ id: "ProcessRow" });

export const ProcessVersionRow = z
  .object({
    id: z.string(),
    process_id: z.string(),
    version_number: z.int(),
    definition: ProcessDefinition,
    definition_schema_version: z.int(),
    verification_report: VerificationReport,
    /** Each part of the definition in a sentence, by id, naming what it cites as named when saved. */
    sentences: DefinitionSentences,
    /** What it changed from the version it replaced, a sentence each, as rendered when it was saved. */
    changes: z.array(z.string()),
    source: z.record(z.string(), z.unknown()).nullable(),
    /** The earlier version it was restored from, whose definition it copied (wave 7, AU-3); null otherwise. */
    restored_from_version_id: since(z.string().nullable(), "2026-10-21"),
    ...published,
  })
  .meta({ id: "ProcessVersionRow" });

/** A process as `list-processes` lists it, with what its settings row shows. */
export const ProcessListItem = ProcessRow.extend({
  /** The current version's number; null before the first save. */
  current_version_number: z.int().nullable(),
  /** The slug of the current version's intake form; null before the first save. */
  intake: z.string().nullable(),
  /** The open cases on any of its versions: every one for a caller who may save it, else those the caller reads. */
  open_cases: z.int(),
}).meta({ id: "ProcessListItem" });

/** A version as `list-process-versions` lists it. */
export const ProcessVersionListItem = ProcessVersionRow.extend({
  /** The open cases on this version, counted as `list-processes` counts them; they stay on it until migrated. */
  open_cases: z.int(),
}).meta({ id: "ProcessVersionListItem" });

export const listProcesses = contract({
  name: "list-processes",
  group: "processes",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/processes",
  input: z.strictObject({
    project_id: rowId,
    /** Only the processes a case can start under: those with a current version. */
    startable: queryBoolean,
    ...pageInput,
  }),
  output: page(ProcessListItem),
  permissions: ["project.read"],
  description:
    "The processes of a project, or only those a case can start under: those with a current version.",
});

/** A process as `list-organization-processes` lists it: what New case shows of it (wave 7, CMP-8). */
export const OrganizationProcessItem = ProcessRow.extend({
  /** Its current version's one line, which New case shows under its name; null without one. */
  description: since(z.string().nullable(), "2026-10-21"),
}).meta({ id: "OrganizationProcessItem" });

/**
 * The processes of every project the caller can read, in one read, as a list across projects
 * offers them in its Process filter (My work), where a read per project would queue the page's own
 * reads behind one for each project.
 */
export const listOrganizationProcesses = contract({
  name: "list-organization-processes",
  group: "processes",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/processes",
  input: z.strictObject({ ...pageInput }),
  output: page(OrganizationProcessItem),
  permissions: [],
  description:
    "The processes of every project of the organization the caller can read, archived projects and processes included, each with its project and its current version's one-line description.",
});

export const getProcess = contract({
  name: "get-process",
  group: "processes",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/processes/{process_id}",
  input: z.strictObject({ project_id: rowId, process_id: rowId }),
  output: z.object({
    process: ProcessRow,
    current_version: ProcessVersionRow.nullable(),
    /** The current version's intake Form as `start-case` checks `intake_values` against it. */
    intake_form: z
      .object({ form_id: z.string(), form_version_id: z.string(), schema: FormSchema })
      .nullable(),
    /** The Attributes of the Process's Object a Record takes from `start-case`'s inline `values`. */
    object_attributes: z.array(AttributeRow),
  }),
  permissions: ["project.read"],
  description:
    "One process with its current version, that version's verification report, and what starting a case asks for: the intake form and the record's attributes.",
});

export const listProcessVersions = contract({
  name: "list-process-versions",
  group: "processes",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/processes/{process_id}/versions",
  input: z.strictObject({ project_id: rowId, process_id: rowId, ...pageInput }),
  output: page(ProcessVersionListItem),
  permissions: ["project.read"],
  description: "Every version a process has had, newest first.",
});

export const getProcessVersion = contract({
  name: "get-process-version",
  group: "processes",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/process-versions/{process_version_id}",
  input: z.strictObject({ project_id: rowId, process_version_id: rowId }),
  output: ProcessVersionRow,
  permissions: ["project.read"],
  description: "One process version.",
});

export const checkProcess = contract({
  name: "check-process",
  group: "processes",
  kind: "read",
  tier: 1,
  method: "POST",
  path: "/projects/{project_id}/process-check",
  input: z.strictObject({
    project_id: rowId,
    object_id: rowId,
    process_id: rowId.optional(),
    definition: NewProcessDefinition,
    /** The version the definition is edited from, null for none, which `changes` is told against. */
    base_version_id: rowId.nullable().optional(),
  }),
  output: VerificationReport.extend({
    sentences: DefinitionSentences,
    /** What saving the definition over `base_version_id` changes, a sentence each; empty without it. */
    changes: z.array(z.string()),
    /**
     * The part each of `changes` is about, by its id, in the same order: a requirement, stage,
     * milestone, or rule table; null for the order of a list, the checks, and the process itself.
     */
    change_parts: since(z.array(z.string().nullable()), "2026-10-21"),
    /** "Checks are unavailable in this deployment." while no Check would run, else null. */
    checks_unavailable: z.string().nullable(),
    /**
     * Each requirement's outcomes as a decider is offered them, by its id: its own, else its kind's
     * default, each with what it sends back, by requirement id (wave 7, AUT-X2).
     */
    outcomes: since(
      z.record(
        z.string(),
        z.array(z.object({ name: z.string(), effect: z.string(), returns: z.array(z.string()) })),
      ),
      "2026-10-21",
    ),
    /**
     * Each role of the organization, by name, with the people a role pool on it asks in the project
     * now, by actor id (wave 7, AU-8): who "Who is asked" would reach today.
     */
    role_holders: since(z.record(z.string(), z.array(z.string())), "2026-10-21"),
    /**
     * The attributes, by slug, a case started from the intake form holds, or the single audit watch
     * fills without a person: what the intake's current fields save to and what has a default; null
     * while the intake form has no current version (wave 7, authoring B2). Try it asks for these as
     * a case you start, and for the rest as set during the case.
     */
    starts_with: since(z.array(z.string()).nullable(), "2026-10-21"),
  }),
  permissions: ["project.definitions.manage"],
  description:
    "Verifies a process definition and reports its findings, with each part of it in a sentence and what it changes from the version it is edited from; nothing is saved.",
});

export const createProcess = contract({
  name: "create-process",
  group: "processes",
  kind: "write",
  dryRun: true,
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/processes",
  input: z.strictObject({
    project_id: rowId,
    /**
     * The object its cases are about. Absent (wave 7, authoring A6), the process makes its own, named
     * after it, with a Name attribute that names its records and an intake form asking for it.
     * Optional since 2026-10-21, an addition under ADR 0015: before, a request without it was refused.
     */
    object_id: rowId.optional(),
    name: named(),
    slug,
  }),
  output: ProcessRow.extend({
    /** The intake form made with it when no object was given (wave 7, authoring A6); null otherwise. */
    intake_form_slug: since(z.string().nullable(), "2026-10-21"),
  }),
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation:
    "Create the process {name}. Without an object it also makes an object named after it, with a Name attribute, and an intake form asking for Name.",
  errors: ["project-archived"],
  description:
    "Creates a process for an object; its definition arrives with its first version. With no object, it makes one named after the process, with a Name attribute that names its records, and an intake form asking for Name, in the same transaction.",
});

export const saveProcessVersion = contract({
  name: "save-process-version",
  group: "processes",
  kind: "write",
  dryRun: true,
  tier: 2,
  sensitive: ["irreversible"],
  method: "POST",
  path: "/projects/{project_id}/processes/{process_id}/versions",
  input: z.strictObject({
    project_id: rowId,
    process_id: rowId,
    definition: NewProcessDefinition,
    source: boundedRecord(z.string(), z.unknown(), VALUES_MAX).nullable().optional(),
    /** The version the definition was edited from; null for a process with no version. A save after another version is refused. */
    base_version_id: rowId.nullable().optional(),
    /** The earlier version of this process the definition was restored from (wave 7, AU-3). */
    restored_from_version_id: since(rowId.optional(), "2026-10-21"),
    /** Why this version is published, kept with it (wave 7, AU-13); blank or absent is none. */
    reason: since(versionReason, "2026-10-21"),
  }),
  output: ProcessVersionRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation:
    "Publish a new version of the process. New cases use it, and cases already open stay on their version.",
  errors: [
    "blocking-findings",
    "process-archived",
    "process-changed",
    "project-archived",
    "separation-owner-only",
  ],
  description:
    "Verifies and saves a new process version and makes it current; refused while blocking findings remain, and, unless the caller is an organization owner, when it lets the person who submitted a case decide a review or approval.",
});

/** A process's path, by its project and id. */
const processPath = "/projects/{project_id}/processes/{process_id}";
const processInput = { project_id: rowId, process_id: rowId };

export const renameProcess = contract({
  name: "rename-process",
  group: "processes",
  kind: "write",
  dryRun: true,
  tier: 2,
  since: "2026-10-21",
  method: "PATCH",
  path: processPath,
  input: z.strictObject({ ...processInput, name: named() }),
  output: ProcessRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Rename the process to {name}.",
  errors: ["project-archived"],
  idempotent: true,
  description: "Renames a process. Its slug, its address, and its saved versions stay as they are.",
});

export const archiveProcess = contract({
  name: "archive-process",
  group: "processes",
  kind: "write",
  tier: 2,
  sensitive: ["removes"],
  since: "2026-10-21",
  method: "POST",
  path: `${processPath}/archive`,
  input: z.strictObject(processInput),
  output: ProcessRow,
  permissions: ["project.definitions.manage"],
  confirmation:
    "Archive the process. No new case starts under it, an audit watch's yearly starts included, whose managers are told; open cases run on.",
  errors: ["project-archived"],
  destructive: true,
  idempotent: true,
  description:
    "Archives a process: no case starts under it and no version is saved, while its open cases run on their versions and stay readable. An audit watch that starts its cases is left in place and those who manage it are told at once. restore-process brings it back, refused while its current version names an archived form or policy.",
});

export const restoreProcess = contract({
  name: "restore-process",
  group: "processes",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  path: `${processPath}/restore`,
  input: z.strictObject(processInput),
  output: ProcessRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Bring the process back. Cases can start under it again.",
  errors: ["form-archived", "policy-archived", "project-archived"],
  idempotent: true,
  description: "Brings an archived process back, so cases start under it again.",
});

export const duplicateProcess = contract({
  name: "duplicate-process",
  group: "processes",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  path: `${processPath}/duplicate`,
  input: z.strictObject({ ...processInput, name: named(), slug }),
  output: ProcessRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Make a copy of the process named {name}.",
  errors: ["blocking-findings", "project-archived"],
  description:
    "Makes a new process for the same object whose first version is a copy of the current version of the process, with copies of the process's own attributes. No case moves to it.",
});

export const compareProcessVersions = contract({
  name: "compare-process-versions",
  group: "processes",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: `${processPath}/compare`,
  input: z.strictObject({ ...processInput, from_version_id: rowId, to_version_id: rowId }),
  output: z.object({
    /** What going from the one version to the other changes, a sentence each, named as now. */
    changes: z.array(z.string()),
  }),
  permissions: ["project.read"],
  description:
    "What one version of a process changes from another, a sentence each, as the What changed of a version reads.",
});

/** What a try-out of a definition finds (wave 7, AU-1): the engine's sentences, nothing saved. */
const TryOut = z
  .object({
    requirements: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        status: z.enum(requirementStatuses),
        /** Whether it applies to the case tried. */
        applies: z.boolean(),
        /** Why it applies or does not: "Legal review applies because Amount 30,000 is at least 25,000." */
        why: z.string(),
        /** Where it stands and whom it waits on, while it applies; null otherwise. */
        explanation: z.string().nullable(),
        /** Its deadline, as its own sentence, while it is to be worked; null otherwise. */
        due: z.string().nullable(),
        /** The people it asks now, by actor id. */
        asked: z.array(z.string()),
      }),
    ),
    milestones: z.array(
      z.object({ id: z.string(), name: z.string(), reached: z.boolean(), explanation: z.string() }),
    ),
    /** Each check the draft holds, said as one that would run: never run, so no model is called. */
    checks: z.array(z.string()),
    /** "3 of 5 requirements apply. Nothing was saved or sent." */
    summary: z.string(),
  })
  .meta({ id: "TryOut" });

/** What replaying a draft over closed cases finds (wave 7, AU-1): the engine's sentences. */
const ReplayOut = z
  .object({
    /** The closed cases replayed: the newest, at most 50, the caller reads. */
    cases: z.int(),
    changes: z.array(
      z.object({
        requirement_id: z.string(),
        /** `added`: would also have applied; `removed`: would no longer have; `asked`: other people. */
        kind: z.enum(["added", "removed", "asked"]),
        /** The cases it differs on, by id and number. */
        cases: z.array(z.object({ id: z.string(), number: z.int() })),
        /** "4 of 50 cases would also have needed Legal review." */
        sentence: z.string(),
      }),
    ),
    summary: z.string(),
  })
  .meta({ id: "ReplayOut" });

export const replayProcess = contract({
  name: "replay-process",
  group: "processes",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "POST",
  path: "/projects/{project_id}/processes/{process_id}/replay",
  input: z.strictObject({
    project_id: rowId,
    process_id: rowId,
    definition: NewProcessDefinition,
  }),
  output: ReplayOut,
  permissions: ["project.definitions.manage"],
  description:
    "Replays a process definition over the process's newest 50 closed cases the caller can read, each as of when it closed, and says which cases each requirement would also have applied to, no longer applied to, or asked other people on. Decisions made are not judged again, nothing is saved, no check runs, and no one is told.",
});

export const tryProcess = contract({
  name: "try-process",
  group: "processes",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "POST",
  path: "/projects/{project_id}/process-try",
  input: z.strictObject({
    project_id: rowId,
    object_id: rowId,
    process_id: rowId.optional(),
    definition: NewProcessDefinition,
    /** An open or closed case of the process, whose facts, decisions, and changes the draft is tried on. */
    case_id: rowId.optional(),
    /** Sample facts by attribute slug, as a new case would hold them; used when no case is named. */
    values: boundedRecord(z.string(), z.unknown(), VALUES_MAX).optional(),
  }),
  output: TryOut,
  permissions: ["project.definitions.manage"],
  description:
    "Runs a process definition on a case of the process or on sample facts, as the engine would, and says for each requirement whether it applies and why, whom it asks now, and when it is due, with each milestone and the checks that would run. Nothing is saved, no check runs, and no one is told.",
});

/** A template `enable-template` can install, with what it installs, each part by name. */
const TemplateSummary = z
  .object({
    /** What `enable-template` takes as `template`. */
    slug: z.string(),
    name: z.string(),
    description: z.string(),
    /**
     * What to settle before the first case (wave 4): who reviews, where the person who starts a
     * case may not review it; null when the template asks nothing first.
     */
    who_reviews: z.string().nullable(),
    /**
     * Whether setup asks who decides when separation of duties leaves no one else (wave 5): a
     * review or approval of the template is kept apart from someone, and it names no fallback.
     */
    asks_fallback: z.boolean(),
    installs: z.object({
      process: z.string(),
      object: z.string(),
      forms: z.array(z.string()),
      policies: z.array(z.string()),
      roles: z.array(z.string()),
      document_types: z.array(z.string()),
    }),
    /** The process the template installed in the project `list-templates` named; null otherwise. */
    enabled_process_id: z.string().nullable(),
    /** Each requirement of its process in the engine's sentence, in order, to read before enabling (wave 7, AU-12). */
    requirement_sentences: since(z.array(z.string()), "2026-10-21"),
    /**
     * The reviews and approvals a fallback named at enable would cover, each with the role it asks
     * (wave 7, authoring A2): a role that already decides one leaves its warning in place.
     */
    fallback_requirements: since(
      z.array(z.object({ name: z.string(), role: z.string().nullable() })),
      "2026-10-21",
    ),
  })
  .meta({ id: "TemplateSummary" });

export const listTemplates = contract({
  name: "list-templates",
  group: "processes",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/templates",
  input: z.strictObject({ project_id: rowId.optional() }),
  output: z.object({ items: z.array(TemplateSummary) }),
  permissions: ["org.definitions.manage"],
  description:
    "The templates a project can install with enable-template, each with the process, forms, policies, roles, and document types it installs, and with project_id the process it installed there.",
});

export const enableTemplate = contract({
  name: "enable-template",
  group: "processes",
  kind: "write",
  tier: 2,
  sensitive: ["irreversible"],
  method: "POST",
  path: "/projects/{project_id}/enable-template",
  input: z.strictObject({
    project_id: rowId,
    template: z.string(),
    /**
     * The Role asked when separation of duties leaves no one else to decide a review or approval
     * (wave 5; docs/process-definition.md, Fallback); none leaves such a case waiting, as
     * verification warns.
     */
    fallback_role: z.string().min(1, "Choose a role.").optional(),
  }),
  output: z.object({
    template: z.string(),
    object_id: z.string(),
    process: ProcessRow,
    process_version: ProcessVersionRow,
    form_id: z.string(),
  }),
  status: 201,
  permissions: ["project.definitions.manage", "org.definitions.manage"],
  confirmation:
    "Install the {template} template: its process, forms, policies, roles, and document types.",
  errors: ["blocking-findings", "project-archived", "unknown-object"],
  description:
    "Installs a template's process, forms, policies, roles, object, and document types in a project.",
});

const hours = z.number().nullable();

/** One Requirement's figures (docs/assisted-submission.md, Process health); null with nothing to measure. */
const RequirementHealth = z.object({
  requirement_id: z.string(),
  requirement_name: z.string(),
  /** Spans from opened to satisfied. */
  satisfied: z.int(),
  hours_to_satisfy: z.object({ median: hours, p90: hours }),
  /** Spans from opened to the next Decision a person records on it, whatever its effect (wave 6). */
  hours_to_decide: since(z.object({ median: hours, p90: hours }), "2026-10-11"),
  open: z.int(),
  open_hours: z.object({ median: hours, p90: hours, longest: hours }),
  overdue: z.int(),
  /** Whether some Requirement's return names it; the four below are null when none does. */
  returnable: z.boolean(),
  /** Cases on which it was submitted at least once. */
  submitted: z.int().nullable(),
  returned_at_least_once: z.int().nullable(),
  returned_share: z.number().nullable(),
  /** The five asks those returns named most often, by count, then label, by code unit. */
  top_asks: z
    .array(z.object({ about: ReturnAskAbout, label: z.string(), count: z.int() }))
    .nullable(),
});

/**
 * The Process's baseline measures over a window (wave 6; docs/assisted-submission.md, Process
 * health, Measures): its judgements, a person's Decisions on review and approval Requirements, how
 * long each took from opened, how many Cases were returned, how many were made after the decider
 * opened the Evidence named, how many cite a frozen page, and what became of the Drafts made on its
 * Cases. Shares are null with nothing to measure.
 */
const Measures = z.object({
  judgements: z.int(),
  hours_to_decide: z.object({ median: hours, p90: hours }),
  /** Cases with a judgement in the window, and those of them a person's Return reopened. */
  cases_judged: z.int(),
  cases_returned: z.int(),
  returned_share: z.number().nullable(),
  /**
   * Judgements whose Decision names a document's Version as Evidence, and of those, the ones whose
   * decider opened one of them before deciding.
   */
  naming_evidence: z.int(),
  opened_evidence: z.int(),
  opened_evidence_share: z.number().nullable(),
  /** Judgements naming a frozen page among their Evidence. */
  citing_page: z.int(),
  /**
   * Drafts resolved in the window: sent as drafted, sent after the person edited them, discarded,
   * and the hours from drafted to resolved.
   */
  drafts: z.object({
    sent_as_is: z.int(),
    edited: z.int(),
    discarded: z.int(),
    hours_to_resolve: z.object({ median: hours, p90: hours }),
  }),
});

const Window = Measures.extend({ from: z.string(), to: z.string() });

const Health = z.object({
  /** Cases counted. */
  cases: z.int(),
  requirements: z.array(RequirementHealth),
  stages: z.array(
    z.object({ stage_id: z.string(), stage_name: z.string(), cases_waiting: z.int() }),
  ),
  /** Over everything by `as_of`. */
  measures: since(Measures, "2026-10-11"),
});

export const getProcessHealth = contract({
  name: "get-process-health",
  group: "processes",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/processes/{process_id}/health",
  input: z.strictObject({
    project_id: rowId,
    process_id: rowId,
    as_of: optionalInstant,
    /** Where "What changed" starts: four weeks before `as_of` unless named, and before it. */
    since: since(optionalInstant, "2026-10-11"),
  }),
  output: z.object({
    process_id: z.string(),
    process_name: z.string(),
    as_of: z.string(),
    totals: Health,
    /** In version order, each version with a case under it. */
    by_version: z.array(Health.extend({ process_version_id: z.string(), version_number: z.int() })),
    /** The measures from `since` to `as_of`, beside those of as long a window just before. */
    changed: since(z.object({ since: z.string(), before: Window, after: Window }), "2026-10-11"),
    /**
     * What the measures cover, the case query's coverage sentence (`coverageNote`), then whose
     * Decisions they judge: "Counted over 33 cases you can read now, as of …".
     */
    coverage: z.string(),
  }),
  permissions: ["project.read"],
  description:
    "How long each requirement of a process takes to satisfy and to decide, how many are open or overdue, how often each is returned and for what, where cases wait, and the process's measures (hours to decide, cases returned, decisions made after opening their evidence, decisions citing a page, and what became of drafts) now and over the weeks since a time against as many before, from the cases the caller can see, as of a time.",
});

/** What the authoring index shows of one process, form, or policy (wave 7, AU-5). */
const DefinitionSummary = z
  .object({
    kind: z.enum(["process", "form", "policy"]),
    id: z.string(),
    /** When its current version was published, and by whom; null before its first. */
    changed_at: z.string().nullable(),
    changed_by_actor_id: z.string().nullable(),
    /**
     * The open processes of the project whose current version uses it: a form taken in or asked
     * for, a policy cited; empty for a process.
     */
    used_by: z.array(z.object({ process_id: z.string(), name: z.string() })),
    /** A policy's requirements that cite it in those processes; 0 for the rest. */
    citing_requirements: z.int(),
    /** The decisions of the project made under any version of a policy; 0 for the rest. */
    decisions: z.int(),
    /** Whether the caller keeps an unpublished draft of its next version (AU-11), never its words. */
    your_draft: z.boolean(),
  })
  .meta({ id: "DefinitionSummary" });

export const listDefinitionSummaries = contract({
  name: "list-definition-summaries",
  group: "processes",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/projects/{project_id}/definition-summaries",
  input: z.strictObject({ project_id: rowId }),
  output: z.object({ items: z.array(DefinitionSummary) }),
  permissions: ["project.definitions.manage"],
  description:
    "For each process, form, and policy a project lists, when its current version was published and by whom, the open processes that use it, and for a policy the requirements citing it and the decisions made under it.",
});

export const processContracts = [
  listProcesses,
  listOrganizationProcesses,
  getProcess,
  listProcessVersions,
  getProcessVersion,
  checkProcess,
  createProcess,
  saveProcessVersion,
  listTemplates,
  enableTemplate,
  getProcessHealth,
  renameProcess,
  archiveProcess,
  restoreProcess,
  duplicateProcess,
  compareProcessVersions,
  tryProcess,
  replayProcess,
  listDefinitionSummaries,
];
