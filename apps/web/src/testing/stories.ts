import type {
  AssignmentListItem,
  CaseDetail,
  CaseListItem,
  Check,
  CheckRunView,
  Evaluation,
  EvidenceItem,
  FormSchema,
  HeldCheck,
  HistoryEntryPublic,
  ProcessDefinition,
  RequirementEvaluation,
  ReturnedAsks,
  ViewRow,
} from "@ofrecord/schemas";
import { slugOf } from "@ofrecord/schemas/slug";
import { SidebarProvider } from "@ofrecord/ui/components/sidebar";
import type { Decorator } from "@storybook/react-vite";
import { onlineManager } from "@tanstack/react-query";
import { type ComponentType, createElement, Fragment } from "react";
import { expect, screen, spyOn, userEvent, waitFor, within } from "storybook/test";
import { ENGINE_IDLE_MS, endPdfEngine } from "@/components/case/pdf-viewer";
import { clearKeptAfterClose } from "@/components/pages/use-page-writing";
import { EditProcess } from "@/components/process/editor";
import { CommandPalette } from "@/components/shell/command-palette";
import { AppToaster } from "@/components/toaster";
import type { DraftDetail } from "@/lib/act-drafts";
import type { Output } from "@/lib/api";
import type { RemindersSetting } from "@/lib/calendar";
import { utcDay } from "@/lib/format";
import { processOptions } from "@/lib/intake";
import { keys } from "@/lib/keys";
import { clearOutbox } from "@/lib/outbox";
import { apple } from "@/lib/platform";
import type { Session } from "@/lib/session";
import {
  type Attribute,
  actorDirectory,
  attributeList,
  type Comment,
  type DataObject,
  documentTypeList,
  type FormRow,
  type FormVersion,
  formDetail,
  formList,
  formVersionList,
  objectList,
  organizationSettingsOptions,
  type PolicyRow,
  type PolicyVersion,
  type ProcessListItem,
  type ProcessVersion,
  type Project,
  policyList,
  policyOptions,
  processList,
  projectList,
  type RecordRow,
  recordChoices,
  roleList,
  versionList,
} from "@/lib/tables";
import { closeEveryToast } from "@/lib/toasts";
import { unsentList } from "@/lib/unsent";
import { draftSubject, type Kind, keptDraftList, otherDrafts } from "@/lib/version-drafts";
import { viewList } from "@/lib/views";
import { CASE_ID, caseDetail, failure, json, noDifference, PROJECT_ID } from "./fixtures";
import quoteUrl from "./quote.pdf?url";

/**
 * Data for the stories. Every sentence the server would write is a sentinel, a distinctive string a
 * story finds exactly, which proves the component prints it and composes nothing of its own.
 */
export const people = {
  ada: { id: "0190a000-0000-7000-8000-0000000000ee", name: "Ada Approver" },
  rowan: { id: "0190a000-0000-7000-8000-0000000000e1", name: "Rowan Reviewer" },
  riley: { id: "0190a000-0000-7000-8000-0000000000e2", name: "Riley Requester" },
  sam: { id: "0190a000-0000-7000-8000-0000000000e3", name: "Sam Lee" },
};

/** One page of a list read, the last. */
export const page = <T>(items: T[]) => ({ items, next_cursor: null });

/** What a case list's answer carries beside its rows and group counts, none of it in force. */
export const caseListExtras = {
  coverage: null,
  sub_group_totals: null,
  group_keys: null,
  sub_group_keys: null,
  placements: null,
  column_values: null,
};

/** Opens the process editor's intake card, the stack's first, where the intake form's checks are (AU-7). */
export const openIntake = async (canvas: { findByRole: typeof screen.findByRole }) =>
  userEvent.click(await canvas.findByRole("button", { name: /^Intake: / }));

/** The Actor directory's read, seeded so names resolve: every one of `people`. */
export const directoryQuery = [
  actorDirectory.queryKey,
  {
    items: Object.values(people).map((p) => ({
      id: p.id,
      kind: "member" as const,
      display_name: p.name,
      disabled_at: null,
    })),
    next_cursor: null,
  } satisfies Output<"list-actors">,
] as const;

export { CASE_ID, PROJECT_ID } from "./fixtures";

/**
 * Who reads the page, Ada Approver unless a story says otherwise, reading the Project alone, and
 * exporting its lists as every role that reads does by default, unless `permissions` says what
 * else they hold.
 */
export function session(
  reader: { id: string; name: string } = people.ada,
  permissions: Session["permissions"] = {
    organization: [],
    projects: { [PROJECT_ID]: ["project.read", "project.export"] },
  },
): Session {
  return {
    actor: { id: reader.id, kind: "member", display_name: reader.name },
    organization: {
      id: "0190a000-0000-7000-8000-0000000000ff",
      name: "Example",
      short_name: null,
      slug: "example",
      time_zone: null,
    },
    member: {
      id: "0190a000-0000-7000-8000-0000000000dd",
      email: "approver@example.com",
      time_zone: "Europe/London",
      home_view: null,
      single_key_shortcuts: true,
      time_format: "24h",
      time_zone_chosen: false,
      theme: "system",
    },
    home: { kind: "inbox", project_slug: null, view_id: null, from: "default" },
    channel: "web",
    permissions,
  };
}

/** An organization administrator, holding the built-in Admin's permissions across the organization. */
export const administrator = (reader = people.ada) =>
  session(reader, {
    organization: [
      "org.manage",
      "org.members.manage",
      "org.definitions.manage",
      "project.manage",
      "project.definitions.manage",
      "project.read",
      "project.write",
      "project.export",
    ],
    projects: {},
  });

/** One who manages the story's project's assignments, and reads it, with nothing more. */
export const manager = (reader = people.ada) =>
  session(reader, {
    organization: [],
    projects: { [PROJECT_ID]: ["project.read", "project.assignments.manage"] },
  });

/** A project administrator: one who administers the story's project alone. */
export const projectAdministrator = (reader = people.ada) =>
  session(reader, {
    organization: [],
    projects: { [PROJECT_ID]: ["project.read", "project.write", "project.manage"] },
  });

type TemplateSummary = Output<"list-templates">["items"][number];
/** The purchase request as `list-templates` names it, with a sentinel description. */
export const template = (fields: Partial<TemplateSummary> = {}): TemplateSummary => ({
  slug: "purchase-request",
  name: "Purchase request",
  description: "Sentinel a purchase reviewed by finance and legal, then approved.",
  who_reviews: null,
  asks_fallback: false,
  installs: {
    process: "Purchase request",
    object: "Purchase request",
    forms: ["Purchase request"],
    policies: ["Procurement policy", "Delegation of authority"],
    roles: ["Requester", "Finance", "Legal", "Approver"],
    document_types: ["Quote", "Justification", "Budget"],
  },
  enabled_process_id: null,
  requirement_sentences: [
    "Sentinel budget review: a review by anyone with the Finance role.",
    "Sentinel approval: an approval by anyone with the Approver role.",
  ],
  fallback_requirements: [],
  ...fields,
});

/** The reads every case story seeds: the Actor directory, so names resolve, and the reader. */
export const caseQueries = (reader?: { id: string; name: string }) =>
  [directoryQuery, [keys.session(), session(reader)]] as const;

/** A requirement as the evaluation reports it; every sentence is a sentinel naming it. */
export function requirement(
  fields: Partial<RequirementEvaluation> & Pick<RequirementEvaluation, "id" | "name">,
): RequirementEvaluation {
  const { name } = fields;
  return {
    kind: "review",
    enforcement: "standard",
    origin: "definition",
    status: "open",
    stageId: null,
    whyRequired: `Sentinel why ${name} applies.`,
    whyYouMayAct: null,
    blockedBy: [],
    satisfiedBy: [],
    needsReconfirmation: [],
    remaining: { needed: 1, decided: 0, pending: 1, sentence: "" },
    dueSentence: null,
    overdue: false,
    waitingOn: [],
    eligible: [],
    barred: [],
    evidence: { needs: [], missing: [], stale: [], superseded: [], accepts: [] },
    outcomes: [{ name: "Approve", effect: "satisfies", rationaleRequired: false }],
    reasonHelp: `Sentinel ${name} reason help.`,
    explanation: `Sentinel ${name} explanation.`,
    checklist: [],
    ...fields,
  };
}

/** An Evidence item: a current document added toward no requirement unless told otherwise. */
export function evidence(n: number, fields: Partial<EvidenceItem> = {}): EvidenceItem {
  const id = (prefix: string) => `0190a000-0000-7000-8000-${prefix}${String(n).padStart(3, "0")}`;
  return {
    id: id("000000000"),
    case_id: CASE_ID,
    case_requirement_id: null,
    requirement_id: null,
    kind: "document",
    document_version_id: id("000000001"),
    form_response_id: null,
    role: null,
    supersedes_evidence_id: null,
    channel: "web",
    history_id: "0190a000-0000-7000-8000-000000000f01",
    created_at: "2026-09-26T09:30:00.000Z",
    created_by_actor_id: people.riley.id,
    document_id: id("000000002"),
    document_name: "Laptop quote",
    document_type_slug: "quote",
    document_type_name: "Quote",
    version_number: 1,
    current_version_id: id("000000001"),
    version_status: "ready",
    content_type: "application/pdf",
    size_bytes: 245_760,
    original_name: "laptop-quote.pdf",
    has_text: true,
    form_id: null,
    form_name: null,
    file_text: `Sentinel file ${n}.`,
    version_text: null,
    stale: null,
    stale_sentence: null,
    superseded_by_evidence_id: null,
    superseded_sentence: null,
    checks: [],
    type_source: null,
    type_sentence: null,
    ...fields,
  };
}

/** The purchase request's Check on the vendor's name, which reads the Vendor field and advises. */
export const vendorNamed: Check = {
  id: "vendor-named",
  name: "Vendor named",
  question: "Is the vendor a placeholder rather than a company's name?",
  answer: { type: "yes_no", expect: "no" },
  reads: [{ field: "vendor" }],
  setting: "advise",
  advice: "Sentinel name the vendor as on the quote.",
};

