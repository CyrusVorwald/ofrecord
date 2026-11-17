/**
 * The closed lists a browser reads as plain data, with no zod: how `list-cases` sorts, groups and
 * filters its rows, what an Attribute or a form field can be, and the channels, permissions,
 * notice kinds, chat platforms and other words the app shows. The contracts build their enums from
 * these, so the two cannot differ.
 */
export const finalStates = ["approved", "closed", "rejected"] as const;
export type FinalState = (typeof finalStates)[number];

/** A Case's state as `list-cases` filters and groups it: still active, or how it ended. */
export const caseStates = ["active", ...finalStates] as const;

/**
 * The orders `list-cases` offers: by creation (the Case number), by last change, by the soonest
 * due time of an open Requirement, or by how long the oldest open Requirement has waited, each
 * Case with none of them last; or by a number, amount, date, or time Attribute that `sort_attribute`
 * names.
 */
export const caseSorts = ["created", "updated", "due", "waiting", "attribute"] as const;
export const sortDirections = ["asc", "desc"] as const;

/**
 * The orders `list-records` offers (wave 7): the order the Records were made, or one Attribute's
 * value, which `sort_attribute` names, a Record with none last; by the Attribute that names each
 * Record, the name each shows.
 */
export const recordSorts = ["created", "updated", "attribute"] as const;

/**
 * How `list-cases` groups its rows, each group contiguous across pages: by Process (its name by
 * code unit, then its id); by final state, active first, then `finalStates` in order; by the first
 * active Stage; by timeliness, overdue first; or by an Attribute that holds one value of a closed
 * set (a choice, yes or no, a Record, or a person), in its options' order, which `group_attribute`
 * (or `sub_group_attribute`) names; or by whom it waits on (wave 7, CL-4): each Role, then each
 * person, then no one able to act, a Case in each.
 */
export const caseGroups = [
  "none",
  "process",
  "final_state",
  "stage",
  "timeliness",
  "attribute",
  "waiting_on",
] as const;

/**
 * A Case's timeliness, as the list groups it: by its open Requirement due soonest, at the list's
 * instant (design 3.4), worst first.
 */
export const caseTimeliness = [
  "overdue",
  "due_within_day",
  "due_within_week",
  "not_due",
  "no_due",
] as const;

/**
 * The parts of a case list's row it may show beside the title, each a column a reader turns on or
 * off: the number, the Process, the active Stages, the open Requirements, whom each waits on, when
 * each is due, when the Case started, and its last change; and any Attribute (`attribute:<id>`).
 */
export const caseColumns = [
  "number",
  "process",
  "stage",
  "open_requirements",
  "waiting_on",
  "due",
  "started",
  "updated",
] as const;

/** The pages a View is pinned to as a tab: a Process's, or a Record's (a Party's). */
export const viewTabSources = ["process", "record"] as const;

/** Which finished Cases a list keeps beside the active ones: all, those finished lately, or none. */
export const finishedWindows = ["all", "past_week", "past_month", "none"] as const;

/** What an Attribute belongs to: an Object, or one Process's own facts. */
export const attributeOwnerKinds = ["object", "process"] as const;

/**
 * The Attribute types, in the order a picker offers them. The value checks here and the service's
 * type rules (records/values.ts) are keyed by them, so a type missing from either fails typecheck.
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
export type AttributeTypeName = (typeof attributeTypeNames)[number];

/**
 * Attribute types whose number of values the type says, so none takes Multiple values: Choice,
 * Yes or no, and an address hold one, and Choices several.
 */
export const countedAttributeTypes = ["select", "checkbox", "location", "multi_select"] as const;

/** An address's parts, in the order it is written and its fields show them. */
export const addressParts = ["line1", "line2", "city", "region", "postal_code", "country"] as const;

/** Each address part's name, as its field and an import's column choice say it. */
export const addressPartNames: Record<(typeof addressParts)[number], string> = {
  line1: "Address line 1",
  line2: "Address line 2",
  city: "City",
  region: "State or region",
  postal_code: "Postal code",
  country: "Country",
};

/**
 * The types a Form field takes, each an Attribute type, so an intake answer can seed a Record; a
 * record field takes its Object from the Attribute it saves to.
 */
export const formFieldTypes = [
  "text",
  "number",
  "currency",
  "date",
  "timestamp",
  "checkbox",
  "select",
  "multi_select",
  "email",
  "phone",
  "record_reference",
] as const;
/** Attribute types that hold numbers; ordered comparisons apply to these only (DECISIONS.md). */
export const numericAttributeTypes = ["number", "currency", "rating"] as const;
/** Attribute types that hold a day or an instant; a date literal is compared with these only. */
export const dateAttributeTypes = [
  "date",
  "timestamp",
] as const satisfies readonly AttributeTypeName[];
/** Attribute types that hold true or false; a boolean literal is compared with these only. */
export const booleanAttributeTypes = ["checkbox"] as const satisfies readonly AttributeTypeName[];

