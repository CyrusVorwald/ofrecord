import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as ports from "@ofrecord/ports";
import * as schemas from "@ofrecord/schemas";
import * as context from "@ofrecord/schemas/context";
import { describe, expect, it } from "vitest";
import { builtinRoles } from "./permissions.ts";

/**
 * Closed lists a contract names live in packages/schemas. A database column's list is the contract's
 * own, which packages/db imports from schemas' plain modules (DECISIONS.md, the entry on packages/db
 * reading the closed lists a column stores). What remains to bind here are the copies kept by the
 * service's own rules and by packages/ports, which imports no workspace package, one test each. A
 * scan of packages/schemas finds every exported list, so each new one is bound, stored, or named
 * below with its reason.
 */
/** Every source file under `dir`, tests left out. */
const sources = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
    .map((name) => join(dir, name));

const same = (copy: readonly string[], origin: readonly string[]) => () =>
  expect([...copy]).toEqual([...origin]);

/** A copy that names fewer values than its origin, for the reason given. */
const within = (copy: readonly string[], origin: readonly string[]) => () => {
  for (const value of copy) expect(origin).toContain(value);
};

const bindings: Record<string, () => void> = {
  // The transcription port's own copy, which adapters write segments with, is the same list.
  speakerSources: same(ports.speakerSources, schemas.speakerSources),
  // The port's candidate kinds, typed apart since ports imports no workspace package.
  contextKinds: () => {
    const kinds: readonly ports.ContextCandidateKind[] = context.contextKinds;
    expect(kinds).toHaveLength(context.contextKinds.length);
  },
  // The Admin Role holds every permission (docs/tenancy-and-authorization.md, Roles).
  permissionNames: same(schemas.permissionNames, builtinRoles.Admin),
  // What an administrator switches on a role is among the permissions (owner, 27 October).
  switchablePermissions: within(schemas.switchablePermissions, schemas.permissionNames),
};

/**
 * The lists packages/db imports from schemas for its columns, read from its source: every name in an
 * `import { ... } from "@ofrecord/schemas/<module>"`, over one line or several.
 */
const stored = new Set(
  sources(join(import.meta.dirname, "../../db/src")).flatMap((path) =>
    [
      ...readFileSync(path, "utf8").matchAll(
        /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*"@ofrecord\/schemas\/[\w-]+"/g,
      ),
    ].flatMap((m) =>
      (m[1] ?? "")
        .split(",")
        .map((name) => name.trim().replace(/^type\s+/, ""))
        .filter((name) => name !== ""),
    ),
  ),
);