/** Run `n` of `check` on a draft, a concern by default, its sentences sentinels naming the Check. */
export function checkRun(
  n: number,
  check: Check,
  fields: Partial<CheckRunView> = {},
): CheckRunView {
  return {
    id: `0190a000-0000-7000-8000-0000000c${String(n).padStart(4, "0")}`,
    project_id: PROJECT_ID,
    process_id: PROCESS_ID,
    process_version_id: "0190a000-0000-7000-8000-0000000000cc",
    check_id: check.id,
    check_snapshot: check,
    attached_to: "form",
    moment: "filling",
    case_id: null,
    case_requirement_id: null,
    decision_id: null,
    ask_id: null,
    inputs: [],
    input_hash: "0".repeat(64),
    questions: [],
    answers: null,
    result: "concern",
    unavailable_reason: null,
    confidence: 0.9,
    compared: null,
    steering_suspected: false,
    setting_authored: check.setting,
    setting_in_force: check.setting,
    threshold: 0.8,
    sampled: false,
    adapter: "fixture",
    model: { adapter: "fixture", name: "fixture", version: "1" },
    input_units: null,
    output_units: null,
    latency_ms: null,
    channel: "web",
    asked_by_actor_id: people.ada.id,
    created_at: "2026-09-27T10:00:00.000Z",
    check_name: check.name,
    check_version: 1,
    requirement_id: null,
    requirement_name: null,
    requester_sentence: `Sentinel concern from ${check.name}.`,
    reviewer_sentences: [`Sentinel ${check.name} found a concern.`],
    override: null,
    ...fields,
  };
}

/** A Check that holds a submit, as `check-held` lists it, its sentences sentinels. */
export const heldCheck = (n: number, check: Check): HeldCheck => ({
  check_run_id: checkRun(n, check).id,
  check_id: check.id,
  check_name: check.name,
  requirement_id: null,
  requirement_name: null,
  result: "concern",
  ask_id: null,
  sentence: `Sentinel ${check.name} holds this.`,
  prompt: "Sentinel fix this or give a reason.",
});

/**
 * What `suggest-return-asks` answers on the budget review: the quote, the vendor, and a Check, those
 * named in `suggested` suggested, each with a sentinel sentence, under `line`.
 */
export const suggestAnswer = (
  suggested: string[] = ["quote"],
  line = "Sentinel the requester will be asked for these.",
): Output<"suggest-return-asks"> => ({
  candidates: [
    { about: { check: "vendor-on-quote" }, label: "Vendor on quote", key: "check" },
    { about: { document: "quote" }, label: "Quote", key: "quote" },
    { about: { field: "vendor" }, label: "Vendor", key: "vendor" },
  ].map(({ key, ...c }, n) => ({
    ...c,
    text: `Sentinel ask about the ${key}.`,
    suggested: suggested.includes(key),
    check_run_id: suggested.includes(key) ? checkRun(20 + n, vendorNamed).id : null,
  })),
  line,
});

/**
 * The asks of a Return of Quote from the budget review, one per standing, each
 * a sentinel, an ask in doubt submitted past with a reason, with `tally` once submitted again.
 */
export const returnedAsks = (
  standings: ReturnedAsks["asks"][number]["standing"][],
  tally: string | null = null,
): ReturnedAsks => ({
  decision_id: "0190a000-0000-7000-8000-000000000d01",
  by_requirement_id: "budget",
  by_requirement_name: "Budget review",
  lead: `Sentinel Ada Approver sent this back and asked for ${standings.length} things.`,
  reason: "Sentinel the quote is not signed.",
  asks: standings.map((standing, i) => ({
    id: String(i + 1),
    about: { other: true },
    text: `Sentinel ask ${i + 1}.`,
    origin: "named",
    attribute: null,
    standing,
    sentence: `Sentinel ${standing} ask ${i + 1}.`,
    override:
      standing === "doubt"
        ? {
            person: people.riley.name,
            reason_kind: "fix_later",
            reason: null,
            sentence: "Sentinel Riley Requester submitted anyway.",
          }
        : null,
  })),
  tally,
});

type Decision = CaseDetail["decisions"][number];
/** A decision as recorded on the budget review, citing the procurement policy. */
export function decision(fields: Partial<Decision> = {}): Decision {
  return {
    id: "0190a000-0000-7000-8000-000000000d01",
    case_id: CASE_ID,
    case_requirement_id: "0190a000-0000-7000-8000-000000000c01",
    requirement_id: "budget",
    history_id: "0190a000-0000-7000-8000-000000000f02",
    requirement_name_snapshot: "Budget review",
    outcome: "Approve",
    effect: "satisfies",
    actor_id: people.rowan.id,
    actor_display_name_snapshot: people.rowan.name,
    authority: "eligibility",
    on_behalf_of_actor_id: null,
    channel: "web",
    sentence: "Sentinel Rowan Reviewer chose Approve on 26 September 2026.",
    rationale: null,
    evidence_ids: [],
    policy_version_ids: ["0190a000-0000-7000-8000-000000000b01"],
    policy_versions: [
      {
        policy_version_id: "0190a000-0000-7000-8000-000000000b01",
        policy_id: "0190a000-0000-7000-8000-000000000b00",
        policy_name: "Procurement policy",
        citation: "Section 4.2",
        version_number: 3,
        effective_from: "2024-01-01",
        text: "Sentinel procurement policy, section 4.2, version 3.",
      },
    ],
    due_at_snapshot: null,
    superseded_by_history_id: null,
    reconfirms_decision_id: null,
    occurred_at: "2026-09-26T14:05:00.000Z",
    identification_method: "signed_in",
    identity_provider: "https://sign-in.example.test/realms/acme",
    sign_in_methods: null,
    sign_in_context_class: null,
    signed_in_at: null,
    sign_in_factors: null,
    reauthenticated_at: null,
    signature_meaning: null,
    ...fields,
  };
}

const quote = evidence(1, { requirement_id: "documents" });
const justification = evidence(2, {
  requirement_id: "documents",
  document_name: "Why we need laptops",
  document_type_slug: "justification",
  document_type_name: "Justification",
  content_type: "text/plain",
  size_bytes: 812,
  original_name: "justification.txt",
});

/**
 * Case 12, a purchase request waiting on its budget review, which is overdue and waits on the
 * reader, Ada Approver, and on Sam Lee. The documents are in, the legal review does not apply,
 * and the approval waits on the reviews.
 */
export function storyCase(
  overrides: Omit<Partial<CaseDetail>, "evaluation"> & { evaluation?: Partial<Evaluation> } = {},
): CaseDetail {
  const base = caseDetail({ version: 7, title: "Laptops for the design team" });
  const { evaluation, ...rest } = overrides;
  return {
    ...base,
    case: { ...base.case, number: 12 },
    facts: [
      { slug: "amount", label: "Amount", text: "30,000.00 USD" },
      { slug: "vendor", label: "Vendor", text: "Northwind" },
      { slug: "category", label: "Category", text: "Equipment" },
    ],
    evidence: [quote, justification],
    decision_evidence_ids: [quote.id, justification.id],
    decisions: [
      decision({
        id: "0190a000-0000-7000-8000-000000000d00",
        requirement_id: "documents",
        requirement_name_snapshot: "Quote",
        outcome: "Submit",
        actor_id: people.riley.id,
        sentence: "Sentinel Riley Requester chose Submit on 26 September 2026.",
        policy_version_ids: [],
        policy_versions: [],
      }),
    ],
    ...rest,
    evaluation: {
      requirements: [
        requirement({
          id: "documents",
          name: "Quote",
          kind: "submission",
          status: "satisfied",
          outcomes: [{ name: "Submit", effect: "satisfies", rationaleRequired: false }],
        }),
        requirement({
          id: "budget",
          name: "Budget review",
          whyYouMayAct: "Sentinel why you may act on Budget review.",
          dueSentence: "Sentinel Budget review was due yesterday.",
          overdue: true,
          waitingOn: [people.ada.id, people.sam.id],
          eligible: [people.ada.id, people.sam.id],
          outcomes: [
            { name: "Approve", effect: "satisfies", rationaleRequired: false },
            { name: "Return", effect: "returns", rationaleRequired: true },
            { name: "Reject", effect: "rejects", rationaleRequired: true },
          ],
        }),
        requirement({ id: "legal", name: "Legal review", status: "not_applicable" }),
        requirement({ id: "approval", name: "Approval", kind: "approval", status: "blocked" }),
      ],
      stages: [
        {
          id: "review",
          name: "Review",
          status: "active",
          open: ["budget"],
          explanation: "Sentinel Review stage explanation.",
        },
        {
          id: "decision",
          name: "Decision",
          status: "not_entered",
          open: [],
          explanation: "Sentinel Decision stage explanation.",
        },
      ],
      milestones: [
        {
          id: "reviewed",
          name: "Reviewed",
          reached: false,
          blockedBy: ["budget"],
          explanation: "Sentinel Reviewed milestone explanation.",
        },
        {
          id: "approved",
          name: "Approved",
          reached: false,
          blockedBy: ["approval"],
          final: "approved",
          explanation: "Sentinel Approved milestone explanation.",
        },
      ],
      blockers: ["Sentinel blocker one.", "Sentinel blocker two."],
      whereItStands: ["Sentinel blocker one.", "Sentinel blocker two."],
      headline: "Sentinel waiting on you for Budget review.",
      waitingOnYou: ["budget"],
      actions: [
        { command: "add-evidence" },
        {
          command: "decide",
          requirementId: "budget",
          outcomes: ["Approve", "Return", "Reject"],
          authority: "eligibility",
        },
      ],
      ...evaluation,
    },
  };
}

/** The story case's requirement by id, with `fields` over it. */
export function requirementOf(
  detail: CaseDetail,
  id: string,
  fields: Partial<RequirementEvaluation> = {},
) {
  const found = detail.evaluation.requirements.find((r) => r.id === id);
  if (!found) throw new Error(`The story case has no requirement ${id}.`);
  return { ...found, ...fields };
}

/** A comment on the story case by Rowan Reviewer, the `n`th, posted a minute after the last. */
export function comment(n: number, fields: Partial<Comment> = {}): Comment {
  return {
    id: `0190a000-0000-7000-8000-0000000c00${String(n).padStart(2, "0")}`,
    project_id: PROJECT_ID,
    case_id: CASE_ID,
    record_id: null,
    parent_comment_id: null,
    body: `Sentinel comment ${n}.`,
    author_actor_id: people.rowan.id,
    channel: "web",
    deleted_at: null,
    deleted_by_actor_id: null,
    edited_at: null,
    created_at: `2026-09-26T15:${String(n).padStart(2, "0")}:00.000Z`,
    ...fields,
  };
}

