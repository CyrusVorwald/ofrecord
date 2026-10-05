import { auditOperations } from "./audit/index.ts";
import { auditPackageOperations } from "./audit-package/index.ts";
import {
  type LinkRejection,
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
  ensureRoleGrants,
  findMemberByEmail,
  findOrganization,
  type MemberInput,
  type SignedIn,
  signIn,
} from "./bootstrap.ts";
import { commandOperations } from "./cases/command.ts";
import { caseReadOperations } from "./cases/reads.ts";
import { startCase } from "./cases/start-case.ts";
import { commentOperations } from "./comments/index.ts";
import { unreadOperations } from "./comments/unread.ts";
import { documentOperations } from "./documents/operations.ts";
import { type EmailAttachInput, emailAttachEvidence } from "./email/attach.ts";
import { emailComment } from "./email/comment.ts";
import {
  emailEvidenceUrl,
  emailLanding,
  emailRejectedLink,
  emailUsedLink,
} from "./email/landing.ts";
import { eventsAfter, newestEventSequence } from "./events.ts";
import { formOperations } from "./forms/index.ts";
import { jobKinds } from "./jobs/kinds/index.ts";
import { createWorker, type WorkerOptions } from "./jobs/worker.ts";
import { resendMagicLink } from "./notifications/index.ts";
import { organizationOperations } from "./organization/index.ts";
import { policyOperations } from "./policies/index.ts";
import { processOperations } from "./processes/index.ts";
import { dataOperations } from "./records/index.ts";
import type { CallerContext, ServiceDeps } from "./registry/definition.ts";
import { execute } from "./registry/execute.ts";
import { Registry } from "./registry/index.ts";
import type { BoundSession } from "./session/index.ts";
import { viewOperations } from "./views/index.ts";

export {
  type LinkRejection,
  linkRejectionMessages,
  type ResolvedLink,
} from "./auth/magic-links.ts";
export {
  type CreatedSession,
  type ResolvedSession,
  SESSION_TTL_SECONDS,
} from "./auth/sessions.ts";
export type {
  CreatedOrganization,
  CreateOrganizationInput,
  MemberInput,
  SignedIn,
} from "./bootstrap.ts";
export { builtinRoles } from "./bootstrap.ts";
export { type CaseHeading, startedSentence } from "./cases/summary.ts";
export { commentHtml } from "./comments/html.ts";
export { fileSizeText } from "./documents/files.ts";
export {
  EMAIL_UPLOAD_MAX_BYTES,
  type EmailAttached,
  type EmailAttachInput,
} from "./email/attach.ts";
export type {
  LandingComment,
  LandingView,
  RejectedLinkView,
  UsedLinkView,
} from "./email/landing.ts";
export { isServiceError, ServiceError, type ServiceErrorCode } from "./errors.ts";
export { EVENTS_CHANNEL, EventNotification, type StoredEvent } from "./events.ts";
export type { JobKind, Worker, WorkerOptions } from "./jobs/worker.ts";
export type { Executed } from "./registry/execute.ts";
export type {
  ActingActor,
  CallerContext,
  Operation,
  OperationContext,
  ServiceDefaults,
  ServiceDeps,
} from "./registry/index.ts";
export { Registry, reservedOutputKeys, unwrapped } from "./registry/index.ts";
export type { BoundSession, Session, Tx } from "./session/index.ts";
export { withSession } from "./session/index.ts";

/** Every Phase 1 operation, by group. */
export const operations = [
  ...organizationOperations,
  ...dataOperations,
  ...processOperations,
  startCase,
  ...commandOperations,
  ...caseReadOperations,
  ...formOperations,
  ...policyOperations,
  ...documentOperations,
  ...commentOperations,
  ...unreadOperations,
  ...viewOperations,
  ...auditOperations,
  ...auditPackageOperations,
];

const defaultRegistry = new Registry(operations);

/** The definitions the API, OpenAPI, and MCP emitters read. */
export const listOperations = () => defaultRegistry.definitions();