/** Lists packages/schemas owns, with no copy elsewhere to drift from. */
const schemasOwned: Record<string, string> = {
  draftSpanAuthors:
    "Who wrote a part of a Draft's text, kept in the drafts row's provenance JSON; no column lists it.",
  channels:
    "Where a change came from; every writer takes it typed as Channel (history.ts), so the compiler checks each one, and the columns are free text.",
  inviteOutcomes:
    "What inviting one address of a batch did, answered by invite-members and derived from the member's standing as it is invited; nothing stores it.",
  authorities:
    "Written by the engine and read back as history; the column is free text the engine alone fills.",
  signInProviders:
    "The identity adapters a deployment profile may select, as apps/api's profile file names them; nothing stores one.",
  contextOrigins:
    "Where a row of the Case's context lives, written only by the view case_context in its SQL; no column lists it.",
  captureRuleActions:
    "A capture rule's action, held in the Organization's settings and a Process definition as JSON; no column lists it (ADR 0018).",
  recordedLayers:
    "The layers a decision names its rule by: the built-in rule set, then ruleLayers, which the rules' column stores; stored inside a Draft's decision and the audit log as JSON the service alone writes.",
  draftReasons:
    "Why a write was held, stored in drafts.why and the audit log as text the gateway alone writes from this list (drafts/rules.ts), and a suggestion to a page (pages/suggest.ts).",
  spanAuthors:
    "Who wrote a span of a page, stored inside a revision's spans as JSON the service alone writes from this list (pages/store.ts).",
  addressParts:
    "An address's parts in the order it is written, which the service and the web read; a value stores them as JSON.",
  assignmentSorts: "The orders list-assignments offers; nothing stores them.",
  accessCodeStates:
    "Where a participant's access code stands, read from access_codes' lock and current row (cases/access-codes.ts); no column lists it.",
  auditSubjectKinds:
    "What an audit event is about, stored in audit_events.subject_kind as text the service alone writes, typed as AuditSubjectKind at its one writer (audit/log.ts), so the compiler checks each; the web names each (final review SA-3).",
  apiVersions:
    "The API versions this deployment serves (ADR 0015); the API resolves a request's against it. installations, oauth_clients and webhooks store a pin as text, checked against it when made, not by a constraint, so a release that retires a version keeps the rows.",
  assignmentDueGroups:
    "The deadline groups list-assignments filters by, derived from a deadline on read; nothing stores them.",
  assignmentWhose:
    "Whose an assignment is, which list-assignments filters by, derived from assignee_actor_id on read; nothing stores it.",
  inboxNoticeKinds:
    "The notice kinds list-inbox lists and filters by; a subset of notificationKinds, the stored kinds, which the compiler holds (satisfies).",
  caseGroups: "How list-cases groups its rows; a View stores it as JSON under its own schema.",
  caseSorts: "The orders list-cases offers; a View stores one as JSON under its own schema.",
  caseStates: "finalStates, which a case's column stores, with active first.",
  checkOverrideReasonKinds:
    "Stored inside case_history.check_overrides as JSON the service alone writes, read by StoredCheckOverride.",
  comparisons: "Part of the Process definition, stored as JSON under its own schema.",
  compareOps: "Part of a Check in the Process definition, stored as JSON under its own schema.",
  countedAttributeTypes:
    "The types the service holds to one value or makes several (`holdsOne` and Choices in records), which the web reads to offer Multiple values; nothing stores them.",
  delegationStandings:
    "Where a delegation stands now, which the engine derives on read from its dates; nothing stores it.",
  errorCodes:
    "The codes an error body carries; the service and the API type theirs by it, and nothing stores them.",
  eventTypes:
    "The events the stream announces; the service writes only these and the column is free text it alone fills.",
  builtinViewIds:
    "The built-in case lists a view key names; a reader's view_preferences row stores the key as free text the contract checks.",
  privateEventTypes:
    "The events only the app reads, each one of eventTypes; no webhook is sent one, and nothing stores the list.",
  findingCodes:
    "The codes a verification finding carries; the engine's findings are typed by it, and a stored verification report is read with it, so a shipped code stays.",
  formFieldTypes: "Part of the Form schema, stored as JSON under its own schema.",
  milestoneFinals:
    "Part of the Process definition; finalStates, which a case's column stores, holds each.",
  numericAttributeTypes:
    "The attribute types a comparison may test; the engine and the process editor read this one list.",
  refusalCodes:
    "The codes the engine and the service refuse with; the scan in refusal-codes.test.ts holds each to an operation, and nothing stores them.",
  sortDirections: "The directions a sorted list offers; nothing stores them.",
  recordSorts:
    "The orders list-records offers (wave 7); a Records View stores one as JSON under the case list's schema.",
  caseColumns:
    "The columns a case list shows; a View stores its choice as JSON under its own schema.",
  caseTimeliness:
    "A Case's timeliness as the list groups it, derived on read from due times; nothing stores it.",
  finishedWindows: "Which finished Cases a list keeps; a View stores its choice as JSON.",
  querySubjects:
    "What a case query chooses; a View's target is stored, and nothing else stores it.",
  fieldKinds:
    "What a case query's field holds, derived from an Attribute's type; nothing stores it.",
  queryOperators:
    "A case query's operators; a View stores a filter tree as JSON under its own schema.",
  timelinessValues:
    "A Requirement's timeliness, derived on read at a query's instant; nothing stores it.",
  staleReasons: "What the engine's evidence standing reports; nothing stores them.",
  chartKinds: "What an Insight draws, which its measure fixes; nothing stores it.",
  insightMeasures:
    "An Insight's measures; a View and a reader's preference store one as JSON under InsightSetting, and a query run inside its spec.",
  insightBuckets: "A date slice's buckets; stored only as JSON under InsightSetting.",
  insightDisplays: "Graph, Table, or Number; stored only as JSON under InsightSetting.",
  evidenceStates:
    "Whether a Decision's decider opened the Evidence it names, derived on read from case_opens; nothing stores it.",
  atOnceNoticeKinds:
    "The kinds always sent at once; each is one of notificationKinds, which the compiler holds (satisfies), and lists.test.ts holds it and heldNoticeKinds to make up the stored kinds.",
  judgementKinds:
    "The Requirement kinds that judge, a review and an approval, pinned in lists.test.ts; each is one of requirementKinds, which the compiler holds (satisfies).",
  dateAttributeTypes:
    "The attribute types a date literal is compared with, pinned in lists.test.ts; each is an attribute type, which the compiler holds (satisfies).",
  booleanAttributeTypes:
    "The attribute types a boolean literal is compared with, pinned in lists.test.ts; each is an attribute type, which the compiler holds (satisfies).",
  requirementStatuses:
    "Where a Requirement stands as the engine evaluates it; the column stores storedRequirementStatuses, which lists.test.ts holds to it.",
  draftStatuses:
    "A Draft's standing as the contract answers it; the column stores storedDraftStatuses, which lists.test.ts holds to it.",
  viewTargets:
    "What a View may target in the contract; the column stores storedViewTargets, built from it with the audit log's target added.",
  submissionOutcomes:
    "What get-check-accuracy derives on read from the history; nothing stores them.",
};

describe("contract lists", () => {
  it.each(Object.keys(bindings).sort())("bind %s to its origin", (name) => {
    bindings[name]?.();
  });

  it("bind, store, or name every closed list packages/schemas exports", () => {
    // An exported tuple of strings: `export const x = ["a", ...] as const`.
    const lists = sources(join(import.meta.dirname, "../../schemas/src")).flatMap((path) =>
      [...readFileSync(path, "utf8").matchAll(/export const (\w+)\s*=\s*\[([^\]]*)\]\s*as const/g)]
        .filter((m) => /"[^"]*"/.test(m[2] ?? ""))
        .map((m) => m[1] ?? ""),
    );
    expect(lists.length).toBeGreaterThan(20);
    const unaccounted = lists.filter(
      (name) => !(name in bindings) && !stored.has(name) && !(name in schemasOwned),
    );
    expect(unaccounted).toEqual([]);
    // A list db stores is not named as one schemas owns alone.
    expect(Object.keys(schemasOwned).filter((n) => stored.has(n))).toEqual([]);
    // Every name listed here is still exported, so neither list outlives its list.
    expect(
      [...Object.keys(bindings), ...Object.keys(schemasOwned)].filter((n) => !lists.includes(n)),
    ).toEqual([]);
  });
});
