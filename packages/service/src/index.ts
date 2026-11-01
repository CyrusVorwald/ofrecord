import type { ChatInbound, ChatPlatform, DeliveryReport, IdentityClaims } from "@ofrecord/ports";
import { type Channel, isRowId } from "@ofrecord/schemas";
import { installationOperations } from "./apps/installations.ts";
import {
  isAppToken,
  issueInstallationToken,
  resolveInstallationToken,
  revokeInstallationToken,
} from "./apps/tokens.ts";
import { briefOperations } from "./assistant/brief-operations.ts";
import { assistantOperations } from "./assistant/operations.ts";
import { auditOperations } from "./audit/index.ts";
import { audit } from "./audit/log.ts";
import { auditPackageOperations } from "./audit-package/index.ts";
import { publishedSigningKeys, verifyAuditPackage } from "./audit-package/verify.ts";
import {
  type LinkRejection,
  type LinkUse,
  linkForOpenAssignment,
  markLinkOpened,
  type Resolved,
  type ResolvedLink,
  recordLinkRejection,
  resolveMagicLink,
} from "./auth/magic-links.ts";
import {
  createSession,
  type ResolvedSession,
  recordSignInFailure,
  resolveSession,
  revokeSession,
} from "./auth/sessions.ts";
import {
  type CreateOrganizationInput,
  createMember,
  createOrganization,
  findOrganization,
  type SignedIn,
  signIn,
} from "./bootstrap.ts";
import { commandOperations } from "./cases/command.ts";
import { openOperations } from "./cases/opens.ts";
import { caseReadOperations, caseRowReadOperations } from "./cases/reads.ts";
import { listReturned } from "./cases/returned.ts";
import { startCase } from "./cases/start-case.ts";
import { caseValueCountOperations } from "./cases/value-counts.ts";
import { listWorkSignals } from "./cases/work-signals.ts";
import { confirmConnect, connecting } from "./chat/connect.ts";
import { chatIdentityOperations } from "./chat/identities.ts";
import { afterReply, receiveChat, receiveThenDraw } from "./chat/receive.ts";
import { slackAuthorizeUrl, slackSignedIn } from "./chat/sign-in.ts";
import { signInFromTeamsTab } from "./chat/tab.ts";
import { unfurlLink } from "./chat/unfurl.ts";
import { chatWorkspaceOperations } from "./chat/workspaces.ts";
import { offeredCeiling } from "./checks/ceiling.ts";
import { checkOperations } from "./checks/operations.ts";
import { commentOperations } from "./comments/index.ts";
import { unreadOperations } from "./comments/unread.ts";
import { contextAccountOperations, finishContextAccount } from "./context/accounts.ts";
import { contextOperations } from "./context/operations.ts";
import { searchOperations } from "./context/search.ts";
import { summaryOperations } from "./definitions/summaries.ts";
import { delegationOperations } from "./delegations.ts";
import { documentOperations } from "./documents/operations.ts";
import { boundary } from "./drafts/boundary.ts";
import { draftOperations } from "./drafts/operations.ts";
import { asDrafted, draftCaseStanding, readDraft } from "./drafts/store.ts";
import { accessCodeGate, accessCodeOperations, tryAccessCode } from "./email/access-codes.ts";
import { type EmailEvidenceInput, emailAddEvidence } from "./email/add-evidence.ts";
import { emailCantDo, emailComment, emailStepAside } from "./email/comment.ts";
import { emailEvidenceUrl, emailLanding, emailOpened } from "./email/landing.ts";
import { participantView } from "./email/participant.ts";
import { discardStaged, emailStageFile } from "./email/staged.ts";
import { type EmailSubmitInput, emailSubmit } from "./email/submit.ts";
import { emailRejectedLink, emailUsedLink } from "./email/used-link.ts";
import { notFound } from "./errors.ts";
import { eventFollowers } from "./event-followers.ts";
import { definerOf, eventsAfter, newestEventSequence, resumable } from "./events.ts";
import { listExportOperations } from "./exports/lists.ts";
import { exportOperations } from "./exports/operations.ts";
import { formOperations } from "./forms/index.ts";
import { importOperations } from "./imports/operations.ts";
import { inboxOperations } from "./inbox/index.ts";
import { insightOperations } from "./insights/index.ts";
import { jobKinds } from "./jobs/kinds/index.ts";
import { createWorker, type WorkerOptions } from "./jobs/worker.ts";
import { maintenanceTasks } from "./maintenance.ts";
import { calendarOperations, finishCalendar } from "./meetings/calendar.ts";
import { caseMeetingOperations } from "./meetings/case-meetings.ts";
import { meetingOperations } from "./meetings/operations.ts";
import { createCaptureRelay } from "./meetings/relay.ts";
import { receiveTeamsNotification } from "./meetings/teams.ts";
import { recordDeliveryReports } from "./notifications/delivery.ts";
import { resendMagicLink } from "./notifications/index.ts";
import { preferenceOperations } from "./notifications/preferences.ts";
import { raiseFailedJob } from "./notifications/raise.ts";
import { sendAgainOperations } from "./notifications/send-again.ts";
import { unsubscribe, unsubscribeValid } from "./notifications/unsubscribe.ts";
import { identifyClient, register } from "./oauth/clients.ts";
import {
  allowedClient,
  exchangeCode,
  issueCode,
  refreshTokens,
  resolveAccessToken,
  revokeToken,
} from "./oauth/grants.ts";
import { oauthOperations } from "./oauth/operations.ts";
import { organizationsOf } from "./oauth/organizations.ts";
import { organizationOperations } from "./organization/index.ts";
import { joinableOrganizations, joinByDomain } from "./organization/join.ts";
import { deploymentMeta } from "./organization/meta.ts";
import {
  consentedMicrosoftTenant,
  finishMicrosoftTenant,
} from "./organization/microsoft-tenant.ts";
import { organizationsOfIdentity, signUp, signUpAddress } from "./organization/sign-up.ts";
import type { MemberInput } from "./organization/writes.ts";
import { pageOperations } from "./pages/operations.ts";
import { deniedOperations, permissionOperations } from "./permissions/operations.ts";
import { policyOperations } from "./policies/index.ts";
import { processOperations } from "./processes/index.ts";
import { dataOperations } from "./records/index.ts";
import { recordValueCountOperations } from "./records/value-counts.ts";
import type { CallerContext, ServiceDeps, SignIn } from "./registry/definition.ts";
import { type Executor, execute } from "./registry/execute.ts";
import { Registry } from "./registry/index.ts";
import { holdOperations } from "./retention/holds.ts";
import { type BoundSession, withSession } from "./session/index.ts";
import { syncOperations } from "./sync/delta.ts";
import { unsentOperations } from "./unsent/index.ts";
import { auditViewOperations } from "./views/audit-views.ts";
import { viewFollowOperations } from "./views/follows.ts";
import { viewOperations } from "./views/index.ts";
import { viewPreferenceOperations } from "./views/preferences.ts";
import { viewTabOperations } from "./views/tabs.ts";
import { callbackOperations } from "./webhooks/callbacks.ts";
import { webhookOperations } from "./webhooks/operations.ts";