/** A reader who may comment on the story's project, Ada Approver unless named. */
export const commenter = (reader = people.ada) =>
  session(reader, {
    organization: [],
    projects: { [PROJECT_ID]: ["project.read", "project.write", "project.export"] },
  });

/** A reader who may generate an audit package, Ada Approver unless named. */
export const generator = (reader = people.ada) =>
  session(reader, {
    organization: [],
    projects: {
      [PROJECT_ID]: ["project.read", "project.audit_package.generate", "project.export"],
    },
  });

/** A reader whose role an administrator kept from exporting (owner, 27 October). */
export const nonExporter = (reader = people.ada) =>
  session(reader, { organization: [], projects: { [PROJECT_ID]: ["project.read"] } });

const HASH = "9f2c4e1a7b3d5f60812a4c6e8b0d2f4a6c8e0b2d4f6a8c0e2b4d6f8a0c2e4b6d";

/** Audit package `n` of the story's case, ready unless `fields` say otherwise. */
export const pack = (
  n: number,
  fields: Partial<Output<"list-audit-packages">["items"][number]> = {},
): Output<"list-audit-packages">["items"][number] => ({
  id: `0190a000-0000-7000-8000-0000000a000${n}`,
  project_id: PROJECT_ID,
  case_id: CASE_ID,
  as_of: `2026-09-2${n}T14:05:0${n}.000Z`,
  formats: ["json", "pdf", "csv"],
  include_file_content: true,
  status: "ready",
  failure_reason: null,
  file_id: `0190a000-0000-7000-8000-0000000af00${n}`,
  package_hash: HASH,
  manifest_hash: HASH,
  signing_key_id: HASH,
  timestamped_at: null,
  timestamp_authority: null,
  generator_version: "1",
  generated_at: `2026-09-2${n}T14:05:30.000Z`,
  generated_by_actor_id: people.ada.id,
  created_at: `2026-09-2${n}T14:05:00.000Z`,
  updated_at: `2026-09-2${n}T14:05:30.000Z`,
  ...fields,
});

/** One history entry, a decision on the budget review unless told otherwise. */
export function historyEntry(fields: Partial<HistoryEntryPublic> = {}): HistoryEntryPublic {
  return {
    id: "0190a000-0000-7000-8000-000000000f02",
    case_id: CASE_ID,
    sequence: 2,
    command: "decide",
    process_version_id: "0190a000-0000-7000-8000-0000000000cc",
    requirement_id: "budget",
    requirement_name: "Budget review",
    decision_id: null,
    attribute_value_id: null,
    actor_id: people.rowan.id,
    authority: "eligibility",
    on_behalf_of_actor_id: null,
    channel: "web",
    client_name: null,
    reason: null,
    enforcement: null,
    requirement_statuses_before: {},
    requirement_statuses_after: {},
    milestones_before: [],
    milestones_after: [],
    open_requirements_after: [],
    milestone_names_after: [],
    evidence_ids: [],
    policy_version_ids: [],
    xid: "81234",
    occurred_at: "2026-09-26T14:05:00.000Z",
    identification: null,
    detail: { changes: [] },
    sentence: "Sentinel Rowan Reviewer chose Approve on Budget review.",
    ...fields,
  };
}

/** A command's preview as the server answers `dry_run`, with its confirmation text. */
export function preview(confirmation: string, sentences: string[] = [], noOneAble: string[] = []) {
  const { evaluation } = storyCase();
  return {
    dry_run: true as const,
    before: evaluation,
    after: evaluation,
    difference: { ...noDifference, sentences, noOneAble },
    confirmation,
  };
}

type Handler = (request: Request, body: Record<string, unknown>) => Response | Promise<Response>;
/** A pattern over the method, path, and query, and the handler that answers it. */
export type Route = [pattern: RegExp, answer: Handler];

/**
 * Answers the app's API calls for one story: the first handler whose pattern matches the method,
 * path, and query answers, and anything else is not found. Storybook restores `fetch` before the
 * next story.
 */
/** Each unsent text a story's fields kept, by body, since its API was set up (wave 4). */
export const unsentSaved: Record<string, unknown>[] = [];

/** What the server keeps for the story's reader, read back by `list-unsent-texts`. */
let unsentKept: Record<string, unknown>[] = [];

/** Reads a story's `beforeEach` seeded for its render, over its `queries`. */
let seeds: [readonly unknown[], unknown][] = [];
/** The reads to seed as the story renders, once. */
export const takeSeeds = () => {
  const taken = seeds;
  seeds = [];
  return taken;
};

/**
 * Keeps an editor's draft of a definition's next version for the story's reader (AU-11), edited
 * from `base`, as the server keeps unsent words, once the story's API is set up.
 */
export const keepDraft = (
  subject: { process_id: string } | { form_id: string } | { policy_id: string },
  value: unknown,
  base: string | null,
  /** Why the version is to be published, as typed with the draft (AU-13). */
  note?: string,
) => {
  unsentKept = [
    {
      case_id: null,
      record_id: null,
      process_id: null,
      form_id: null,
      policy_id: null,
      ...subject,
      place: "version",
      body: JSON.stringify({ base_version_id: base, value, ...(note ? { note } : {}) }),
      updated_at: "2026-10-11T12:00:00.000Z",
    },
  ];
  // Read before the editor shows, as its route's loader reads it.
  seeds.push([unsentList(subject).queryKey, { items: unsentKept, readAt: 0 }]);
};

/**
 * Unsent words, answered for every story apart from its own routes, so a field keeping them is
 * never taken for the command a story counts.
 */
const unsentRoute: Route = [
  /\/api\/v1\/unsent-texts/,
  (request, body) => {
    // A story that shows kept words seeds the read instead, or keeps a draft with `keepUnsent`.
    if (request.method === "GET") {
      const asked = new URL(request.url).searchParams;
      return json(200, {
        items: unsentKept.filter((u) =>
          ["case_id", "record_id", "process_id", "form_id", "policy_id"].some(
            (k) => asked.get(k) && u[k] === asked.get(k),
          ),
        ),
      });
    }
    unsentSaved.push(body);
    return json(200, {
      case_id: body.case_id ?? null,
      record_id: body.record_id ?? null,
      place: body.place,
      body: body.body,
      updated_at: body.body ? "2026-10-11T12:00:00.000Z" : null,
    });
  },
];

/**
 * Whether the Project holds a case a gated built-in View lists (started by the reader, no one can
 * act, a delivery failure), the one-row read that shows the View: none, answered apart from a
 * story's own case lists, which a story counts.
 */
const deliveryFailingRoute: Route = [
  /GET .*\/cases\?.*(delivery_failed=true|no_one_able=true|started_by=me|following=true).*limit=1$/,
  () =>
    json(200, { items: [], next_cursor: null, total: 0, group_totals: null, ...caseListExtras }),
];

/** The reader's open Drafts: none, unless a story answers them itself (wave 5). */
const draftsRoute: Route = [
  /GET \/api\/v1\/drafts\?|GET \/api\/v1\/drafts$/,
  () => json(200, { items: [] }),
];

/** Who else keeps a draft of a definition: no one, unless a story answers it itself (AU-11). */
const versionDraftsRoute: Route = [
  /GET \/api\/v1\/version-drafts\?/,
  () => json(200, { items: [] }),
];

/** What two process versions differ by: nothing, unless a story answers it itself (AU-3). */
const compareRoute: Route = [
  /^GET \/api\/v1\/projects\/[^/]+\/processes\/[^/]+\/compare\?/,
  () => json(200, { changes: [] }),
];

/**
 * A write's dry run, which the browser sends beside a write it refused (owner, 24 October): finding
 * nothing more, unless a story answers it itself.
 */
const dryRunRoute: Route = [/^POST .*[?&]dry_run=true$/, () => json(200, { dry_run: true })];
/** No thread resolved or reopened yet, unless a story says otherwise (final review CMP-6). */
const resolutionsRoute: Route = [
  /^GET .*\/comment-resolutions/,
  () => json(200, { items: [], next_cursor: null }),
];

/** Each request the mock API was sent since `mockApi`, by its line, settled once it is answered. */
const exchanges: { line: string; answered: Promise<void> }[] = [];
const noop = () => {};

export function mockApi(handlers: Route[]) {
  // Each story starts with nothing typed on its way, as a page opened afresh does, nor a page's
  // change kept from an earlier story.
  clearOutbox();
  clearKeptAfterClose();
  unsentSaved.length = 0;
  unsentKept = [];
  seeds = [];
  exchanges.length = 0;
  spyOn(window, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const line = `${request.method} ${url.pathname}${url.search}`;
    const answer = respond(handlers, request, line);
    exchanges.push({ line, answered: answer.then(noop, noop) });
    return answer;
  });
}

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * How long the mock API must hear nothing before a story says nothing more was sent: longer than
 * every wait the client makes before it sends (live checks rest 400 ms, the decision's dry run and
 * a search 300 ms and 250 ms), and than every fixed sleep it replaced (quality C-16).
 * stories.test.ts holds it above those delays.
 */
export const QUIET_MS = 500;

/**
 * Two frames, by which the page has drawn what it was given and run its effects, then until the
 * mock API has heard no new request for `QUIET_MS`: the wait after a positive sign, before a story
 * says something did not happen. A send that comes late, a debounced one included, lands inside
 * the quiet it waits for and fails the story rather than passing unseen.
 */
export async function settled() {
  await frame();
  await frame();
  for (let seen = -1, rounds = 0; seen !== exchanges.length && rounds < 10; rounds++) {
    seen = exchanges.length;
    await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
  }
}

/**
 * Waits until the mock API has been sent `count` requests matching `pattern`, and each has its
 * answer, then until the page has `settled` with them: the wait before a story says something did
 * not happen, in place of a fixed sleep, so a send that comes late fails it rather than passing
 * unseen.
 */
export async function untilAnswered(pattern: RegExp, count = 1) {
  const matching = () => exchanges.filter((e) => pattern.test(e.line));
  await waitFor(() => expect(matching().length).toBeGreaterThanOrEqual(count));
  await Promise.all(matching().map((e) => e.answered));
  await settled();
}