/** What a Requirement asks for: a review, an approval, a submission, or an acknowledgement. */
export const requirementKinds = ["review", "approval", "submission", "acknowledgement"] as const;
export type RequirementKind = (typeof requirementKinds)[number];
/**
 * The kinds that are a person's judgement: only a person decides them, separation of duties and
 * a missing deadline are findings on them, and drafting one is held at the highest tier.
 */
export const judgementKinds = ["review", "approval"] as const satisfies readonly RequirementKind[];
export type JudgementKind = (typeof judgementKinds)[number];
/** Whether a Requirement of `kind` is a judgement; callers holding a stored kind pass it as text. */
export const isJudgement = (kind: string): kind is JudgementKind =>
  (judgementKinds as readonly string[]).includes(kind);

/** An Assignment's standing: open until its Requirement is decided, no longer needed, or cancelled. */
export const assignmentStatuses = ["open", "completed", "no_longer_needed", "cancelled"] as const;

/**
 * Where a change came from: the web app, an emailed link, the API, the System, an import, a
 * Check's Decision (A), the FAC, for a Fact the single audit watch set (2), or a button on an
 * approval card in Teams or Slack (ADR 0014), or the in-app assistant acting as the person who asked
 * (ADR 0013, section 2; wave 6); a call through MCP records `mcp:<client>`, and an App acting
 * through its Installation `app:<slug>`, beside these (history.ts, `Channel`).
 */
export const channels = [
  "web",
  "assistant",
  "email",
  "api",
  "system",
  "import",
  "check",
  "fac",
  "teams",
  "slack",
] as const;

/**
 * Where a person first opened an Assignment or an Evidence Version (docs/audit-package.md,
 * Certificate): the web app, the emailed page (an External Participant's included), or the web app
 * opened from an approval card's link in Teams or Slack, or from OfRecord's tab in Teams.
 */
export const openChannels = ["web", "email", "teams", "slack"] as const;
export type OpenChannel = (typeof openChannels)[number];

/**
 * How an Assignment's notice went out: by email, or in Teams or Slack (ADR 0014): an approval card,
 * or in a boundary's Teams, an activity feed notification that opens OfRecord's tab.
 */
export const noticeChannels = ["email", "teams", "slack"] as const;

/**
 * How the person who recorded a Decision was identified (docs/security.md, Identification at
 * decision): signed in to the web app through the Organization's identity provider; an emailed
 * single-use link; an emailed link that also needed their own sign-in; an External Participant's
 * link, alone or with an access code; a Teams or Slack account connected through OfRecord's sign-in; a Teams account of the Entra tenant
 * the Organization signs in with; an API token; a Check (A); or the System.
 */
export const identificationMethods = [
  "signed_in",
  "email_link",
  "email_link_signed_in",
  "participant_link",
  /** An External Participant's link and the access code the asker gave them another way (wave 7). */
  "participant_link_code",
  "chat_connected",
  "chat_same_tenant",
  "api_token",
  "check",
  "system",
  /** A Decision an Agent OfRecord runs records as its own Actor (ADR 0017, section 7). */
  "agent",
  /** A Decision an App records through its Installation's credential (ADR 0014, section 1). */
  "app",
] as const;
export type IdentificationMethod = (typeof identificationMethods)[number];

/**
 * What a sign-in's methods (`amr`) and class (`acr`) make of it: more than one factor, or one
 * (docs/security.md, Identification at decision).
 */
export const signInFactors = ["multi", "single"] as const;
export type SignInFactors = (typeof signInFactors)[number];

/** Where an External Participant's access code stands on a case (wave 7). */
export const accessCodeStates = ["unset", "set", "locked"] as const;

/** Why mail to an address is failing, as the provider last reported (wave 5). */
export const emailAddressStates = ["bounced", "blocked", "complained"] as const;

/** The chat platforms an approval card is drawn on (ADR 0014). */
export const chatPlatforms = ["teams", "slack"] as const;
export type ChatPlatform = (typeof chatPlatforms)[number];
/** A chat platform's name in a sentence: "Connect your Teams account". */
export const chatPlatformNames: Record<ChatPlatform, string> = { teams: "Teams", slack: "Slack" };
/** A chat platform's full name, where it stands alone, as in Settings' list of accounts. */
export const chatPlatformLongNames: Record<ChatPlatform, string> = {
  teams: "Microsoft Teams",
  slack: "Slack",
};
/** Whether a string, such as a Decision's channel, names a chat platform. */
export const isChatPlatform = (value: string): value is ChatPlatform =>
  (chatPlatforms as readonly string[]).includes(value);