export { OWN_VERSION, refusedForApps } from "./apps/manifest.ts";
export type { ResolvedAppToken } from "./apps/tokens.ts";
export {
  type ClosedAsk,
  type LinkRejection,
  linkRejectionMessages,
  type ResolvedLink,
} from "./auth/magic-links.ts";
export { type ResolvedSession, SESSION_TTL_SECONDS } from "./auth/sessions.ts";
export { organizationSlug } from "./bootstrap.ts";
export { type CaseHeading, startedSentence } from "./cases/summary.ts";
export { commentHtml } from "./comments/html.ts";
export { contextAccountReturnPath } from "./context/accounts.ts";
export { fileSizeText, fileTooLarge } from "./documents/files.ts";
export type { AccessGate } from "./email/access-codes.ts";
export type { Blocked, LandingComment, LandingView } from "./email/landing.ts";
export type { ParticipantView } from "./email/participant.ts";
export { isStaged, type StagedFile, type TooLargeFile } from "./email/staged.ts";
export type { RejectedLinkView, UsedLinkView } from "./email/used-link.ts";
export {
  busyDatabase,
  isServiceError,
  ServiceError,
  UNKNOWN_FIELD,
  unknownSummary,
} from "./errors.ts";
export {
  EVENTS_CHANNEL,
  EventNotification,
  type OwnNotice,
  type VersionDraftNotice,
} from "./events.ts";
export { WORKER_CONCURRENCY, type Worker } from "./jobs/worker.ts";
export { windowLimiter } from "./limiter.ts";
export { calendarReturnPath } from "./meetings/calendar.ts";
export {
  type CaptureConnection,
  type CaptureSocket,
  CLOSE as CAPTURE_CLOSE,
} from "./meetings/relay.ts";
export { isLoopbackRedirect, redirectAllowed } from "./oauth/clients.ts";
export { grantedScope, type ResolvedToken } from "./oauth/grants.ts";
export type { Joinable } from "./organization/join.ts";
export { DEFAULT_TOOLSETS } from "./organization/meta.ts";
export { microsoftTenantPaths } from "./organization/microsoft-tenant.ts";
export {
  SIGN_UP_PER_DAY,
  type SignUpOutcome,
  type SignUpRefusal,
} from "./organization/sign-up.ts";
export { auditYearToStart } from "./records/audit-watch.ts";
export type {
  CallerContext,
  ServiceDefaults,
  SignIn,
  TurnEvent,
} from "./registry/definition.ts";
/** The in-house ZIP writer (ADR 0007), for the Teams app package (quality api B-4). */
export { writeZip } from "./zip.ts";