async function respond(handlers: Route[], request: Request, line: string): Promise<Response> {
  const body =
    request.method === "GET" ? {} : ((await request.clone().json()) as Record<string, unknown>);
  const handler = [
    unsentRoute,
    deliveryFailingRoute,
    ...handlers,
    draftsRoute,
    versionDraftsRoute,
    compareRoute,
    dryRunRoute,
    resolutionsRoute,
  ].find(([pattern]) => pattern.test(line));
  return handler
    ? handler[1](request, body)
    : json(404, { error: { code: "not_found", message: "Not found.", request_id: "req-404" } });
}

/**
 * `list-records` over `all`, as the server pages it: 50 at most, a `q` keeping the names that hold
 * it, a cursor for the next page; and `get-records-by-ids`, leaving out an id it does not hold.
 * `reads` lists each `list-records` request's search, for a story counting them.
 */
export function pagedRecords(all: RecordRow[]) {
  const reads: string[] = [];
  const routes: Route[] = [
    [
      /GET .*\/records\?/,
      (request) => {
        const params = new URL(request.url).searchParams;
        reads.push(params.toString());
        const q = params.get("q")?.toLowerCase();
        const held = all.filter((r) => !q || r.title?.toLowerCase().includes(q));
        const from = Number(params.get("cursor") ?? 0);
        const end = from + Math.min(Number(params.get("limit") ?? 50), 50);
        return json(200, {
          items: held.slice(from, end),
          next_cursor: end < held.length ? String(end) : null,
          total: held.length,
        });
      },
    ],
    [
      /POST .*\/records\/by-ids/,
      (_request, body) =>
        json(200, {
          items: all.filter((r) => (body.ids as string[]).includes(r.id)),
          links: [],
        }),
    ],
  ];
  return { routes, reads };
}

/** A read the server refuses, not one tried again. */
export const refused = (pattern: RegExp): Route => [
  pattern,
  () => json(400, { error: { code: "bad", message: "Bad.", request_id: "r" } }),
];

/** A story's viewport, as the stories' globals name it: wide, 1440 px, or a phone, 390 px. */
export const wide = { viewport: { value: "wide" } };
export const phone = { viewport: { value: "phone" } };

/** Each dry run confirms its Outcome in a sentinel of its own. */
export const previews: Route = [
  /\?dry_run=true$/,
  (_request, body) =>
    json(200, preview(`Sentinel confirm ${String(body.outcome ?? "reconfirm")}.`)),
];

/** A request that never answers, to hold a control in its pending state. */
export const never = () => new Promise<Response>(() => {});

/**
 * A write on its way, by its "Sending" button: busy, and pressing it again, with Cmd or Ctrl and
 * Enter too where `form` says a form sends it, sends nothing more, by `count`, the writes the story
 * counted (quality web-14, D-22).
 */
export async function sentOnce(
  sending: HTMLElement,
  count: () => number,
  user: {
    click: (element: Element) => Promise<unknown>;
    keyboard: (text: string) => Promise<unknown>;
  },
  form = false,
) {
  await expect(sending).toHaveAttribute("aria-busy", "true");
  await user.click(sending);
  if (form) await user.keyboard(apple ? "{Meta>}{Enter}{/Meta}" : "{Control>}{Enter}{/Control}");
  await settled();
  await expect(count()).toBe(1);
}

/** Every dry run and command a story sent, by body, since its `commandApi` was set up. */
export const sent: Record<string, unknown>[] = [];
/** The dry runs alone, and the commands alone. */
export const asked: Record<string, unknown>[] = [];
export const posted: Record<string, unknown>[] = [];
/** Answers each dry run with `preview` and each command with `answer`, recording both. */
export const commandApi =
  (preview: Handler, answer: Handler = never) =>
  () => {
    for (const list of [sent, asked, posted]) list.length = 0;
    const recorded =
      (handler: Handler, into: Record<string, unknown>[]): Handler =>
      (request, body) => {
        sent.push(body);
        into.push(body);
        return handler(request, body);
      };
    mockApi([
      [/\?dry_run=true$/, recorded(preview, asked)],
      [/^POST /, recorded(answer, posted)],
    ]);
  };

let open = () => {};
/** Lets what `held` holds answer. */
export const release = () => open();
/** `handler`, its first `count` answers held until `release` is called. */
export function held(handler: Handler, count = Number.POSITIVE_INFINITY): Handler {
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  let calls = 0;
  return async (request, body) => {
    if (calls++ < count) await gate;
    return handler(request, body);
  };
}

/** The refusal a story's Set default answers. */
export const VIEW_CHANGED = "Sentinel the view changed since.";

/**
 * Set default's question for `what` ("display", "insight"), open: Set as default pressed, it says
 * "Sending" while the write is out; `answer` lets the refusal come, said inside the question,
 * which stays open. With `reopen`, Cancel closes it, `reopen` asks again, and the old refusal is
 * gone (quality sweep f-18, web-9b C).
 */