/**
 * How a chat identity was established (ADR 0014, Who is signed in): connected once through
 * OfRecord's sign-in, which counts as an emailed link does, or the same Entra tenant and object the
 * person signed in to OfRecord with, which counts as signed in.
 */
export const chatIdentityBases = ["connected", "entra_same_tenant"] as const;
export type ChatIdentityBasis = (typeof chatIdentityBases)[number];

/**
 * The permissions a Role grants (docs/tenancy-and-authorization.md, Permissions and
 * Roles), as the Admin Role
 * holds them; every contract names its permissions from these.
 */
export const permissionNames = [
  "org.manage",
  "org.members.manage",
  "org.definitions.manage",
  "org.audit.read",
  "org.records.manage",
  "project.manage",
  "project.definitions.manage",
  "project.read",
  "project.cases.read_all",
  "project.write",
  "project.assignments.complete",
  "project.assignments.manage",
  "project.route",
  "project.waive",
  "project.audit_package.generate",
  "project.override",
  "project.export",
] as const;
export type PermissionName = (typeof permissionNames)[number];

/** Where a delegation stands now (2): not yet started, in force, past its end, or revoked. */
export const delegationStandings = ["scheduled", "in_force", "ended", "revoked"] as const;
/** The Requirement kinds a delegation may name (2): an acknowledgement is personal and stays so. */
export const delegableKinds = ["review", "approval", "submission"] as const;

/** How a Member hears of one kind of notice: by email at once, in the daily summary, or not at all. */
export const notificationModes = ["immediate", "daily", "off"] as const;
export type NotificationMode = (typeof notificationModes)[number];
/**
 * Every kind of notice a `notifications` row stores: those held or sent at once below, the daily
 * summary, and the kinds told some other way, each in the order the column was written.
 */
export const notificationKinds = [
  "assigned",
  "reassigned",
  "returned",
  "overdue",
  "resent",
  "job_failed",
  "invited",
  "mentioned",
  "replied",
  "checks_ceiling_raised",
  "digest",
  "decided",
  "commented",
  "reminder",
  "due_soon",
  "meeting_invited",
  /** A Case newly matching a View the recipient subscribes to (wave 6). */
  "view_matched",
  /** An open requirement no one is able to act on, told to who manages assignments (wave 7). */
  "no_one_able",
  /** An export its requester asked for is ready to download (wave 7, SET-X6). */
  "export_ready",
  /** An import its importer applied in the background is done, or could not be (R2-S4). */
  "import_done",
  /** A reminder a Member set about a Case came due, in their Inbox alone (wave 7, IW-7). */
  "self_reminder",
  /** An outside participant's receipt for what they sent, and its acceptance (wave 7, outside O21). */
  "received",
  "accepted",
  /**
   * A delegate told that someone's decisions are theirs while that person is away, and that they
   * are back once it ends early (wave 7, daily walkthrough D-5).
   */
  "delegated",
  "delegation_ended",
] as const;
export type NotificationKind = (typeof notificationKinds)[number];
/**
 * The kinds of notice a Member may hold for the daily summary or turn off, as Linear and GitHub let a
 * person choose for mentions, replies, and the activity on what they follow (docs/api-surface.md,
 * Notices): a mention, a reply, a decision or a comment on a case they follow, a raised check
 * ceiling, and a case newly matching a View they subscribe to, in the order the settings list them.
 */
export const heldNoticeKinds = [
  "mentioned",
  "replied",
  "decided",
  "commented",
  "checks_ceiling_raised",
  "view_matched",
] as const satisfies readonly NotificationKind[];
export type HeldNoticeKind = (typeof heldNoticeKinds)[number];
/**
 * The kinds always sent at once, which no setting holds: each asks for work or carries what the
 * person needs to act now, an emailed link to decide among them (principle 5).
 */
export const atOnceNoticeKinds = [
  "assigned",
  "reassigned",
  "returned",
  "overdue",
  "reminder",
  "due_soon",
  "resent",
  "invited",
  "job_failed",
  "meeting_invited",
  /** An open requirement no one is able to act on, told to who manages assignments (wave 7). */
  "no_one_able",
  /** An export the person asked for is ready to download (wave 7, SET-X6). */
  "export_ready",
  /** An import the person applied in the background is done, or could not be (records-lists R2-S4). */
  "import_done",
  /**
   * Someone's decisions are the person's while they are away, and back with them once it ends
   * early: it hands over authority, so it is never held (wave 7, daily walkthrough D-5).
   */
  "delegated",
  "delegation_ended",
] as const satisfies readonly NotificationKind[];
export type AtOnceNoticeKind = (typeof atOnceNoticeKinds)[number];
/**
 * The kinds of notice the inbox lists (ADR 0012): what asks the reader to act, what was said to
 * them or on a case they follow, a decision on one, and a failure or a change only they can act
 * on. An emailed link resent, an invitation, and the daily summary are email mechanics and never
 * appear there.
 */