/** Every operation, by group. */
export const operations = [
  ...organizationOperations,
  ...dataOperations,
  ...recordValueCountOperations,
  ...importOperations,
  ...processOperations,
  ...summaryOperations,
  startCase,
  ...commandOperations,
  ...caseReadOperations,
  ...caseValueCountOperations,
  ...caseRowReadOperations,
  listReturned,
  listWorkSignals,
  ...delegationOperations,
  ...sendAgainOperations,
  ...accessCodeOperations,
  ...formOperations,
  ...policyOperations,
  ...documentOperations,
  ...commentOperations,
  ...unreadOperations,
  ...preferenceOperations,
  ...viewOperations,
  ...viewPreferenceOperations,
  ...viewTabOperations,
  ...viewFollowOperations,
  ...inboxOperations,
  ...unsentOperations,
  ...auditViewOperations,
  ...auditOperations,
  ...auditPackageOperations,
  ...openOperations,
  ...listExportOperations,
  ...exportOperations,
  ...checkOperations,
  ...syncOperations,
  ...chatIdentityOperations,
  ...chatWorkspaceOperations,
  ...oauthOperations,
  ...installationOperations,
  ...webhookOperations,
  ...callbackOperations,
  ...draftOperations,
  ...permissionOperations,
  ...pageOperations,
  ...meetingOperations,
  ...caseMeetingOperations,
  ...calendarOperations,
  ...contextOperations,
  ...contextAccountOperations,
  ...searchOperations,
  ...assistantOperations,
  ...briefOperations,
  ...insightOperations,
  ...holdOperations,
];

const defaultRegistry = new Registry(operations);

/** What `createService` composes itself, beside what a profile gives it. */
type Composed = "clock" | "followers" | "maintenance" | "raiseFailedJob";