export async function setDefaultRefused(
  what: string,
  user: { click: (element: Element) => Promise<void> },
  answer: () => void,
  reopen?: () => Promise<void>,
) {
  const asked = await screen.findByRole("alertdialog", {
    name: `Set this ${what} as the default?`,
  });
  await waitFor(() => expect(asked).toBeVisible());
  await user.click(within(asked).getByRole("button", { name: "Set as default" }));
  await expect(await within(asked).findByRole("button", { name: "Sending" })).toBeVisible();
  answer();
  await expect(await within(asked).findByText(VIEW_CHANGED)).toBeVisible();
  await expect(screen.getByRole("alertdialog")).toBeVisible();
  if (!reopen) return;
  await user.click(within(asked).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await reopen();
  const again = await screen.findByRole("alertdialog");
  await waitFor(() => expect(again).toBeVisible());
  await expect(within(again).queryByText(VIEW_CHANGED)).toBeNull();
}

export const PROCESS_ID = "0190a000-0000-7000-8000-0000000000bb";
export const GRANT_ID = "0190a000-0000-7000-8000-0000000000b2";

type OpenRequirement = CaseListItem["summary"]["open_requirements"][number];
/** An open requirement as a list row names it, waiting on its sentinel phrase. */
export const openRequirement = (
  fields: Partial<OpenRequirement> & Pick<OpenRequirement, "id" | "name">,
): OpenRequirement => ({
  due_at: null,
  due_text: null,
  due_short: null,
  overdue: false,
  waiting_on_actor_ids: [],
  waiting_on_role: null,
  waiting_on_you: false,
  waiting_on: `sentinel waiting on whoever ${fields.name} asks`,
  waiting_on_short: `Sentinel ${fields.name} role`,
  no_one_able: false,
  no_one_able_reason: null,
  ...fields,
});

/** A case as `list-cases` lists it: active, in the Sentinel process, with nothing open. */
export function caseRow(n: number, fields: Partial<CaseListItem> = {}): CaseListItem {
  return {
    id: `0190a000-0000-7000-8000-0000000c0${String(n).padStart(3, "0")}`,
    project_id: PROJECT_ID,
    process_id: PROCESS_ID,
    process_version_id: "0190a000-0000-7000-8000-0000000000cc",
    record_id: "0190a000-0000-7000-8000-0000000000dd",
    intake_form_response_id: null,
    number: n,
    version: 1,
    final_state: null,
    started_at: "2026-09-20T09:00:00.000Z",
    ended_at: null,
    created_at: "2026-09-20T09:00:00.000Z",
    updated_at: "2026-09-26T09:00:00.000Z",
    created_by_actor_id: people.riley.id,
    external_ref: null,
    title: `Sentinel case title ${n}`,
    process_name: "Sentinel purchase",
    summary: {
      active_stages: [],
      open_requirements: [],
      overdue: false,
      following: false,
      may_remind: false,
    },
    unread_comments: 0,
    last_comment_at: null,
    started_by_actor_id: fields.created_by_actor_id ?? people.riley.id,
    ...fields,
  };
}

/** An assignment waiting on the reader, as `list-assignments` lists it, every sentence a sentinel. */
export function assignmentRow(
  n: number,
  fields: Partial<AssignmentListItem> = {},
): AssignmentListItem {
  return {
    id: `0190a000-0000-7000-8000-0000000a0${String(n).padStart(3, "0")}`,
    project_id: PROJECT_ID,
    case_id: `0190a000-0000-7000-8000-0000000c0${String(n).padStart(3, "0")}`,
    case_number: n,
    case_title: `Sentinel case title ${n}`,
    case_requirement_id: "0190a000-0000-7000-8000-000000000c01",
    requirement_id: "approval",
    requirement_name: `Sentinel approval ${n}`,
    requirement_kind: "approval",
    process_id: PROCESS_ID,
    process_name: "Sentinel purchase request",
    assignee_actor_id: null,
    assignee_role: "Approver",
    due_at: null,
    overdue: false,
    status: "open",
    completed_by_history_id: null,
    reminders_sent: 0,
    reminders_max: 5,
    created_at: "2026-09-20T09:00:00.000Z",
    updated_at: "2026-09-20T09:00:00.000Z",
    ask: `Sentinel decide on approval ${n}.`,
    facts: [
      { label: "Sentinel amount", text: `${n},000.00 USD` },
      { label: "Sentinel reason", text: `Reason ${n}` },
    ],
    since: "2026-09-20T09:00:00.000Z",
    due_sentence: null,
    due_on: null,
    due_soon: false,
    unread_comments: 0,
    claimable: false,
    claimed_by: null,
    on_behalf_of: null,
    ...fields,
  };
}

/** A View saved in the Project: Ada Approver's, private, and hers to change unless told otherwise. */
export function viewRow(fields: Partial<ViewRow> & Pick<ViewRow, "id" | "name">): ViewRow {
  return {
    project_id: PROJECT_ID,
    target: "cases",
    process_id: null,
    object_id: null,
    definition: {
      filter: { field: "state", op: "any_of", value: ["active"] },
      sort: "updated",
      direction: "desc",
      group: "none",
      columns: ["number", "process", "stage", "open_requirements", "waiting_on", "due", "updated"],
      finished: "all",
    },
    definition_schema_version: 2,
    owner_actor_id: people.ada.id,
    is_shared: false,
    created_at: "2026-09-20T09:00:00.000Z",
    updated_at: "2026-09-20T09:00:00.000Z",
    created_by_actor_id: people.ada.id,
    may_change: true,
    may_share: true,
    ...fields,
  };
}

/** The story's project, Purchasing, open unless `archived`. */
export const purchasing = (archived = false) => ({
  id: PROJECT_ID,
  name: "Purchasing",
  slug: "purchasing",
  archived_at: archived ? "2026-09-20T09:00:00.000Z" : null,
  created_at: "2026-09-20T09:00:00.000Z",
  updated_at: "2026-09-20T09:00:00.000Z",
});
/** A second project, for a reader who sees several. */
export const grants: Project = {
  ...purchasing(),
  id: "0190a000-0000-7000-8000-0000000000a2",
  name: "Sentinel grants",
  slug: "grants",
};
/** The project list's read, seeded: Purchasing and the `others`. */
export const projectsQuery = (...others: Project[]) =>
  [projectList.queryKey, page([purchasing(), ...others])] as const;

export const OBJECT_ID = "0190a000-0000-7000-8000-0000000000d1";
/** The purchase request's object, the project's, unless `fields` say otherwise. */
export const objectRow = (fields: Partial<DataObject> = {}): DataObject => ({
  id: OBJECT_ID,
  project_id: PROJECT_ID,
  name: "Purchase request",
  plural_name: "Purchase requests",
  slug: "purchase-request",
  is_builtin: false,
  title_attribute_id: null,
  archived_at: null,
  created_at: "2026-09-01T09:00:00.000Z",
  updated_at: "2026-09-01T09:00:00.000Z",
  ...fields,
});
/** The built-in Party, the organization's. */
export const partyObject = objectRow({
  id: "0190a000-0000-7000-8000-0000000000d2",
  project_id: null,
  name: "Party",
  plural_name: "Parties",
  slug: "party",
  is_builtin: true,
});
/** The id of a process's version `n`. */
export const versionId = (n: number) =>
  `0190a000-0000-7000-8000-0000000001${String(n).padStart(2, "0")}`;

/** The purchase request as `list-processes` lists it, on version 2 with no open cases. */
/**
 * What a case's facts read to open their fields: the Project's processes and objects, the
 * Attributes of the story Object (its Record's), and those of the story Process (its own).
 */
export const factFieldQueries = (ofRecord: Attribute[], ofProcess: Attribute[] = []) =>
  [
    [processList(PROJECT_ID).queryKey, page([processListItem()])],
    [objectList(PROJECT_ID).queryKey, page([objectRow()])],
    [attributeList({ object_id: OBJECT_ID }).queryKey, page(ofRecord)],
    [attributeList({ process_id: PROCESS_ID }).queryKey, page(ofProcess)],
  ] as const;

export const processListItem = (fields: Partial<ProcessListItem> = {}): ProcessListItem => {
  const name = fields.name ?? "Purchase request";
  return {
    id: PROCESS_ID,
    project_id: PROJECT_ID,
    object_id: OBJECT_ID,
    name,
    slug: slugOf(name, "process"),
    current_version_id: versionId(2),
    current_version_number: 2,
    intake: "purchase-request",
    open_cases: 0,
    archived_at: null,
    archived_by_actor_id: null,
    created_at: "2026-09-01T09:00:00.000Z",
    updated_at: "2026-09-01T09:00:00.000Z",
    ...fields,
  };
};

/** Version `n` of the purchase request as `list-process-versions` lists it, saved by Ada Approver. */
export const processVersion = (
  n: number,
  fields: Partial<ProcessVersion> = {},
): ProcessVersion => ({
  id: versionId(n),
  process_id: PROCESS_ID,
  version_number: n,
  definition: {
    schemaVersion: 2,
    name: "Purchase request",
    intake: "purchase-request",
    requirements: [],
    milestones: [],
  },
  definition_schema_version: 2,
  verification_report: { findings: [], blocking: false },
  sentences: { requirements: {}, stages: {}, milestones: {} },
  changes: [],
  source: null,
  restored_from_version_id: null,
  reason: null,
  saved_by_actor_id: people.ada.id,
  open_cases: 0,
  created_at: `2026-09-${String(n).padStart(2, "0")}T09:00:00.000Z`,
  ...fields,
});

/** A purchase request, every name a sentinel: one requirement setting every field, one plain. */
export const purchaseDefinition: ProcessDefinition = {
  schemaVersion: 2,
  name: "Purchase request",
  intake: "purchase-request",
  requirements: [
    {
      id: "documents",
      name: "Sentinel documents",
      kind: "submission",
      satisfiedBy: { any: true },
      assignment: { members: ["ana@example.org", "sam@example.org"] },
    },
    {
      id: "budget",
      name: "Sentinel budget review",
      kind: "review",
      enforcement: "mandatory",
      discretionary: true,
      dependsOn: ["documents"],
      satisfiedBy: { atLeast: 2 },
      assignment: { role: "Finance" },
      distinctFrom: ["documents"],
      cites: ["procurement-policy", "delegation-of-authority"],
      requires: { documents: [{ type: "quote" }, { type: "justification" }] },
      deadlineHours: 72,
      outcomes: [
        { name: "Approve", effect: "satisfies" },
        { name: "Reject", effect: "rejects" },
      ],
    },
  ],
  stages: [
    {
      id: "review",
      name: "Sentinel review",
      requirements: ["documents", "budget"],
      completesAt: "approved",
    },
  ],
  milestones: [
    { id: "submitted", name: "Sentinel submitted", requires: ["documents"] },
    { id: "approved", name: "Sentinel approved", requires: ["budget"], final: "approved" },
  ],
};

/** Each part of the purchase request in its sentinel sentence. */
export const purchaseSentences = sentinelSentences(purchaseDefinition) as {
  requirements: Record<"documents" | "budget", string>;
  stages: Record<"review", string>;
  milestones: Record<"submitted" | "approved", string>;
};

/** A report on the purchase request: one sentinel finding on the budget review. */
export const purchaseReport = {
  findings: [
    {
      code: "mandatory-holds" as const,
      level: "ok" as const,
      message: "Sentinel every approved case passes the budget review.",
      requirementIds: ["budget"],
    },
  ],
  blocking: false,
};

/**
 * Each requirement's outcomes as a story's `check-process` names them: its own, else Approve, Submit,
 * or Acknowledge, and Return sending back what it waits for, as the engine's default reads.
 */
export const sentinelOutcomes = (def: ProcessDefinition) =>
  Object.fromEntries(
    def.requirements.map((r) => {
      const own = r.outcomes?.map((o) => ({
        name: o.name,
        effect: o.effect,
        returns: o.returns ?? [],
      }));
      const first =
        r.kind === "submission"
          ? "Submit"
          : r.kind === "acknowledgement"
            ? "Acknowledge"
            : "Approve";
      const waits = (r.dependsOn ?? []).filter((d) => def.requirements.some((x) => x.id === d));
      return [
        r.id,
        own ?? [
          { name: first, effect: "satisfies", returns: [] },
          ...(r.kind !== "acknowledgement" && waits.length
            ? [{ name: "Return", effect: "returns", returns: waits }]
            : []),
        ],
      ];
    }),
  );

/** Each part of a definition in a sentinel sentence, as a story's `check-process` renders it. */
export function sentinelSentences(def: ProcessDefinition) {
  return {
    requirements: Object.fromEntries(
      def.requirements.map((r) => [r.id, `${r.name}: sentinel ${r.kind}.`]),
    ),
    stages: Object.fromEntries((def.stages ?? []).map((x) => [x.id, `${x.name}: sentinel stage.`])),
    milestones: Object.fromEntries(
      def.milestones.map((m) => [
        m.id,
        `${m.name} sentinel requires ${m.requires.length ? m.requires.join(" and ") : "nothing"}.`,
      ]),
    ),
  };
}

const row = (n: number, name: string, slug: string) => ({
  id: `0190a000-0000-7000-8000-0000000000c${n}`,
  name,
  slug,
  archived_at: null,
  created_at: "2026-09-01T09:00:00.000Z",
  updated_at: "2026-09-01T09:00:00.000Z",
});

/** What the editor offers to refer to: roles, one policy and one document type, and one form. */
export const definitionQueries = [
  [
    roleList.queryKey,
    {
      items: ["Requester", "Finance", "Legal", "Viewer"].map((name, i) => ({
        id: `0190a000-0000-7000-8000-0000000000f${i}`,
        name,
        permissions: name === "Viewer" ? [] : ["project.assignments.complete"],
        is_builtin: false,
        created_at: "2026-09-01T09:00:00.000Z",
      })),
      next_cursor: null,
    },
  ],
  [
    policyList(PROJECT_ID).queryKey,
    {
      items: [
        {
          ...row(1, "Sentinel procurement policy", "procurement-policy"),
          project_id: null,
          citation: null,
          current_version_id: null,
        },
      ],
      next_cursor: null,
    },
  ],
  [documentTypeList.queryKey, page([row(2, "Sentinel quote", "quote")])],
  [
    formList(PROJECT_ID).queryKey,
    {
      items: [
        {
          ...row(3, "Sentinel purchase form", "purchase-request"),
          project_id: PROJECT_ID,
          current_version_id: null,
        },
      ],
      next_cursor: null,
    },
  ],
] as const;

/** One who reads the story's project and manages its definitions, and nothing else. */
export const definitionManager = (reader = people.ada) =>
  session(reader, {
    organization: [],
    projects: { [PROJECT_ID]: ["project.read", "project.definitions.manage"] },
  });

/**
 * The reads a case list's stories seed: the reader and the directory, the Project's processes, and
 * the Views saved in the Project.
 */
export const listQueries = (saved: ViewRow[] = []) =>
  [
    directoryQuery,
    [keys.session(), session()],
    [
      processList(PROJECT_ID).queryKey,
      {
        items: [
          processListItem({ name: "Sentinel purchase" }),
          processListItem({ id: GRANT_ID, name: "Sentinel grant" }),
        ],
        next_cursor: null,
      },
    ],
    [viewList(PROJECT_ID).queryKey, page(saved), { model: "view", scope: `project:${PROJECT_ID}` }],
  ] as const;

/** `get-document-version` for an item, whose file is at `link`. */
export function documentVersion(item: EvidenceItem, link = "/storage/file") {
  return json(200, {
    version: {
      id: item.document_version_id,
      document_id: item.document_id,
      version_number: 1,
      file_id: "0190a000-0000-7000-8000-000000009100",
      status: "ready",
      failure_reason: null,
      source: "upload",
      source_item_id: null,
      source_version: null,
      source_account: null,
      source_changed_at: null,
      ready_at: "2026-09-26T09:30:00.000Z",
      channel: "web",
      note: null,
      created_at: "2026-09-26T09:30:00.000Z",
      created_by_actor_id: item.created_by_actor_id,
    },
    file: {
      id: "0190a000-0000-7000-8000-000000009100",
      sha256: "0".repeat(64),
      size_bytes: item.size_bytes,
      content_type: item.content_type,
      original_name: item.original_name,
    },
    download_url: link,
    download_url_expires_at: "2099-01-01T00:00:00.000Z",
  });
}

/** `get-rendition` for a version's text. */
export const textRendition = (content: string) =>
  json(200, {
    rendition: { id: "r1", kind: "text", created_at: "2026-09-26T09:30:00.000Z" },
    content,
    download_url: null,
    download_url_expires_at: null,
  });

const unmockedFetch = window.fetch;
/** A real quote of three pages, printed by Chromium, whose text selects and searches. */
export const quotePdf = () => unmockedFetch(quoteUrl);

/**
 * Watches the PDF engines a story starts: the workers alive and the blob URLs held. `init`, given
 * the message that starts PDFium in a worker, answers the message to send instead, or nothing to
 * drop it. Returns the sets and the function that restores the page.
 */
export function watchEngines(init?: (message: { wasmUrl: string }) => object | undefined) {
  // An engine an earlier story left idle is ended first, so each one this story starts is seen;
  // and the idle wait after the last document closes is 50 ms here, not `ENGINE_IDLE_MS`.
  endPdfEngine();
  const originalTimeout = window.setTimeout;
  window.setTimeout = ((handler: TimerHandler, ms?: number, ...rest: unknown[]) =>
    originalTimeout(handler, ms === ENGINE_IDLE_MS ? 50 : ms, ...rest)) as typeof setTimeout;
  const workers = new Set<Worker>();
  const blobs = new Set<string>();
  const Original = window.Worker;
  window.Worker = class extends Original {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      workers.add(this);
    }
    override postMessage(message: unknown, options?: StructuredSerializeOptions | Transferable[]) {
      const start = (message as { type?: string } | null)?.type === "wasmInit";
      const sent = start && init ? init(message as { wasmUrl: string }) : message;
      if (sent) super.postMessage(sent, options as StructuredSerializeOptions);
    }
    override terminate() {
      workers.delete(this);
      super.terminate();
    }
  };
  const { createObjectURL, revokeObjectURL } = URL;
  URL.createObjectURL = (object) => {
    const url = createObjectURL.call(URL, object);
    blobs.add(url);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    blobs.delete(url);
    revokeObjectURL.call(URL, url);
  };
  const restore = () => {
    window.setTimeout = originalTimeout;
    window.Worker = Original;
    Object.assign(URL, { createObjectURL, revokeObjectURL });
  };
  return { workers, blobs, restore };
}