export const inboxNoticeKinds = [
  "assigned",
  "reassigned",
  "returned",
  "overdue",
  "reminder",
  "due_soon",
  "mentioned",
  "replied",
  "commented",
  "decided",
  "job_failed",
  /** An export the reader asked for is ready to download (wave 7, RL-1). */
  "export_ready",
  /** An import the reader applied in the background is done, or could not be (R2-S4). */
  "import_done",
  "checks_ceiling_raised",
  "view_matched",
  "no_one_able",
  /** A reminder the reader set about a case came due (wave 7, IW-7). */
  "self_reminder",
  /** Someone's decisions are the reader's while they are away, and back with them (D-5). */
  "delegated",
  "delegation_ended",
] as const satisfies readonly NotificationKind[];
export type InboxNoticeKind = (typeof inboxNoticeKinds)[number];
/**
 * The orders `list-assignments` offers: by creation; by deadline, those without one last; or by
 * when each opened (`since`), the longest waiting first unless `direction` is `desc`.
 */
export const assignmentSorts = ["created", "due", "opened"] as const;
/**
 * The deadline groups `list-assignments` filters by, as the row's `overdue` and `due_soon` say:
 * past its deadline, due within 48 hours, or neither.
 */
export const assignmentDueGroups = ["overdue", "due_soon", "later"] as const;
export type AssignmentDueGroup = (typeof assignmentDueGroups)[number];
/**
 * Whose an assignment is, which `list-assignments` filters by (wave 7, IW-4): one that names a
 * person, the reader or someone whose delegation to them is in force (`named`), or one waiting on a
 * role's pool that no one took (`shared`).
 */
export const assignmentWhose = ["named", "shared"] as const;
export type AssignmentWhose = (typeof assignmentWhose)[number];

/**
 * A Check's setting as the ceiling caps it, lowest first (docs/assisted-submission.md, The dial and
 * the ceiling): the setting in force is the lowest of the values in this order.
 */
export const checksCeilings = ["off", "advise", "require", "decide"] as const;
export type ChecksCeiling = (typeof checksCeilings)[number];

/**
 * Where a Member lands on opening OfRecord (wave 7, OWN-1): the Inbox, My work, a Project's cases,
 * or a saved case View, the last two naming which.
 */
export const homeViews = ["inbox", "work", "project", "view"] as const;
export type HomeViewKind = (typeof homeViews)[number];
/** How a Member reads times: "14:05" or "2:05 pm" (wave 7, daily walkthrough D-14). */
export const timeFormats = ["24h", "12h"] as const;
export type TimeFormat = (typeof timeFormats)[number];
/** A Member's theme: as their system says, or always light or dark (owner, 24 October). */
export const themes = ["system", "light", "dark"] as const;
export type Theme = (typeof themes)[number];

/** The holidays an Organization's working calendar skips (docs/process-definition.md, Deadlines). */
export const holidaySets = ["us_federal", "us_federal_dc", "none"] as const;
export type HolidaySet = (typeof holidaySets)[number];

/** How a Check run came out (docs/assisted-submission.md, The run record). */
export const checkRunResults = ["clear", "concern", "unsure", "unavailable"] as const;
export type CheckRunResult = (typeof checkRunResults)[number];
/** Why a run could not run; set exactly when its result is `unavailable`. */
export const checkUnavailableReasons = [
  "timeout",
  "model_error",
  "no_text",
  "input_missing",
  "unsupported",
  "refused",
  /** The provider refused the deployment's key or request; final until an administrator acts. */
  "configuration_error",
] as const;
export type CheckUnavailableReason = (typeof checkUnavailableReasons)[number];
/** What a Check run is attached to, and when it ran. */
export const checkRunAttachments = ["form", "document_type", "requirement", "return_ask"] as const;
export const checkRunMoments = ["filling", "upload", "submit", "return", "decide"] as const;
/**
 * Where an uploaded file's document type came from (wave 7; docs/interaction-standard.md, EF-5):
 * the only type its requirement could take, its file's name, a Check's proposal, or the person's
 * own choice. A proposal the person submitted with keeps its source.
 */