export function createService(options: ServiceDeps) {
  const executor = { ...options, registry: defaultRegistry };
  const { db, clock } = options;
  return {
    registry: defaultRegistry,
    execute: (name: string, caller: CallerContext, input: unknown) =>
      execute(executor, name, caller, input),
    /** A worker over the Phase 1 job kinds plus any the caller adds; extra kinds join the built-in ones. */
    worker: (extra: Partial<Omit<WorkerOptions, keyof ServiceDeps>> = {}) =>
      createWorker({ ...options, ...extra, kinds: { ...jobKinds, ...(extra.kinds ?? {}) } }),
    /** Creates an Organization with its System Actor, built-in Roles, Party Object, first Project, and Admin. */
    createOrganization: (input: Omit<CreateOrganizationInput, "now">) =>
      createOrganization(db, { ...input, now: clock.now() }),
    /** Invites a Member; an active one is told of waiting work at the clock's time. */
    createMember: (session: BoundSession, input: Omit<MemberInput, "now">) =>
      createMember(db, session, { ...input, now: clock.now() }),
    /** Adds the Role grants a Member lacks; answers how many were added. */
    ensureRoleGrants: (
      session: BoundSession,
      memberId: string,
      grants: { roleId: string; projectId: string | null }[],
    ) => ensureRoleGrants(db, session, memberId, grants, clock.now()),
    findOrganization: (slug: string) => findOrganization(db, slug),
    findMemberByEmail: (session: BoundSession, email: string) =>
      findMemberByEmail(db, session, email),
    /** Resolves sign-in claims to a Member; a first sign-in's repair reads the clock port. */
    signIn: (input: Omit<Parameters<typeof signIn>[1], "now">) =>
      signIn(db, { ...input, now: clock.now() }),
    /** Browser sessions (auth/sessions.ts), each at the clock's time. */
    sessions: {
      create: (input: {
        signedIn: SignedIn;
        idToken?: string | undefined;
        channel: string;
        ttlSeconds?: number;
      }) => createSession(db, options.ports.kms, { ...input, now: clock.now() }),
      resolve: (token: string) => resolveSession(db, token, clock.now()),
      revoke: (input: { resolved: ResolvedSession; channel: string }) =>
        revokeSession(db, options.ports.kms, { ...input, now: clock.now() }),
      recordFailure: (input: { organizationSlug: string; reason: string; channel: string }) =>
        recordSignInFailure(db, { ...input, now: clock.now() }),
    },
    /** The event outbox as the stream reads it, under the caller's session. */
    events: {
      /** The Organization's newest event sequence, whichever Project it belongs to; a number only. */
      newestInOrganization: (session: BoundSession) => newestEventSequence(db, session),
      after: (session: BoundSession, after: number | null, limit?: number) =>
        eventsAfter(db, session, after, limit),
    },
    /** The link an emailed secret names, or why it does not open. Reads only. */
    resolveMagicLink: (secret: string) => resolveMagicLink(db, secret, clock.now()),
    /** Audits a link that did not open, under its Organization; call it only when the Organization is known. */
    recordLinkRejection: (input: {
      organizationId: string;
      reason: LinkRejection;
      linkId?: string;
      actorId?: string;
      channel?: string;
    }) => recordLinkRejection(db, { ...input, now: clock.now() }),
    /** The emailed page for a link that opened; `signedInAs` is the Actor of a session cookie, if any. */
    emailLanding: (link: ResolvedLink, secret: string, signedInAs?: string) =>
      emailLanding(options, link, secret, signedInAs),
    /** The Case and the Decision a used link recorded, for its recipient (`UsedLinkView`). */
    emailUsedLink: (used: Parameters<typeof emailUsedLink>[1]) => emailUsedLink(options, used),
    /** What the page of a link that did not open shows beside its heading (`RejectedLinkView`). */
    emailRejectedLink: (rejected: Extract<Resolved, { ok: false }>) =>
      emailRejectedLink(options, rejected),
    /** A fresh signed download address for one Document Evidence item on the link's Case, or null. */
    emailEvidenceUrl: (link: ResolvedLink, evidenceId: string) =>
      emailEvidenceUrl(options, link, evidenceId),
    /**
     * Attaches a file the link's Requirement asks for as Evidence toward it, on channel email,
     * leaving the link usable for the decision. Refuses as a decision through the link would.
     */
    emailAttachEvidence: (link: ResolvedLink, input: EmailAttachInput) =>
      emailAttachEvidence(executor, link, input),
    /** Posts a top-level comment on the link's Case on channel email, leaving the link usable. */
    emailComment: (link: ResolvedLink, input: { signedInAs?: string; body: string }) =>
      emailComment(executor, link, input),
    /** One new link by email to the link's own recipient; answers the same whatever the link's state. */
    resendMagicLink: (secret: string) => resendMagicLink(db, secret, clock.now()),
  };
}

export type Service = ReturnType<typeof createService>;