/** Version 2 of the purchase request, current unless a story says otherwise, checked clean. */
export const purchaseV2 = processVersion(2, {
  definition: purchaseDefinition,
  sentences: purchaseSentences,
});

/**
 * The reads the process editor makes: the reader, by default one who manages definitions; what it
 * offers to refer to; the process, on the first of `versions`; and its versions.
 */
export const editorQueries = (
  options: {
    versions?: ProcessVersion[];
    reader?: Session;
    /** The Organization's own default reminders; none, so the deployment's apply. */
    reminders?: RemindersSetting;
  } = {},
) => {
  const versions = options.versions ?? [purchaseV2];
  const latest = versions[0];
  return [
    directoryQuery,
    // The settings the editor reads: only the reminders, its one use of them.
    [
      organizationSettingsOptions.queryKey,
      {
        reminders: options.reminders ?? null,
        reminders_default: { first_after_days: 1, every_days: 2, warn_before_days: 1, max: 5 },
      },
    ],
    [keys.session(), options.reader ?? definitionManager()],
    ...definitionQueries,
    [
      processList(PROJECT_ID).queryKey,
      {
        items: [
          processListItem({
            current_version_id: latest?.id ?? null,
            current_version_number: latest?.version_number ?? null,
          }),
        ],
        next_cursor: null,
      },
    ],
    [versionList(PROJECT_ID, PROCESS_ID).queryKey, page(versions)],
    [attributeList({ object_id: OBJECT_ID, process_id: PROCESS_ID }).queryKey, page(attributes)],
    // The intake form, which the loader reads for a check's fields: no version yet.
    [
      formDetail(FORM_ID).queryKey,
      { form: formRow({ current_version_id: null }), current_version: null, used_by: [] },
    ],
    ...draftQueries("process", PROCESS_ID),
  ];
};

/** An attribute of the purchase request's object, with a sentinel name. */
export const attributeRow = (
  n: number,
  slug: string,
  type: Attribute["type"],
  config: Attribute["config"] = {},
  fields: Partial<Attribute> = {},
): Attribute => ({
  id: `0190a000-0000-7000-8000-0000000002${String(n).padStart(2, "0")}`,
  project_id: PROJECT_ID,
  owner_kind: "object" as const,
  object_id: OBJECT_ID,
  process_id: null,
  name: `Sentinel ${slug}`,
  slug,
  type,
  is_required: false,
  is_unique: false,
  is_multi_value: false,
  is_builtin: false,
  default_value: null,
  config,
  archived_at: null,
  created_at: "2026-09-01T09:00:00.000Z",
  updated_at: "2026-09-01T09:00:00.000Z",
  ...fields,
});

/**
 * What a requirement's applicability may name, an amount, a yes or no, and a choice of three, and
 * the date a deadline may count from.
 */
const attributes: Attribute[] = [
  attributeRow(1, "amount", "currency"),
  attributeRow(2, "urgent", "checkbox"),
  attributeRow(3, "category", "select", {
    options: [
      { id: "equipment", label: "Sentinel equipment" },
      { id: "services", label: "Sentinel services" },
    ],
  }),
  attributeRow(4, "accepted", "date"),
];

/**
 * Answers the editor's calls for one story: `handlers` first, then each check with no findings, the
 * sentinel sentences of the draft sent, and a sentinel change; with `draft`, keeps it stored, edited
 * from `base`.
 */
export const editorApi =
  (
    handlers: [RegExp, Handler][] = [],
    options: { draft?: ProcessDefinition; base?: string | null; note?: string } = {},
  ) =>
  () => {
    mockApi([
      ...handlers,
      [
        /POST .*\/process-check$/,
        (_request, body) =>
          json(200, {
            findings: [],
            blocking: false,
            sentences: sentinelSentences(body.definition as ProcessDefinition),
            outcomes: sentinelOutcomes(body.definition as ProcessDefinition),
            changes: ["Sentinel the draft changes."],
            change_parts: [null],
            checks_unavailable: null,
            role_holders: {},
            starts_with: null,
          }),
      ],
    ]);
    if (options.draft)
      keepDraft(
        { process_id: PROCESS_ID },
        options.draft,
        options.base === undefined ? purchaseV2.id : options.base,
        options.note,
      );
  };

/**
 * The shell's toasts beside a story, where an editor says what it did with Undo (AU-2); each story
 * starts with none.
 */
export const withToaster: Decorator = (Story) => {
  closeEveryToast();
  return createElement(Fragment, null, createElement(Story), createElement(AppToaster));
};

/**
 * Offline, a settings page says why once, and the write `item` in the menu `menu` opens is
 * disabled with that line as its reason; the menu is closed again after.
 */
export async function offlineInMenu(
  canvas: ReturnType<typeof within>,
  userEvent: { click: (e: Element) => Promise<void>; keyboard: (k: string) => Promise<void> },
  menu: string,
  item: RegExp,
) {
  const why = "You are offline. Changes need a connection.";
  await expect(canvas.getByText(why)).toBeVisible();
  await userEvent.click(canvas.getByRole("button", { name: menu }));
  const found = await within(document.body).findByRole("menuitem", { name: item });
  await expect(found).toHaveAttribute("aria-disabled", "true");
  await expect(found).toHaveTextContent(why);
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(within(document.body).queryByRole("menu")).toBeNull());
  return why;
}

/** The shell around a page: the sidebar's context and the column it lays the page out in. */
export const withShell: Decorator = (Story) =>
  createElement(
    SidebarProvider,
    null,
    createElement("div", { className: "flex w-full flex-col" }, createElement(Story)),
  );

/**
 * What each story of the process editor shares: the purchase request's editor beside a sidebar,
 * its calls answered by `beforeEach`. Each story file names its own title.
 */
export const editorMeta = (beforeEach = editorApi()) => ({
  component: EditProcess,
  args: { project: purchasing(), slug: "purchase-request" },
  // At 1440 px, where an open card's side panel stands beside the stack (Layers, not reveals).
  globals: { viewport: { value: "desktop" } },
  parameters: { layout: "fullscreen", queries: editorQueries() },
  beforeEach,
  decorators: [withShell],
});

/** A part's open card, by its name. */
export const opened = (canvas: ReturnType<typeof within>, name: string) =>
  within(canvas.getByRole("group", { name }));

/**
 * An open step's card with every folded row opened (authoring A15), for a story about a field in
 * one of them: Outcomes and the other settings stay as they are.
 */
export async function unfolded(canvas: ReturnType<typeof within>, name: string) {
  const group = canvas.getByRole("group", { name }) as HTMLElement;
  for (const row of Array.from(group.querySelectorAll('[id$="-row"]'))) {
    const trigger = row.closest("button");
    if (trigger?.getAttribute("aria-expanded") === "false") await userEvent.click(trigger);
  }
  return within(group);
}

/** The purchase request's attributes as its records' stories read them: a name, an amount, a choice. */
export const recordAttributes = [
  attributeRow(1, "vendor", "text", {}, { is_required: true }),
  attributeRow(2, "amount", "currency", { currency: "USD" }),
  attributeRow(3, "category", "select", {
    options: [
      { id: "equipment", label: "Sentinel equipment" },
      { id: "services", label: "Sentinel services" },
    ],
  }),
];

type ValueRow = Output<"get-record-history">["items"][number];

export const recordId = (n: number) =>
  `0190a000-0000-7000-8000-0000000003${String(n).padStart(2, "0")}`;

/** The first page a record field's choice reads with nothing typed, as the cache holds it. */
export const choicesQuery = (objectId: string, items: RecordRow[]) => [
  recordChoices(objectId).queryKey,
  { pages: [page(items)], pageParams: [undefined] },
];