/** The clock is the ports' own, so the service and its adapters read one time. */
export function createService(given: Omit<ServiceDeps, Composed>) {
  const base: ServiceDeps = {
    ...given,
    clock: given.ports.clock,
    followers: eventFollowers,
    maintenance: maintenanceTasks,
    raiseFailedJob,
  };
  // The capture relay writes as the person capturing, through the same context every operation runs in.
  const capture = createCaptureRelay(base);
  const options: ServiceDeps = { ...base, capture };
  // The one call into the registry as a caller: requests, the assistant's turn (ADR 0013,
  // section 2), the chat core and the worker all run operations through it.
  const executor: Executor = {
    ...options,
    registry: defaultRegistry,
    boundary,
    registryCall: (name, caller, input) => execute(executor, name, caller, input),
  };
  const { registryCall } = executor;
  const { db, clock } = options;
  return {
    registry: defaultRegistry,
    /** The capture relay (wave 6; ADR 0018, section 3): the API's capture socket connects through it. */
    capture,
    /**
     * Meeting platforms and calendars (wave 6, slice C): a notification Graph posts for an
     * Organization's Teams meetings, and a calendar provider's return to the signed-in person.
     */
    meetingPlatforms: {
      teamsNotification: (organizationId: string, request: Request) =>
        receiveTeamsNotification(options, organizationId, request),
    },
    calendar: {
      finish: (caller: CallerContext, input: { code: string; state: string }) =>
        finishCalendar(options, caller, input),
    },
    /** A provider's return to the person connecting their own account at a context app (slice K2). */
    contextAccounts: {
      finish: (caller: CallerContext, input: { code: string; state: string }) =>
        finishContextAccount(options, caller, input),
    },
    /**
     * The Organization's Microsoft tenant claimed through its administrator's consent (SB-1):
     * Entra's consent page's return, which goes on to a sign-in to the tenant, and that sign-in's.
     */
    microsoftTenant: {
      consented: (
        caller: CallerContext,
        input: { state: string; tenant: string; adminConsent: boolean },
      ) => consentedMicrosoftTenant(options, caller, input),
      finish: (caller: CallerContext, input: { code: string; state: string }) =>
        finishMicrosoftTenant(options, caller, input),
    },
    /** `get-meta` as anyone may read it, signed in or not (docs/security.md). */
    deploymentMeta: () => deploymentMeta(options),
    execute: registryCall,
    /**
     * Records that an outside client read an MCP resource as its person (ADR 0016, section 6): the
     * address, the operation that served it, and the ids it read, in the audit log.
     */
    recordClientRead: (
      caller: CallerContext,
      detail: { uri: string; operation: string; ids: string[] },
    ) =>
      withSession(db, caller.session, (tx) =>
        audit(
          tx,
          { ...caller.session, now: clock.now() },
          {
            kind: "client.read",
            actorId: caller.actor.id,
            channel: caller.channel,
            subjectKind: "resource",
            ...(detail.ids[0] ? { subjectId: detail.ids[0] } : {}),
            detail,
          },
        ),
      ),
    /**
     * A Draft as a client's retry is answered (`Drafted`, the drafted MCP answer): read as the
     * caller under row-level security, so an id they cannot read is not found. The id is the
     * client's own retry state, so one that is not a row id is not found too, never sent to the
     * database.
     */
    drafts: {
      drafted: async (caller: CallerContext, draftId: string) => {
        if (!isRowId(draftId)) throw notFound("That draft was not found.");
        return withSession(db, caller.session, async (tx) => {
          const row = await readDraft(tx, draftId);
          return asDrafted(row, options.publicUrl, await draftCaseStanding(tx, row));
        });
      },
    },
    /** What an outside client may never call for this person, whatever the input (ADR 0013, section 9). */
    permissions: {
      denied: (caller: CallerContext) =>
        withSession(db, caller.session, (tx) => deniedOperations(tx, caller.channel)),
    },
    /** A worker over the service's job kinds plus any the caller adds; extra kinds join the built-in ones. */
    worker: (extra: Partial<Omit<WorkerOptions, keyof ServiceDeps>> = {}) =>
      createWorker({
        ...options,
        registryCall,
        ...extra,
        kinds: { ...jobKinds, ...(extra.kinds ?? {}) },
      }),
    /** Creates an Organization with its System Actor, built-in Roles, Party Object, first Project, and Admin. */
    createOrganization: (input: Omit<CreateOrganizationInput, "now" | "ceilingSeen">) =>
      createOrganization(db, { ...input, now: clock.now(), ceilingSeen: offeredCeiling(options) }),
    /** Invites a Member; an active one is told of waiting work at the clock's time. */
    createMember: (session: BoundSession, input: Omit<MemberInput, "now">) =>
      createMember(db, session, { ...input, now: clock.now() }),
    findOrganization: (slug: string) => findOrganization(db, slug),
    /**
     * Self-serve sign-up (wave 7, OWN-2): whether a verified sign-in may make an Organization, the
     * Organizations its identity is already in, and making one with its first administrator.
     */
    signUp: {
      address: signUpAddress,
      organizationsOf: (identity: { issuer: string; subject: string }) =>
        organizationsOfIdentity(db, identity),
      create: (input: {
        claims: IdentityClaims;
        form: unknown;
        signUpId: string;
        channel: Channel;
        blocked?: readonly string[];
        perDay?: { identity: number; mailbox: number; domain: number };
      }) => signUp(db, { ...input, now: clock.now(), ceilingSeen: offeredCeiling(options) }),
      /** The organizations the verified address may join by its domain (owner, 22 October). */
      joinable: (claims: IdentityClaims, blocked?: readonly string[]) =>
        joinableOrganizations(db, claims, blocked),
      /** Joins one of them, with its join role, at most `perDay` a day per identity. */
      join: (input: {
        claims: IdentityClaims;
        slug: string;
        channel: Channel;
        blocked?: readonly string[];
        perDay?: number;
        perDomain?: number;
      }) => joinByDomain(db, { ...input, now: clock.now() }),
    },
    /** Resolves sign-in claims to a Member; a first sign-in's repair reads the clock port. */
    signIn: (input: Omit<Parameters<typeof signIn>[1], "now">) =>
      signIn(db, { ...input, now: clock.now() }),
    /** A Teams single sign-on to OfRecord's tab, verified by the adapter, to its Member. */
    signInFromTeamsTab: (input: Parameters<typeof signInFromTeamsTab>[1]) =>
      signInFromTeamsTab(db, input),
    /** Browser sessions (auth/sessions.ts), each at the clock's time. */
    sessions: {
      create: (input: {
        signedIn: SignedIn;
        idToken?: string | undefined;
        signIn?: SignIn | undefined;
        channel: Channel;
      }) => createSession(db, options.ports.kms, { ...input, now: clock.now() }),
      resolve: (token: string) => resolveSession(db, token, clock.now()),
      revoke: (input: {
        resolved: Pick<ResolvedSession, "id" | "session" | "actor">;
        channel: Channel;
      }) => revokeSession(db, options.ports.kms, { ...input, now: clock.now() }),
      recordFailure: (input: { organizationSlug: string; reason: string; channel: Channel }) =>
        recordSignInFailure(db, { ...input, now: clock.now() }),
    },
    /** The change feed as the stream reads it, under the caller's session. */
    events: {
      /** The Organization's newest event sequence, whichever Project it belongs to; a number only. */
      newestInOrganization: (session: BoundSession) => newestEventSequence(db, session),
      after: (session: BoundSession, after: number | null, limit?: number) =>
        eventsAfter(db, session, after, limit),
      /** Where the session hears a notice of a draft of a definition: a test of a Project (AU-11). */
      definer: (session: BoundSession) => definerOf(db, session),
      /** Whether a stream may replay what follows `after`, within the bound (ADR 0011). */
      resumable: (session: BoundSession, input: { after: number; events: number; since: Date }) =>
        resumable(db, session, input),
    },
    /** A link's secret for a participant's open Assignment, sent nowhere: the demo seed acts through it. */
    linkForOpenAssignment: (input: Parameters<typeof linkForOpenAssignment>[3]) =>
      linkForOpenAssignment(db, clock.now(), options, input),
    /** The link an emailed secret names, or why it does not open. Reads only. */
    resolveMagicLink: (secret: string) =>
      resolveMagicLink(db, secret, clock.now(), options.defaults),
    /** Audits a link that did not open, under its Organization; call it only when the Organization is known. */
    recordLinkRejection: (input: {
      organizationId: string;
      reason: LinkRejection;
      on: LinkUse;
      linkId?: string;
      actorId?: string;
    }) => recordLinkRejection(db, { ...input, now: clock.now() }),
    /** The emailed page for a link that opened; `signedInAs` is the Actor of a session cookie, if any. */
    emailLanding: (link: ResolvedLink, secret: string, signedInAs?: string) =>
      emailLanding(options, link, secret, signedInAs),
    /** What an External Participant's link shows them, and nothing else (2; `ParticipantView`). */
    participantView: (link: ResolvedLink, proof?: string) => participantView(options, link, proof),
    /** The Case and the Decision a used link recorded, for its recipient (`UsedLinkView`). */
    emailUsedLink: (used: Parameters<typeof emailUsedLink>[1]) => emailUsedLink(options, used),
    /** What the page of a link that did not open shows beside its heading (`RejectedLinkView`). */
    emailRejectedLink: (rejected: Extract<Resolved, { ok: false }>) =>
      emailRejectedLink(options, rejected),
    /** Records the first open of the link's Assignment by its recipient (docs/audit-package.md, Certificate). */
    emailOpened: (link: ResolvedLink) => emailOpened(options, link),
    /** A fresh signed download address for one Document Evidence item on the link's Case, or null. */
    emailEvidenceUrl: (link: ResolvedLink, evidenceId: string) =>
      emailEvidenceUrl(options, link, evidenceId),
    /**
     * Adds a file the link's Requirement asks for as Evidence toward it, on channel email,
     * leaving the link usable for the decision. Refuses as a decision through the link would.
     */
    emailAddEvidence: (link: ResolvedLink, input: EmailEvidenceInput) =>
      emailAddEvidence(executor, link, input),
    /**
     * Stores one file an emailed page posted as its bytes arrive, under an upload reserved once the
     * link is checked, before the post's other fields are read. `emailAddEvidence` and
     * `emailSubmit` take it and own it from then on; a file never handed to them is discarded.
     */
    emailStageFile: (
      link: ResolvedLink,
      input: Parameters<typeof emailStageFile>[2],
      body: ReadableStream<Uint8Array>,
    ) => emailStageFile(executor, link, input, body),
    /** Deletes staged files' bytes that no operation took; a delete that fails is swept later. */
    discardStaged: (files: Parameters<typeof discardStaged>[1]) =>
      discardStaged(executor.ports, files),
    /** The emailed page's one Submit: every file chosen and the decision, or nothing (wave 7). */
    emailSubmit: (link: ResolvedLink, input: EmailSubmitInput) =>
      emailSubmit(executor, link, input),
    /** Posts a top-level comment on the link's Case on channel email, leaving the link usable. */
    emailComment: (link: ResolvedLink, input: { signedInAs?: string; body: string }) =>
      emailComment(executor, link, input),
    /** One-click unsubscribe (wave 7, ET-7): whether a token is this deployment's, and turning off what it names. */
    unsubscribeValid: (token: string) => unsubscribeValid(executor, token),
    unsubscribe: (token: string) => unsubscribe(executor, token, executor.clock.now()),
    /** Step aside from an emailed page, with the reason as a comment, in one transaction (wave 7). */
    emailStepAside: (link: ResolvedLink, input: { signedInAs?: string; reason: string }) =>
      emailStepAside(executor, link, input),
    /** "I can't do this": a comment telling whoever manages the case why, the link unused (wave 7). */
    emailCantDo: (link: ResolvedLink, input: { signedInAs?: string; reason: string }) =>
      emailCantDo(executor, link, input),
    /** Where a participant's page stands on its access code, given the proof this browser holds (wave 7). */
    accessCodeGate: (link: ResolvedLink, proof: string | undefined) =>
      accessCodeGate(executor, link, proof),
    /** A code typed on a participant's page: the proof when right, else the try counted (wave 7). */
    tryAccessCode: (link: ResolvedLink, code: string) => tryAccessCode(executor, link, code),
    /** One new link by email to the link's own recipient; answers the same whatever the link's state. */
    resendMagicLink: (secret: string) => resendMagicLink(db, secret, clock.now()),
    /** Approval cards in Teams and Slack (ADR 0014); absent where the profile selects no chat adapter. */
    chat: {
      /** What a verified request from a platform asks, answered with the card it shows from now on, if any. */
      receive: (platform: ChatPlatform, inbound: ChatInbound) =>
        receiveChat(executor, platform, inbound),
      /**
       * The same, for an answer the platform takes out of band: recorded when this answers, and
       * drawn by the function it answers with, after the platform was answered.
       */
      receiveThenDraw: (platform: ChatPlatform, inbound: ChatInbound) =>
        receiveThenDraw(executor, platform, inbound),
      /**
       * A pasted case link's preview, or the offer to connect, with the workspace's access to
       * answer it with; nothing when there is nothing the person may show (wave 7, CMP-7).
       */
      unfurl: (platform: ChatPlatform, link: Extract<ChatInbound, { kind: "link" }>) =>
        unfurlLink(executor, platform, link),
      /** After an out-of-band reply arrived: a copy that settled meanwhile is drawn again, last. */
      afterReply: (inbound: Extract<ChatInbound, { kind: "action" }>) =>
        afterReply(executor, inbound),
      /**
       * What a Connect button's token names, for the page that confirms it, with the workspace the
       * Organization added where one is given, or why it does not work.
       */
      connecting: (token: string, organizationId?: string) =>
        connecting(executor, token, organizationId),
      /** The signed-in person's confirm: where Slack signs them in, or the code posted to Teams. */
      confirmConnect: (caller: CallerContext, token: string) =>
        confirmConnect(executor, caller, token),
      /** Where to send a person's browser to add Slack to the Organization, or to sign in with Slack. */
      slackAuthorizeUrl: (caller: CallerContext, kind: "install" | "sign-in") =>
        slackAuthorizeUrl(executor, caller, kind),
      /** A Sign in with Slack's return, which connects the account Slack signed in to the caller. */
      slackSignedIn: (caller: CallerContext, input: { code: string; state: string }) =>
        slackSignedIn(executor, caller, input),
    },
    /**
     * OAuth for MCP clients (ADR 0013, section 9; docs/security.md, OAuth): registration, the
     * Organization's list, codes, tokens, and revocation, each at the clock's time.
     */
    oauth: {
      register,
      /** What a client id says of itself, read with no request anywhere, as the sign-in reads it. */
      identify: (clientId: string) =>
        identifyClient(clientId, { metadataDocuments: options.defaults.oauth_metadata_documents }),
      /** The live entry for a client id in the session's Organization, or null. */
      allowed: async (session: BoundSession, clientId: string) =>
        (await withSession(db, session, (tx) => allowedClient(tx, clientId))) ?? null,
      issueCode: (session: BoundSession, input: Omit<Parameters<typeof issueCode>[2], "now">) =>
        issueCode(db, session, { ...input, now: clock.now() }),
      exchangeCode: (input: Omit<Parameters<typeof exchangeCode>[2], "now">) =>
        exchangeCode(db, options.ports.kms, { ...input, now: clock.now() }),
      refresh: (input: Omit<Parameters<typeof refreshTokens>[2], "now">) =>
        refreshTokens(db, options.ports.kms, { ...input, now: clock.now() }),
      resolve: (token: string) => resolveAccessToken(db, token, clock.now()),
      revoke: (input: { token: string; clientId: string }) =>
        revokeToken(db, { ...input, now: clock.now() }),
      /** The Organizations the signed-in person is an active Member of, for the consent page's chooser. */
      organizations: (session: BoundSession) => organizationsOf(db, session),
      /** Audits a sign-in a client could not complete in the Member's Organization: not allowed, or asked too much. */
      recordRefusal: (session: BoundSession, detail: { client_id: string; reason: string }) =>
        withSession(db, session, (tx) =>
          audit(
            tx,
            { ...session, now: clock.now() },
            { kind: "oauth.refused", actorId: session.actorId, channel: "web", detail },
          ),
        ),
    },
    /**
     * Apps' own credentials (ADR 0014, section 1; docs/security.md, App credentials): the client
     * credentials grant for an Installation, and the caller a bearer token names, each at the
     * clock's time.
     */
    apps: {
      issueToken: (input: Omit<Parameters<typeof issueInstallationToken>[1], "now">) =>
        issueInstallationToken(db, { ...input, now: clock.now() }),
      resolve: (token: string) => resolveInstallationToken(db, token, clock.now()),
      /** Whether a token is an App's, by its form alone, so `/oauth/revoke` sends it here. */
      owns: isAppToken,
      /** RFC 7009 for an App's token: its own client proven, revokes that token alone. */
      revoke: (input: Omit<Parameters<typeof revokeInstallationToken>[1], "now">) =>
        revokeInstallationToken(db, { ...input, now: clock.now() }),
    },
    /** The first open of a link's page, which says its notice arrived (delivery.ts). */
    markLinkOpened: (link: ResolvedLink) => markLinkOpened(db, link, clock.now()),
    /**
     * Whether OfRecord generated an Audit package with this package hash, to anyone, signed in or
     * not: the match, the case numbers, and when (docs/security.md, Verifying a package).
     */
    verifyAuditPackage: (hash: string) => verifyAuditPackage(db, hash),
    /** Every key the deployment has sealed packages with, public halves only (docs/security.md). */
    signingKeys: () => publishedSigningKeys(options.ports.kms),
    /** The mail provider's delivery reports, as the email adapter read them; answers how many it took. */
    recordDeliveryReports: (reports: readonly DeliveryReport[]) =>
      recordDeliveryReports(db, clock.now(), reports),
  };
}

export type Service = ReturnType<typeof createService>;