export const typeSources = ["only_type", "file_name", "check", "person"] as const;
export type TypeSource = (typeof typeSources)[number];
/** Why an upload is reserved before a case binds it: `intake`, a file dropped into a new case's form. */
export const uploadPurposes = ["intake"] as const;
/** The most files one new case's form takes, and their bytes in all (the Audit package's own cap). */
export const INTAKE_FILES_MAX = 20;
/** The most a new case's files may hold together (wave 7, the challenge's cap): 256 MB. */
export const INTAKE_FILES_TOTAL_BYTES = 256 * 1024 * 1024;
/** Why a person submits past a held Check (docs/assisted-submission.md, Holding a submission). */
export const checkOverrideReasonKinds = ["check_wrong", "fix_later", "other"] as const;
export type CheckOverrideReasonKind = (typeof checkOverrideReasonKinds)[number];
/** Each reason as offered, and the label of the field for more, on every surface that asks. */
export const checkOverrideReasonLabels: Record<CheckOverrideReasonKind, string> = {
  check_wrong: "The check is wrong",
  fix_later: "Fixing it later",
  other: "Other",
};
export const CHECK_REASON_FIELD_LABEL = "More about the reason";

/**
 * Why a write was held as a Draft (DECISIONS.md, Values the ADRs rely on): the sensitivity finding
 * or tier that drafted an assistant's or an outside client's write (ADR 0013, section 3), or the
 * step that drafted an Agent's act (ADR 0017, section 3).
 */
export const draftReasons = [
  "outside",
  "access",
  "removes",
  "text",
  "irreversible",
  "command",
  "judgement",
  "outside_text_read",
  "envelope",
  "permission",
  "held_outcome",
  "agent_value",
  "pre_act_check",
  "judge_escalated",
  "judge_unavailable",
  "suggestion",
  "lead",
  "follow_up",
] as const;
export type DraftReason = (typeof draftReasons)[number];

/**
 * Why a tier 2 operation is sensitive (2b), as its contract says (ADR 0013, section 3): the reasons
 * a contract may name, a subset of the Draft reasons.
 */
const sensitiveReasons = [
  "outside",
  "access",
  "removes",
  "text",
  "irreversible",
  "lead",
] as const satisfies readonly DraftReason[];
export type SensitiveReason = (typeof sensitiveReasons)[number];

/**
 * Each reason as the one sentence the Draft page shows. Exhaustive with no default, so a reason
 * added to the list cannot fall to another's words; a test holds each sentence to one reason.
 */
export const draftReasonSentences: Record<DraftReason, string> = {
  outside: "It reaches someone outside the organization.",
  access: "It changes who can do what.",
  removes: "It removes something.",
  text: "It carries text the model wrote.",
  irreversible: "It cannot be taken back.",
  command: "A command waits for a person.",
  judgement: "Only a person decides a review or an approval.",
  outside_text_read: "Drafted after reading text from outside your organization.",
  envelope: "The process does not let an agent do this by itself.",
  permission: "A permission rule drafts it.",
  held_outcome: "An agent never chooses this outcome by itself.",
  agent_value: "It rests on a value an agent wrote.",
  pre_act_check: "A check before the act did not pass.",
  judge_escalated: "The judge asked for a person.",
  lead: "It puts something found in another app on the case.",
  judge_unavailable: "The judge could not review it.",
  suggestion: "Someone suggested it to a page you are writing.",
  follow_up: "The assistant proposed it as a follow-up. Nothing happens until you send it.",
};

/**
 * A Draft's standing (DECISIONS.md, Values the ADRs rely on): `stale` is derived on every read,
 * once its Case has passed its base, and never stored.
 */
export const draftStatuses = ["open", "stale", "sent", "discarded", "superseded"] as const;
export type DraftStatus = (typeof draftStatuses)[number];
/** A Draft's standing as `drafts.status` stores it: every one but `stale`, which is never stored. */
export const storedDraftStatuses = ["open", "sent", "discarded", "superseded"] as const;
/** What became of a sent or discarded Draft, as `draft_events` stores it and an Insight segments by. */
export const draftOutcomeKinds = ["sent_as_is", "sent_edited", "discarded"] as const;

/** A permission rule's effect, the strictest winning: deny, then draft, then act (ADR 0013, section 9). */
export const permissionEffects = ["act", "draft", "deny"] as const;
export type PermissionEffect = (typeof permissionEffects)[number];

/** The layers a decision names its rule by; `builtin` is the tiers and their findings. */
export const recordedLayers = ["builtin", "organization", "project", "person"] as const;
export type RecordedLayer = (typeof recordedLayers)[number];
/** The layers a person writes rules and modes at, the managed one first. */
export const ruleLayers = ["organization", "project", "person"] as const;
export type RuleLayer = (typeof ruleLayers)[number];

/** A channel's mode, strictest first (ADR 0013, section 9, Modes). */
export const channelModes = ["read_only", "draft_all", "default"] as const;
export type ChannelMode = (typeof channelModes)[number];
/**
 * What a mode is set for, and what a rule's channel names as a kind: the assistant, MCP clients,
 * REST OAuth clients, or Apps acting through their Installations (ADR 0014, section 1).
 */
export const channelKinds = ["assistant", "mcp", "api", "app"] as const;
export type ChannelKind = (typeof channelKinds)[number];