/** A purchase request's record, the `n`th, with its values and the server's text for each. */
export const recordRow = (n: number, fields: Partial<RecordRow> = {}): RecordRow => ({
  id: recordId(n),
  object_id: OBJECT_ID,
  project_id: PROJECT_ID,
  archived_at: null,
  created_at: "2026-09-01T09:00:00.000Z",
  values: { vendor: `Vendor ${n}`, amount: { amount: "1250", currency: "USD" }, category: null },
  title: `Sentinel vendor ${n}`,
  title_slug: "vendor",
  facts: [
    { slug: "vendor", label: "Sentinel vendor", text: `Sentinel vendor ${n}` },
    { slug: "amount", label: "Sentinel amount", text: "Sentinel 1,250.00 USD" },
  ],
  ...fields,
});

/** More Parties than a page holds, each with an id the query's references accept. */
export const manyParties = Array.from({ length: 120 }, (_, i) =>
  recordRow(i + 1, {
    id: `0190a000-0000-7000-8000-00000000${String(4000 + i)}`,
    object_id: partyObject.id,
    project_id: null,
    title: `Sentinel party ${i + 1}`,
  }),
);

/** A value the story record held, the `n`th, set on the record by Rowan Reviewer through the web. */
export const valueRow = (n: number, fields: Partial<ValueRow> = {}): ValueRow => ({
  id: `0190a000-0000-7000-8000-0000000004${String(n).padStart(2, "0")}`,
  attribute_id: attributeRow(1, "vendor", "text").id,
  attribute: "vendor",
  attribute_name: "Sentinel vendor",
  value: `Vendor ${n}`,
  text: `Sentinel vendor value ${n}`,
  ordinal: 0,
  active_from: `2026-09-0${n}T09:00:00.000Z`,
  active_until: null,
  channel: "web",
  client_name: null,
  history_id: null,
  created_by_actor_id: people.rowan.id,
  case_id: null,
  case_number: null,
  project_id: null,
  reference: null,
  import: null,
  ...fields,
});

export const FORM_ID = "0190a000-0000-7000-8000-0000000000c3";
const formVersionId = (n: number) =>
  `0190a000-0000-7000-8000-0000000005${String(n).padStart(2, "0")}`;

/** The purchase request's intake form: a reason, an amount saved to Amount, and a choice of two. */
export const purchaseForm: FormSchema = {
  schemaVersion: 1,
  fields: [
    { slug: "reason", label: "Sentinel reason", type: "text", required: true },
    {
      slug: "amount",
      label: "Sentinel amount",
      type: "currency",
      currency: "USD",
      attribute: "amount",
    },
    {
      slug: "category",
      label: "Sentinel category",
      type: "select",
      options: [
        { id: "equipment", label: "Sentinel equipment" },
        { id: "services", label: "Sentinel services" },
      ],
    },
  ],
};

/**
 * The purchase request's intake fields as the template ships them, by slug, which the new case
 * form's stories compose: the amount a quote's Check compares, the vendor, and why.
 */
export const intakeFields = {
  amount: {
    slug: "amount",
    label: "Amount",
    type: "currency",
    currency: "USD",
    required: true,
    attribute: "amount",
  },
  vendor: { slug: "vendor", label: "Vendor", type: "text", required: true, attribute: "vendor" },
  reason: { slug: "reason", label: "Reason for the purchase", type: "text", required: true },
} satisfies Record<string, FormSchema["fields"][number]>;

/** A form as wide as the new case page draws it. */
export const pageWidth: Decorator = (Story) =>
  createElement("div", { className: "max-w-2xl p-4" }, createElement(Story));

/** The purchase request's form as `list-forms` lists it, on version 2 unless `fields` say otherwise. */
export const formRow = (fields: Partial<FormRow> = {}): FormRow => ({
  id: FORM_ID,
  project_id: PROJECT_ID,
  name: "Sentinel purchase form",
  slug: "purchase-request",
  current_version_id: formVersionId(2),
  archived_at: null,
  archived_by_actor_id: null,
  created_at: "2026-09-01T09:00:00.000Z",
  updated_at: "2026-09-01T09:00:00.000Z",
  ...fields,
});

/** Version `n` of the purchase request's form, saved by Ada Approver. */
export const formVersion = (
  n: number,
  schema: FormSchema = purchaseForm,
  fields: Partial<FormVersion> = {},
): FormVersion => ({
  id: formVersionId(n),
  form_id: FORM_ID,
  version_number: n,
  schema,
  schema_version: 1,
  restored_from_version_id: null,
  changes: n === 1 ? [] : ["Sentinel notes added, text."],
  reason: null,
  saved_by_actor_id: people.ada.id,
  created_at: `2026-09-${String(n).padStart(2, "0")}T09:00:00.000Z`,
  ...fields,
});

/**
 * The reads a form's pages make: the reader, by default one who manages definitions; the form, on
 * the last of `versions`, oldest first; and the purchase request, which takes it in, and its
 * object's attributes.
 */
export const formQueries = (
  options: { versions?: FormVersion[]; reader?: Session; name?: string } = {},
) => {
  const versions = options.versions ?? [formVersion(1), formVersion(2)];
  return [
    directoryQuery,
    [keys.session(), options.reader ?? definitionManager()],
    [
      formList(PROJECT_ID).queryKey,
      page([
        formRow({
          current_version_id: versions.at(-1)?.id ?? null,
          ...(options.name ? { name: options.name } : {}),
        }),
      ]),
    ],
    [formVersionList(FORM_ID).queryKey, page(versions)],
    [
      formDetail(FORM_ID).queryKey,
      {
        form: formRow({ current_version_id: versions.at(-1)?.id ?? null }),
        current_version: versions.at(-1) ?? null,
        used_by: [
          {
            process_id: PROCESS_ID,
            project_id: PROJECT_ID,
            name: "Purchase request",
            slug: "purchase-request",
            use: "intake" as const,
          },
        ],
      },
    ],
    [processList(PROJECT_ID).queryKey, page([processListItem()])],
    [attributeList({ object_id: OBJECT_ID }).queryKey, page(attributes)],
    ...draftQueries("form", FORM_ID),
  ];
};

/**
 * What the server keeps of a definition's next version (AU-11): the reader's own `kept` draft,
 * edited from `base`, or none; and who else keeps one, `others`, as actor ids changed two hours
 * ago.
 */
export const draftQueries = (
  kind: Kind,
  id: string,
  options: { kept?: unknown; base?: string | null; others?: string[] } = {},
) => {
  const subject = draftSubject(kind, id);
  // None kept unless given; a story's `keepDraft` keeps one over it.
  const kept =
    options.kept === undefined
      ? ([[keptDraftList(kind, id).queryKey, { items: [], readAt: 0 }]] as const)
      : ([
          [
            keptDraftList(kind, id).queryKey,
            {
              items: [
                {
                  case_id: null,
                  record_id: null,
                  process_id: null,
                  form_id: null,
                  policy_id: null,
                  ...subject,
                  place: "version",
                  body: JSON.stringify({
                    base_version_id: options.base ?? null,
                    value: options.kept,
                  }),
                  updated_at: "2026-10-11T12:00:00.000Z",
                },
              ],
              readAt: 0,
            },
          ],
        ] as const);
  return [
    ...kept,
    [
      otherDrafts(kind, id).queryKey,
      {
        items: (options.others ?? []).map((actor_id) => ({
          actor_id,
          updated_at: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        })),
      },
    ],
  ] as const;
};

export const POLICY_ID = "0190a000-0000-7000-8000-0000000000c5";

export const policyVersion = (n: number, fields: Partial<PolicyVersion> = {}): PolicyVersion => ({
  id: `0190a000-0000-7000-8000-0000000006${String(n).padStart(2, "0")}`,
  policy_id: POLICY_ID,
  version_number: n,
  text: `Sentinel text of version ${n}.\nIts second line.`,
  effective_from: "2026-01-01",
  effective_until: null,
  source_url: null,
  restored_from_version_id: null,
  reason: null,
  saved_by_actor_id: people.ada.id,
  created_at: `2026-09-${String(n).padStart(2, "0")}T09:00:00.000Z`,
  ...fields,
});

/**
 * The reads a policy's pages make: the reader, by default one who manages the project's
 * definitions; the project's procurement policy with `versions`, `inForce` the one in force today
 * (the last unless given); and the purchase request, whose budget review cites the policy.
 */
export const policyQueries = (
  options: {
    versions?: PolicyVersion[];
    inForce?: PolicyVersion | null;
    policy?: Partial<PolicyRow>;
    reader?: Session;
  } = {},
) => {
  const versions = options.versions ?? [policyVersion(1), policyVersion(2)];
  const policy: PolicyRow = {
    ...row(5, "Sentinel procurement policy", "procurement-policy"),
    archived_by_actor_id: null,
    project_id: PROJECT_ID,
    citation: "Sentinel policy 3.1",
    current_version_id: versions.at(-1)?.id ?? null,
    ...options.policy,
  };
  return [
    directoryQuery,
    [keys.session(), options.reader ?? definitionManager()],
    [policyList(PROJECT_ID).queryKey, page([policy])],
    [
      policyOptions(POLICY_ID, utcDay()).queryKey,
      {
        policy,
        version: options.inForce === undefined ? (versions.at(-1) ?? null) : options.inForce,
        versions,
      },
    ],
    [processList(PROJECT_ID).queryKey, page([processListItem()])],
    purchaseProcessQuery(),
    ...draftQueries("policy", POLICY_ID),
  ];
};

/** The story's purchase process as `get-process` answers it, at its version 2, seeded by key. */
export const purchaseProcessQuery = () =>
  [
    processOptions(PROJECT_ID, PROCESS_ID).queryKey,
    {
      process: processListItem(),
      current_version: processVersion(2, {
        definition: purchaseDefinition,
        sentences: purchaseSentences,
      }),
      intake_form: null,
      object_attributes: [],
    },
  ] as const;

/** Ctrl or Cmd with K, as the platform presses it. */
export const modK = apple ? "{Meta>}k{/Meta}" : "{Control>}k{/Control}";
/** Opens the palette and waits for its field to take focus, so typing is never lost to the opening. */
export const openPalette = async (userEvent: { keyboard: (text: string) => Promise<void> }) => {
  await userEvent.keyboard(modK);
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "Search or go to" })).toHaveFocus(),
  );
};

