import type {
  CaseDetail,
  Evaluation,
  EvidenceItem,
  HistoryEntryPublic,
  RequirementEvaluation,
} from "@ofrecord/schemas";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import type { Session } from "@/lib/session";
import { actorDirectory } from "@/lib/tables";
import { caseDetail, json, noDifference } from "./fixtures";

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

const directory: Output<"list-actors"> = {
  items: Object.values(people).map((p) => ({
    id: p.id,
    kind: "member" as const,
    display_name: p.name,
    disabled_at: null,
  })),
  next_cursor: null,
};

export const CASE_ID = "0190a000-0000-7000-8000-000000000001";
export const PROJECT_ID = "0190a000-0000-7000-8000-0000000000aa";

/** Who reads the page, Ada Approver unless a story says otherwise. */
export function session(reader: { id: string; name: string } = people.ada): Session {
  return {
    actor: { id: reader.id, kind: "member", display_name: reader.name },
    organization: { id: "0190a000-0000-7000-8000-0000000000ff", name: "Example", slug: "example" },
    member: { id: "0190a000-0000-7000-8000-0000000000dd", email: "approver@example.com" },
    channel: "web",
    permissions: { organization: [], projects: { [PROJECT_ID]: ["project.read"] } },
  };
}

/** The reads every case story seeds: the Actor directory, so names resolve, and the reader. */
export const caseQueries = (reader?: { id: string; name: string }) =>
  [
    [actorDirectory.queryKey, directory],
    [keys.session(), session(reader)],
  ] as const;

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
    evidence: { needs: [], missing: [], stale: [], superseded: [] },
    outcomes: [{ name: "Approve", effect: "satisfies", rationaleRequired: false }],
    reasonHelp: `Sentinel ${name} reason help.`,
    explanation: `Sentinel ${name} explanation.`,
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
    ...fields,
  };
}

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
        requirement_name_snapshot: "Quote and justification",
        outcome: "Submit",
        actor_id: people.riley.id,
        policy_version_ids: [],
        policy_versions: [],
      }),
    ],
    ...rest,
    evaluation: {
      requirements: [
        requirement({
          id: "documents",
          name: "Quote and justification",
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
    detail: { changes: [] },
    sentence: "Sentinel Rowan Reviewer chose Approve on Budget review.",
    ...fields,
  };
}

/** A command's preview as the server answers `dry_run`, with its confirmation text. */
export function preview(confirmation: string, sentences: string[] = []) {
  const { evaluation } = storyCase();
  return {
    dry_run: true as const,
    before: evaluation,
    after: evaluation,
    difference: { ...noDifference, sentences },
    confirmation,
  };
}

type Handler = (request: Request, body: Record<string, unknown>) => Response | Promise<Response>;

/**
 * Answers the app's API calls for one story: the first handler whose pattern matches the method,
 * path, and query answers, and anything else is not found. Returns the function that restores
 * `fetch`, which a story's `beforeEach` returns.
 */
export function mockApi(handlers: [pattern: RegExp, answer: Handler][]) {
  const original = window.fetch;
  window.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const line = `${request.method} ${url.pathname}${url.search}`;
    const body =
      request.method === "GET" ? {} : ((await request.clone().json()) as Record<string, unknown>);
    const handler = handlers.find(([pattern]) => pattern.test(line));
    return handler
      ? handler[1](request, body)
      : json(404, { error: { code: "not_found", message: "Not found.", request_id: "req-404" } });
  };
  return () => {
    window.fetch = original;
  };
}

/** Each dry run confirms its Outcome in a sentinel of its own. */
export const previews: [RegExp, Handler] = [
  /\?dry_run=true$/,
  (_request, body) =>
    json(200, preview(`Sentinel confirm ${String(body.outcome ?? "reconfirm")}.`)),
];

/** A request that never answers, to hold a control in its pending state. */
export const never = () => new Promise<Response>(() => {});