/**
 * The codes a verification finding carries (docs/process-definition.md, Verification): every code a
 * factory in the engine's findings.ts gives, and the three a Freeze refuses a page with (ADR 0016).
 * Open in responses: a reader takes an unknown code as `unknown`. From the first release, a code is
 * never removed, since stored verification reports are read with this list.
 */
export const findingCodes = [
  "dependency-cycle",
  "unknown-reference",
  "unsatisfiable",
  "never-applies",
  "set-on-case",
  "mandatory-bypass",
  "opens-after-end",
  "no-final",
  "never-satisfies",
  "non-human-judgement",
  "party-attribute-judgement",
  "party-attribute-not-party",
  "party-attribute-verifier",
  "party-attribute-satisfaction",
  "access-code-not-party",
  "completed-by-authored",
  "party-attribute-sign-in",
  "party-attribute-held-check",
  "party-attribute-escalation",
  "party-attribute-fallback",
  "duplicate-document-role",
  "sod-self-reference",
  "sod-unordered",
  "sod-submitter",
  "few-eligible",
  "fallback-unnamed",
  "sod-unverified",
  "milestone-requires-discretionary",
  "plannable-not-discretionary",
  "return-empty",
  "return-self",
  "stage-membership",
  "outline-empty",
  "outline-duplicate-heading",
  "outline-unknown-fact",
  "key-fact-unknown",
  "duplicate-id",
  "condition-missing",
  "condition-unused",
  "test-type-mismatch",
  "rule-conflict",
  "rule-overlap",
  "rule-unreachable",
  "rule-gap",
  "deadline-twice",
  "deadline-empty",
  "opens-after-deadline",
  "reminder-after-deadline",
  "review-without-deadline",
  "escalation-without-deadline",
  "escalation-under-all",
  "escalation-to-same",
  "fallback-under-all",
  "fallback-to-same",
  "fallback-missing",
  "fallback-without-separation",
  "mandatory-holds",
  "applicability-explained",
  "check-decides-judgement",
  "check-decide-misplaced",
  "check-cannot-satisfy",
  "check-unknown-input",
  "check-no-input",
  "check-threshold-range",
  "check-threshold-missing",
  "check-expects-unknown",
  "check-compare-type",
  "check-return-reason",
  "check-never-runs",
  "check-capped",
  "checks-unavailable",
  "check-unsupported-answer",
  "check-weakens-separation",
  "check-unproven",
  "check-setting-raised",
  "check-reads",
  "deadline-fact-type",
  "opens-fact-type",
  "reference-unresolved",
  "quote-changed",
  "quote-missing",
] as const;
export type FindingCode = (typeof findingCodes)[number];

/**
 * What an audit event can be about, its `subject_kind` (wave 7, final review SA-3): one closed
 * list the service writes by and the audit log names each by, so no kind is left unnamed.
 */
export const auditSubjectKinds = [
  "access_code",
  "actor",
  "audit_package",
  "case",
  "chat_card",
  "chat_identity",
  "chat_workspace",
  "context_item",
  "delegation",
  "delivery_failure",
  "draft",
  "export",
  "external_participant",
  "form",
  "installation",
  "job",
  "legal_hold",
  "magic_link",
  "meeting",
  "member",
  "notification",
  "oauth_client",
  "oauth_grant",
  "object",
  "operation",
  "organization",
  "page",
  "permission_mode",
  "permission_rule",
  "policy",
  "process",
  "process_version",
  "project",
  "resource",
  "role",
  "role_grant",
  "session",
  "view",
  "webhook",
] as const;
export type AuditSubjectKind = (typeof auditSubjectKinds)[number];

/** Where a Requirement stands, as the engine's evaluation says it. */
export const requirementStatuses = [
  "not_applicable",
  "blocked",
  "open",
  "satisfied",
  "waived",
  "vetoed",
  "needs_reconfirmation",
  "withdrawn",
  "ended",
] as const;
export type RequirementStatus = (typeof requirementStatuses)[number];
/**
 * Where a Requirement stands as its row stores it: the engine's `storedStatus` keeps `blocked` and
 * `ended` as `open`, and `needs_reconfirmation` as `satisfied`, so the column holds the rest.
 */
export const storedRequirementStatuses = [
  "not_applicable",
  "open",
  "satisfied",
  "waived",
  "vetoed",
  "withdrawn",
] as const;

/** What a Decision's outcome does to its Requirement. */
export const outcomeEffects = [
  "satisfies",
  "returns",
  "rejects",
  "vetoes",
  "satisfies_with_condition",
] as const;
export type OutcomeEffect = (typeof outcomeEffects)[number];

/**
 * The authority a history entry or an action records. The stored values keep both of their forms as
 * written: a permission name for the data commands (`project.write`), and a short form for the rest,
 * naming the permission (`route`, `waive`, `assignments.manage`) or the ground (`eligibility`,
 * `assignee`, `system`), `check` for a Check whose setting in force is `decide` (A), `override`
 * for setting a veto aside (2), and `delegation` for deciding on another Actor's behalf (2).
 */