/** An option's words, less the key it shows beside them, which a screen reader does not hear. */
export const optionWords = (option: Element | null | undefined) => {
  if (!option) return undefined;
  const copy = option.cloneNode(true) as Element;
  for (const key of copy.querySelectorAll('[data-slot="kbd-group"]')) key.remove();
  return copy.textContent;
};

/** The command palette's options, by their words. */
export const paletteOptions = () => screen.queryAllByRole("option").map(optionWords);

/** The story inside the command palette, in the page's main region, where the palette returns focus. */
export const inPalette: Decorator = (Story) =>
  createElement(CommandPalette, {
    projects: [],
    project: undefined,
    // biome-ignore lint/correctness/noChildrenProp: the palette's props require children, which createElement's third argument does not satisfy in its types.
    children: createElement("div", { id: "main", tabIndex: -1 }, createElement(Story)),
  });

/** A settings page's offline line, which its disabled writes name as their reason. */
export const withSettingsOffline: Decorator = (Story) =>
  createElement(
    Fragment,
    null,
    createElement("p", { id: "settings-offline" }, "You are offline. Changes need a connection."),
    createElement(Story),
  );

/** Takes the browser offline for a story; the cleanup it returns brings it back. */
export function offline() {
  onlineManager.setOnline(false);
  return () => onlineManager.setOnline(true);
}

type Accuracy = Output<"get-check-accuracy">;
type Health = Output<"get-process-health">;
/** A Check's tally with nothing scored, or with `fields`. */
export const tally = (fields: Partial<Accuracy["totals"]> = {}): Accuracy["totals"] => ({
  runs: { clear: 0, concern: 0, unsure: 0, unavailable: 0, hidden: 0 },
  submissions: {
    returned_for_check: 0,
    returned_for_other_reason: 0,
    returned_without_asks: 0,
    accepted: 0,
    rejected: 0,
    open: 0,
  },
  hits: 0,
  misses: 0,
  false_alarms: 0,
  not_scored: 0,
  clear_hits: 0,
  from_sample: 0,
  accuracy: null,
  agreement_when_clear: null,
  ...fields,
});
/** A process's Check figures, those of its first Check as the totals; none by default. */
export const accuracy = (checks: Accuracy["checks"] = []): Accuracy => ({
  process_id: PROCESS_ID,
  process_name: "Purchase request",
  as_of: "2026-10-01T09:00:00.000Z",
  totals: checks[0]?.figures ?? tally(),
  checks,
});
type Measures = Health["totals"]["measures"];
/** A process's measures with nothing judged, or with `fields`. */
const measures = (fields: Partial<Measures> = {}): Measures => ({
  judgements: 0,
  hours_to_decide: { median: null, p90: null },
  cases_judged: 0,
  cases_returned: 0,
  returned_share: null,
  naming_evidence: 0,
  opened_evidence: 0,
  opened_evidence_share: null,
  citing_page: 0,
  drafts: {
    sent_as_is: 0,
    edited: 0,
    discarded: 0,
    hours_to_resolve: { median: null, p90: null },
  },
  ...fields,
});
/** A process's health, with no case by default, and what changed in the four weeks before its `as_of`. */
export const health = (
  totals: Partial<Health["totals"]> = {},
  changed: { before?: Partial<Measures>; after?: Partial<Measures> } = {},
): Health => {
  const t = { cases: 0, requirements: [], stages: [], measures: measures(), ...totals };
  const from = "2026-08-06T09:00:00.000Z";
  const since = "2026-09-03T09:00:00.000Z";
  const to = "2026-10-01T09:00:00.000Z";
  return {
    process_id: PROCESS_ID,
    process_name: "Purchase request",
    as_of: to,
    totals: t,
    by_version: [],
    changed: {
      since,
      before: { from, to: since, ...measures(changed.before) },
      after: { from: since, to, ...measures(changed.after) },
    },
    coverage: `Counted over ${t.cases} ${t.cases === 1 ? "case" : "cases"} you can read now, as of 1 October 2026, 09:00:00 UTC. Decisions by people on review and approval requirements.`,
  };
};

/**
 * The writes a story answers, each body kept in `sent` as it is sent, so a play can read what the
 * page asked for; spread before the story's reads in `mockApi`.
 */
export const recorded = (writes: Route[], sent: Record<string, unknown>[]): Route[] =>
  writes.map(
    ([pattern, answer]): Route => [
      pattern,
      (request, body) => {
        sent.push(body);
        return answer(request, body);
      },
    ],
  );

/** One of `people` as `list-members` lists them, an active Member since the fixtures' day. */
export const memberRow = (id: string, who: { id: string; name: string }) => ({
  id,
  actor_id: who.id,
  email: `${who.name.split(" ")[0]?.toLowerCase()}@example.com`,
  display_name: who.name,
  status: "active" as const,
  created_at: "2026-09-20T09:00:00.000Z",
});

/** `get-meta` with the assistant served or not, as a story's query. */
export const assistantMeta = (assistant: boolean) => [
  keys.meta(),
  { features: { assistant }, api_versions: {}, operations: [], toolsets: [], release: "dev" },
];

/** The open menu, wherever its portal drew it. */
export const openMenu = () => within(document.body).findByRole("menu");

/** Waits for the menu and its focus guards to go, as they do once an item is chosen. */
export const menuClosed = () =>
  waitFor(() =>
    expect(document.body.querySelector("[data-base-ui-focus-guard], [role=menu]")).toBeNull(),
  );

/** Waits for a suggestion list and its focus guards to go, as they do once one is chosen. */
export const listboxClosed = () =>
  waitFor(() =>
    expect(document.body.querySelector("[data-base-ui-focus-guard], [role=listbox]")).toBeNull(),
  );

/** No text completion here: an assistant control is not offered at all. */
export const assistantUnavailable = {
  parameters: { queries: [assistantMeta(false)] },
  play: async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    await waitFor(() => expect(canvasElement.querySelector("button")).toBeNull());
  },
};

/**
 * Opens a field's condition editor from the Filter menu, as a person would: the menu, the field
 * typed, its "…" choice; answers the editor's form.
 */
export async function openFieldEditor(
  canvas: ReturnType<typeof within>,
  userEvent: {
    click: (element: Element) => Promise<void>;
    keyboard: (text: string) => Promise<void>;
  },
  name: string,
) {
  await userEvent.click(canvas.getByRole("combobox", { name: "Filter" }));
  const find = await within(document.body).findByRole("combobox", { name: "Filter by" });
  await waitFor(() => expect(find).toHaveFocus());
  await userEvent.keyboard(name);
  await userEvent.click(await screen.findByRole("option", { name: `${name}…` }));
  return within(await screen.findByRole("form", { name: `Filter by ${name}` }));
}

/**
 * A decide Draft on Budget review of the story case, as an outside client or the assistant drafts
 * it: Approve, with its reason; `fields` change any part, its input among them.
 */
export const decideDraft = (
  id: string,
  fields: Partial<DraftDetail> = {},
  version = caseDetail().case.version,
): DraftDetail => ({
  id,
  operation: "decide",
  status: "open",
  confirmation: "Sentinel approve satisfies Budget review.",
  why: ["judgement"],
  drafted_via: "mcp:claude-code",
  drafted_by: "Claude Code",
  edited: false,
  project_id: PROJECT_ID,
  case_id: CASE_ID,
  subject: {
    kind: "case",
    id: CASE_ID,
    label: "Sentinel case",
    project_slug: "purchasing",
    case_number: 1,
    case_title: "Sentinel case",
    requirement_id: "budget",
    requirement_name: "Budget review",
    object_slug: null,
  },
  url: "",
  created_at: "2026-10-14T09:00:00.000Z",
  changes: [],
  audience: [],
  decision: {
    effect: "draft",
    why: ["judgement"],
    rule: { kind: "builtin", layer: "builtin", id: "judgement", version: 1, effect: "draft" },
    matched: [],
  },
  base_version: version,
  case_version: version,
  stale_changes: null,
  input: {
    project_id: PROJECT_ID,
    case_id: CASE_ID,
    requirement_id: "budget",
    outcome: "Approve",
    rationale: "Within budget.",
  },
  amended_input: null,
  fields: [],
  provenance: [{ field: "rationale", spans: [{ start: 0, end: 14, by: "model" }] }],
  discard_reason: null,
  resolved_at: null,
  result: null,
  ...fields,
});

/** A decision as a requirement's column holds it, at most 28 rem wide, for the decision's stories. */
export const narrowDecision = (Story: ComponentType) =>
  createElement("div", { className: "max-w-md p-4" }, createElement(Story));

/**
 * Pins the clock a story's components read (`Date.now` and a bare `new Date()`) at `iso`, so a
 * story about a time to come never passes its own date; returns the cleanup a `beforeEach` returns.
 */
export function pinClock(iso: string) {
  const RealDate = Date;
  const at = RealDate.parse(iso);
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<typeof Date> | []) {
      if (args.length === 0) super(at);
      else super(...(args as ConstructorParameters<typeof Date>));
    }
    static override now() {
      return at;
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
  return () => {
    globalThis.Date = RealDate;
  };
}

/** `set-fact` refusing the Category typed at its field, its dry run passing (D-7). */
export const categoryRefused = () =>
  mockApi([
    [
      /POST .*\/set-fact\?dry_run=true$/,
      () => json(200, preview("Sentinel changing Category reopens nothing.")),
    ],
    [
      /POST .*\/set-fact$/,
      () =>
        json(
          400,
          failure("invalid", "The request is not valid.", {
            issues: [{ path: ["value"], message: "Sentinel choose a category in use." }],
          }),
        ),
    ],
  ]);

/**
 * Under `categoryRefused`: Category changed to Furniture in `form`, sent by `send`, shows the
 * refusal at its field, which clears as the value changes again.
 */
export async function refusedCategoryClears(
  form: { findByText: typeof screen.findByText },
  field: HTMLElement,
  send: () => Promise<void>,
) {
  await userEvent.clear(field);
  await userEvent.type(field, "Furniture");
  await expect(await form.findByText("Sentinel changing Category reopens nothing.")).toBeVisible();
  await send();
  await waitFor(() =>
    expect(field).toHaveAccessibleDescription(/Sentinel choose a category in use\./),
  );
  await userEvent.type(field, "s");
  await waitFor(() => expect(field).not.toHaveAttribute("aria-invalid"));
}
