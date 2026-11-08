import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as stored from "@ofrecord/db/schema";
import * as ports from "@ofrecord/ports";
import * as schemas from "@ofrecord/schemas";
import * as context from "@ofrecord/schemas/context";
import { importOnMatch } from "@ofrecord/schemas/contracts/imports";
import { describe, expect, it } from "vitest";
import { builtinRoles } from "./permissions.ts";

/**
 * Closed lists a contract names are copied into packages/schemas, which imports no workspace
 * package. Each copy is bound here to its origin, the column's list in the database schema or the
 * service's own rules, by one test each; a list packages/schemas owns is named below with its
 * reason. A scan of packages/schemas finds every exported list, so a new one is bound or named.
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
  actorKinds: same(schemas.actorKinds, stored.actorKinds),
  assignmentStatuses: same(schemas.assignmentStatuses, stored.assignmentStatuses),
  attributeOwnerKinds: same(schemas.attributeOwnerKinds, stored.attributeOwnerKinds),
  // The column's order fixes its check constraint; the contract's is the picker's. The service's
  // type rules and schemas' value checks are keyed by the contract's type (satisfies), so the
  // compiler holds them to it.
  attributeTypeNames: () =>
    expect([...schemas.attributeTypeNames].sort()).toEqual([...stored.attributeTypes].sort()),
  auditPackageFormats: same(schemas.auditPackageFormats, stored.auditPackageFormats),
  auditPackageStatuses: same(schemas.auditPackageStatuses, stored.auditPackageStatuses),
  exportKinds: same(schemas.exportKinds, stored.exportKinds),
  // The kinds a person exports from a list they read, which policies.ts's LIST_EXPORT names.
  listExportKinds: within(schemas.listExportKinds, stored.exportKinds),
  exportStatuses: same(schemas.exportStatuses, stored.exportStatuses),
  // What an import's row matched by name does (records-lists RL-5c), the column's check.
  importOnMatch: same(importOnMatch, stored.importOnMatch),
  chatIdentityBases: same(schemas.chatIdentityBases, stored.chatIdentityBases),
  identificationMethods: same(schemas.identificationMethods, stored.identificationMethods),
  signInFactors: same(schemas.signInFactors, stored.signInFactors),
  emailAddressStates: same(schemas.emailAddressStates, stored.emailAddressStates),
  openChannels: same(schemas.openChannels, stored.openChannels),
  noticeChannels: same(schemas.noticeChannels, stored.noticeChannels),
  chatPlatforms: same(schemas.chatPlatforms, stored.chatPlatforms),
  checkRunAttachments: same(schemas.checkRunAttachments, stored.checkRunAttachments),
  checkRunMoments: same(schemas.checkRunMoments, stored.checkRunMoments),
  checkRunResults: same(schemas.checkRunResults, stored.checkRunResults),
  checkSettings: same(schemas.checkSettings, stored.checkSettings),
  checkUnavailableReasons: same(schemas.checkUnavailableReasons, stored.checkUnavailableReasons),
  checksCeilings: same(schemas.checksCeilings, stored.checksCeilings),
  holidaySets: same(schemas.holidaySets, stored.holidaySets),
  homeViews: same(schemas.homeViews, stored.homeViews),
  timeFormats: same(schemas.timeFormats, stored.timeFormats),
  themes: same(schemas.themes, stored.themes),
  meetingSources: same(schemas.meetingSources, stored.meetingSources),
  platformStates: same(schemas.platformStates, stored.platformStates),
  calendarProviders: same(schemas.calendarProviders, stored.calendarProviders),
  captureStates: same(schemas.captureStates, stored.captureStates),
  attendeeKinds: same(schemas.attendeeKinds, stored.attendeeKinds),
  consentEventKinds: same(schemas.consentEventKinds, stored.consentEventKinds),
  // The transcription port's own copy, which adapters write segments with, is the same list.
  speakerSources: () => {
    same(schemas.speakerSources, stored.speakerSources)();
    same(ports.speakerSources, stored.speakerSources)();
  },
  meetingCaptureSettings: same(schemas.meetingCaptureSettings, stored.meetingCaptureSettings),
  meetingAiSettings: same(schemas.meetingAiSettings, stored.meetingAiSettings),
  meetingAcknowledgements: same(schemas.meetingAcknowledgements, stored.meetingAcknowledgements),
  viewTabSources: same(schemas.viewTabSources, stored.viewTabSources),
  // Context items (wave 6, slice K1), each the column's list.
  contextSources: same(context.contextSources, stored.contextSources),
  contextKinds: () => {
    same(context.contextKinds, stored.contextKinds)();
    // The port's candidate kinds, typed apart since ports imports no workspace package.
    const kinds: readonly ports.ContextCandidateKind[] = context.contextKinds;
    expect(kinds).toHaveLength(stored.contextKinds.length);
  },
  contextLinkModes: same(context.contextLinkModes, stored.contextLinkModes),
  contextVisibilities: same(context.contextVisibilities, stored.contextVisibilities),
  enforcements: same(schemas.enforcements, stored.enforcements),
  evidenceKinds: same(schemas.evidenceKinds, stored.evidenceKinds),
  typeSources: same(schemas.typeSources, stored.typeSources),
  uploadPurposes: same(schemas.uploadPurposes, stored.uploadPurposes),
  finalStates: same(schemas.finalStates, stored.finalStates),
  historyCommands: same(schemas.historyCommands, stored.commands),
  memberStatuses: same(schemas.memberStatuses, stored.memberStatuses),
  notificationModes: same(schemas.notificationModes, stored.notificationModes),
  heldNoticeKinds: same(schemas.heldNoticeKinds, stored.heldNoticeKinds),
  // Every kind but the summary itself, a reminder a person set, told in the Inbox alone
  // (`inbox_only`, wave 7), and an outside participant's receipt and result, which no Member's
  // setting governs (wave 7, outside O21), is held or sent at once, never both.
  atOnceNoticeKinds: () => {
    within(schemas.atOnceNoticeKinds, stored.notificationKinds)();
    expect(
      [
        ...schemas.atOnceNoticeKinds,
        ...schemas.heldNoticeKinds,
        "digest",
        "self_reminder",
        "received",
        "accepted",
      ].sort(),
    ).toEqual([...stored.notificationKinds].sort());
  },
  outcomeEffects: same(schemas.outcomeEffects, stored.outcomeEffects),
  // The Admin Role holds every permission (docs/tenancy-and-authorization.md, Roles).
  permissionNames: same(schemas.permissionNames, builtinRoles.Admin),
  // What an administrator switches on a role is among the permissions (owner, 27 October).
  switchablePermissions: within(schemas.switchablePermissions, schemas.permissionNames),
  renditionKinds: same(schemas.renditionKinds, stored.renditionKinds),
  requirementKinds: same(schemas.requirementKinds, stored.requirementKinds),
  delegableKinds: same(schemas.delegableKinds, stored.delegableKinds),
  // The judgements, a review and an approval, among the kinds a column holds.
  judgementKinds: () => {
    same(schemas.judgementKinds, ["review", "approval"])();
    within(schemas.judgementKinds, stored.requirementKinds)();
  },
  // The attribute types a date literal and a boolean literal are compared with.
  dateAttributeTypes: () => {
    same(schemas.dateAttributeTypes, ["date", "timestamp"])();
    within(schemas.dateAttributeTypes, stored.attributeTypes)();
  },
  booleanAttributeTypes: () => {
    same(schemas.booleanAttributeTypes, ["checkbox"])();
    within(schemas.booleanAttributeTypes, stored.attributeTypes)();
  },
  requirementOrigins: same(schemas.requirementOrigins, stored.requirementOrigins),
  // The column stores `blocked` and `ended` as `open` and `needs_reconfirmation` as `satisfied`
  // (the engine's `storedStatus`), so it holds the evaluation's statuses less those three.
  requirementStatuses: same(
    schemas.requirementStatuses.filter(
      (s) => s !== "blocked" && s !== "ended" && s !== "needs_reconfirmation",
    ),
    stored.requirementStatuses,
  ),
  versionStatuses: same(schemas.versionStatuses, stored.documentVersionStatuses),
  // `stale` is derived on every read from the Case's version, never stored (ADR 0013, section 4).
  draftStatuses: () => {
    within(stored.draftStatuses, schemas.draftStatuses)();
    expect(schemas.draftStatuses.filter((s) => s !== "stale")).toEqual([...stored.draftStatuses]);
  },
  permissionEffects: same(schemas.permissionEffects, stored.permissionEffects),
  ruleLayers: same(schemas.ruleLayers, stored.ruleLayers),
  channelModes: same(schemas.channelModes, stored.channelModes),
  channelKinds: same(schemas.channelKinds, stored.channelKinds),
  // The case and record Views' targets; the database also holds the audit log's, which its own
  // operations name (owner, 22 October).
  viewTargets: () => {
    expect([...schemas.viewTargets, "audit_events"]).toEqual([...stored.viewTargets]);
  },
  pageKinds: same(schemas.pageKinds, stored.pageKinds),
  referenceSourceKinds: same(schemas.referenceSourceKinds, stored.referenceSourceKinds),
  referenceTargetKinds: same(schemas.referenceTargetKinds, stored.referenceTargetKinds),
  queryRunReasons: same(schemas.queryRunReasons, stored.queryRunReasons),
  retentionClasses: same(schemas.retentionClasses, stored.retentionClasses),
  legalHoldKinds: same(schemas.legalHoldKinds, stored.legalHoldKinds),
  heldMaterialKinds: same(schemas.heldMaterialKinds, stored.heldMaterialKinds),
  disposalKinds: same(schemas.disposalKinds, stored.disposalKinds),
};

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
    "The layers a decision names its rule by: the built-in rule set, then ruleLayers, which is bound; stored inside a Draft's decision and the audit log as JSON the service alone writes.",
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
    "The notice kinds list-inbox lists and filters by; a subset of the stored kinds, which heldNoticeKinds and atOnceNoticeKinds bind.",
  caseGroups: "How list-cases groups its rows; a View stores it as JSON under its own schema.",
  caseSorts: "The orders list-cases offers; a View stores one as JSON under its own schema.",
  caseStates: "finalStates, which is bound, with active first.",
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
  milestoneFinals: "Part of the Process definition; finalStates, which is bound, holds each.",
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
  querySubjects: "What a case query chooses; a View's target is bound, and nothing else stores it.",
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
  submissionOutcomes:
    "What get-check-accuracy derives on read from the history; nothing stores them.",
};

describe("contract lists", () => {
  it.each(Object.keys(bindings).sort())("bind %s to its origin", (name) => {
    bindings[name]?.();
  });

  it("bind or name every closed list packages/schemas exports", () => {
    // An exported tuple of strings: `export const x = ["a", ...] as const`.
    const lists = sources(join(import.meta.dirname, "../../schemas/src")).flatMap((path) =>
      [...readFileSync(path, "utf8").matchAll(/export const (\w+)\s*=\s*\[([^\]]*)\]\s*as const/g)]
        .filter((m) => /"[^"]*"/.test(m[2] ?? ""))
        .map((m) => m[1] ?? ""),
    );
    expect(lists.length).toBeGreaterThan(20);
    const unaccounted = lists.filter((name) => !(name in bindings) && !(name in schemasOwned));
    expect(unaccounted).toEqual([]);
    // Every name listed here is still exported, so neither list outlives its list.
    expect(
      [...Object.keys(bindings), ...Object.keys(schemasOwned)].filter((n) => !lists.includes(n)),
    ).toEqual([]);
  });
});