export const authorities = [
  "eligibility",
  "route",
  "waive",
  "assignments.manage",
  "assignee",
  "project.write",
  /** A remind by whoever started the case, which `project.read` allows (wave 7, CL-3). */
  "project.read",
  "system",
  "check",
  "override",
  "delegation",
] as const;
export type Authority = (typeof authorities)[number];

/** A slug as words, where no list names what it stands for: `claude-code` is "claude code". */
export const slugWords = (slug: string): string => slug.replaceAll("-", " ");

// The closed lists below are those a database column stores and a contract names, held here once
// so packages/db's CHECKs and the contracts read the same list (quality schemas D-6).

/** Who acts, and on what ground (docs/tenancy-and-authorization.md, Actors; docs/case-model.md, Authority). */
export const actorKinds = [
  "member",
  "external_participant",
  "agent",
  "automation",
  "api_token",
  "system",
  /** The Actor every Check of an Organization decides as (A). */
  "check",
  /** An App acting as itself through its Installation (ADR 0014, section 1); one per Installation. */
  "app",
] as const;
export type ActorKind = (typeof actorKinds)[number];
/** A Member's standing: invited until first sign-in, active, or removed. */
export const memberStatuses = ["invited", "active", "removed"] as const;
/** How a join domain was verified: by an administrator's own address there, or by a DNS record. */
export const joinMethods = ["address", "dns"] as const;

/** Meetings' values (ADR 0018; DECISIONS.md, Values the ADRs rely on, ADR 0018 group). */
export const meetingSources = ["ofrecord", "teams", "upload"] as const;
export const captureStates = ["scheduled", "starting", "capturing", "paused", "ended"] as const;
export const attendeeKinds = ["member", "external_participant", "outside"] as const;
export const consentEventKinds = [
  "notice_sent",
  "gate_answered",
  "notice_spoken",
  "notice_repeated",
  "acknowledged",
  "notified_by_announcement",
  "paused",
  "resumed",
  "stopped",
  "objected",
  "speaker_excluded",
  "redacted",
] as const;
export type ConsentEventKind = (typeof consentEventKinds)[number];
export const speakerSources = ["channel", "platform", "confirmed"] as const;
/** Capture: none, typed notes alone, or a transcript; each layer only lowers the one above. */
export const meetingCaptureSettings = ["off", "notes", "transcript"] as const;
export type MeetingCapture = (typeof meetingCaptureSettings)[number];
export const meetingAiSettings = ["off", "on"] as const;
export type MeetingAi = (typeof meetingAiSettings)[number];
export const meetingAcknowledgements = ["announcement", "members_click", "all_explicit"] as const;
export type MeetingAcknowledgement = (typeof meetingAcknowledgements)[number];
/** Where a platform's transcript stands, and the calendars a person may connect (wave 6, slice C). */
export const platformStates = [
  "waiting",
  "fetched",
  "blocked_by_policy",
  "not_transcribed",
] as const;

/** An Audit package's formats, and where its generation stands (docs/audit-package.md). */
export const auditPackageFormats = ["pdf", "json", "csv"] as const;
export type AuditPackageFormat = (typeof auditPackageFormats)[number];
export const auditPackageStatuses = ["queued", "ready", "failed"] as const;
/**
 * What an export holds: the whole organization, the audit log as filtered, or a case list or a
 * records list too long to answer at once (wave 7, RL-1), built in the background as its requester.
 */
export const exportKinds = ["organization", "audit_log", "case_list", "record_list"] as const;
export type ExportKind = (typeof exportKinds)[number];
/** The kinds a person exports from a list they read, which they read and download themselves. */
export const listExportKinds = [
  "case_list",
  "record_list",
] as const satisfies readonly ExportKind[];
/**
 * Where an export stands: asked for, its audit packages being generated, ready to download until it
 * expires, failed with the reason, or expired, when its file is gone.
 */
export const exportStatuses = ["queued", "building", "ready", "failed", "expired"] as const;
export type ExportStatus = (typeof exportStatuses)[number];

/** How strictly a Requirement holds (docs/process-definition.md, Schema). */
export const enforcements = ["mandatory", "standard", "strict"] as const;
export type Enforcement = (typeof enforcements)[number];
/** A Check's setting, as authored and as in force on a run; `off` never runs. */
export const checkSettings = ["advise", "require", "decide"] as const;
/** How a Requirement came to be on a Case: from the definition, added by hand, or by a condition. */
export const requirementOrigins = ["definition", "added", "condition"] as const;
/** What a piece of Evidence is: a document, or a Form's response. */
export const evidenceKinds = ["document", "form_response"] as const;
export type EvidenceKind = (typeof evidenceKinds)[number];
/**
 * `case_history.command`: the registry's command names spelled with underscores (docs/data-model.md),
 * including the Phase 2 ones the table already accepts.
 */
export const historyCommands = [
  "start_case",
  "decide",
  "reconfirm",
  "add_evidence",
  "set_fact",
  "reevaluate",
  "add_requirement",
  "remove_requirement",
  "waive_requirement",
  "override_veto",
  "reassign",
  "reopen_requirement",
  "close_case",
  "reopen_case",
  "migrate_case",
  "remind",
] as const;
export type HistoryCommand = (typeof historyCommands)[number];

/** How far a Version has moved through processing (docs/documents.md, Processing). */
export const versionStatuses = ["received", "processed", "ready", "failed"] as const;
/**
 * The derived forms of a Version (docs/documents.md, Renditions), as the renditions table stores
 * them.
 */
export const renditionKinds = [
  "text",
  "pdf",
  "thumbnail",
  "accessible",
  "embedding",
  "summary",
] as const;
/** An import's standing: mapped and planned; applied, and open to an Undo; or undone. */
export const importStatuses = ["draft", "applied", "undone"] as const;
/**
 * What a row does whose name matches a record already there, when no unique attribute is mapped
 * (records-lists RL-5c): left out (the default), made to update that record, or made anyway.
 */
export const importOnMatch = ["skip", "update", "create"] as const;
/** Why a run was kept: a number left the screen (owner, 2026-10-15). */
export const queryRunReasons = ["kept", "copied", "exported", "cited", "agent"] as const;

/**
 * Every class, in the order the product lists them. `case_file` is the Case's own record: minutes,
 * an added transcript, a frozen page, attached context. `lead` is a search result, never stored.
 */
export const retentionClasses = [
  "case_file",
  "intermediary_transcript",
  "personal_notes",
  "brief",
  "page_revision",
  "context_item",
  "lead",
] as const;
export type RetentionClass = (typeof retentionClasses)[number];
/** A hold for litigation, an audit, or an investigation, or for a pending records request. */
export const legalHoldKinds = ["litigation", "records_request"] as const;
/**
 * What a hold covers and an export reads, by kind. `held_copy` is earlier words a hold kept when
 * their writer or their app changed them.
 */
export const heldMaterialKinds = [
  "transcript_segment",
  "personal_notes",
  "unsent_text",
  "context_item",
  "page_revision",
  "held_copy",
] as const;
export type HeldMaterialKind = (typeof heldMaterialKinds)[number];
/** What the disposal job removes, by the kind its record names. */
export const disposalKinds = ["transcript_segments", "personal_notes"] as const;

/** A webhook's standing: on, or off for one of `webhookDisabledReasons`. */
export const webhookStatuses = ["active", "disabled"] as const;
/**
 * Why a webhook is off: its owner turned it off, its deliveries failed for three days, its receiver
 * answered 410 Gone (Standard Webhooks), or its owner was removed from the Organization. An open
 * response enum (`x-ofrecord-open-enum`), so a reason added later is an addition.
 */
export const webhookDisabledReasons = [
  "by_owner",
  "failing",
  "receiver_gone",
  "owner_removed",
] as const;
/** A delivery's standing, which a webhook's last delivery and the delivery log answer. */
export const deliveryStatuses = ["pending", "delivered", "failed", "cancelled"] as const;
/**
 * Why a case callback's wait ended: the case ended, it was cancelled, it expired, the receiver
 * ended it, or the app was uninstalled.
 */
export const callbackEndReasons = [
  "case_ended",
  "cancelled",
  "expired",
  "receiver_ended",
  "uninstalled",
] as const;

/** What an allowed OAuth client may do: read, or read and write. */
export const oauthClientAccess = ["read", "write"] as const;
/** How the client names itself: a metadata document at its https address, or a registration. */
export const oauthClientKinds = ["metadata_document", "registered"] as const;

/** Who spoke in an assistant conversation: the person, or the assistant. */
export const turnRoles = ["person", "assistant"] as const;
/**
 * How a turn stands: an answer is `running` from before its first round until it ends `completed`,
 * `stopped`, or `failed`; the person's own turn is `completed`.
 */
export const turnStatuses = ["running", "completed", "stopped", "failed"] as const;
/** Who set a brief off: the person who asked, or a meeting's transcript arriving. */
export const briefTriggers = ["person", "transcript"] as const;

/** What a View may target: Cases, or the Records of one Object (`object_id`). */
export const viewTargets = ["cases", "records"] as const;
/**
 * What a View row may target: the contract's targets, and the audit log's View, which its own
 * operations name (owner, 22 October).
 */
export const storedViewTargets = [...viewTargets, "audit_events"] as const;
