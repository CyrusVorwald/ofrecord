import type { Db } from "@ofrecord/db";
import type { Clock, Ports } from "@ofrecord/ports";
import { auditOperations } from "./audit/index.ts";
import { auditPackageOperations } from "./audit-package/index.ts";
import {
  type LinkRejection,
  type ResolvedLink,
  recordLinkRejection,
  resolveMagicLink,
} from "./auth/magic-links.ts";
import {
  createMember,
  createOrganization,
  ensureRoleGrants,
  findMemberByEmail,
  findOrganization,
  signIn,
} from "./bootstrap.ts";
import { commandOperations } from "./cases/command.ts";
import { caseReadOperations } from "./cases/reads.ts";
import { startCase } from "./cases/start-case.ts";
import { commentOperations } from "./comments/index.ts";
import { documentOperations } from "./documents/index.ts";
import { type EmailAttachInput, emailAttachEvidence } from "./email/attach.ts";
import { emailEvidenceUrl, emailLanding } from "./email/landing.ts";
import { formOperations } from "./forms/index.ts";
import { jobKinds } from "./jobs/kinds/index.ts";
import { createWorker, type WorkerOptions } from "./jobs/worker.ts";
import { resendMagicLink } from "./notifications/index.ts";
import { organizationOperations } from "./organization/index.ts";
import { policyOperations } from "./policies/index.ts";
import { processOperations } from "./processes/index.ts";
import { dataOperations } from "./records/index.ts";
import type { CallerContext } from "./registry/definition.ts";
import { execute } from "./registry/execute.ts";
import { Registry, type ServiceDefaults } from "./registry/index.ts";

export {
  type LinkRejection,
  linkRejectionMessages,
  type ResolvedLink,
} from "./auth/magic-links.ts";
export {
  type CreatedSession,
  createSession,
  purgeExpiredSessions,
  type ResolvedSession,
  recordSignInFailure,
  resolveSession,
  revokeSession,
  SESSION_TTL_SECONDS,
} from "./auth/sessions.ts";
export type {
  CreatedOrganization,
  CreateOrganizationInput,
  MemberInput,
  SignedIn,
} from "./bootstrap.ts";
export {
  builtinRoles,
  createMember,
  createOrganization,
  ensureRoleGrants,
  findMemberByEmail,
  findOrganization,
  signIn,
} from "./bootstrap.ts";
export {
  isClean,
  type ProjectionReport,
  projectionReport,
  repairProjections,
} from "./cases/projections.ts";
export {
  EMAIL_UPLOAD_MAX_BYTES,
  type EmailAttached,
  type EmailAttachInput,
} from "./email/attach.ts";
export type { LandingView } from "./email/landing.ts";
export { isServiceError, ServiceError, type ServiceErrorCode } from "./errors.ts";
export {
  EVENTS_CHANNEL,
  EventNotification,
  eventsAfter,
  newestEventId,
  type StoredEvent,
} from "./events.ts";
export { jobKinds } from "./jobs/kinds/index.ts";
export * as queue from "./jobs/queue.ts";
export { createWorker, type JobKind, type Worker, type WorkerOptions } from "./jobs/worker.ts";
export type { Executed } from "./registry/execute.ts";
export type {
  ActingActor,
  CallerContext,
  Operation,
  OperationContext,
  ServiceDefaults,
} from "./registry/index.ts";
export { defineOperation, Registry, reservedOutputKeys, unwrapped } from "./registry/index.ts";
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
  ...auditOperations,
  ...auditPackageOperations,
];

const defaultRegistry = new Registry(operations);

/** The definitions the API, OpenAPI, and MCP emitters read. */
export const listOperations = () => defaultRegistry.definitions();

export interface ServiceOptions {
  db: Db;
  ports: Ports;
  clock: Clock;
  defaults: ServiceDefaults;
  /** The public origin emailed links point at (`OFRECORD_PUBLIC_URL`). */
  publicUrl: string;
}

export function createService(options: ServiceOptions) {
  const executor = { ...options, registry: defaultRegistry };
  const { db, clock } = options;
  return {
    registry: defaultRegistry,
    execute: (name: string, caller: CallerContext, input: unknown) =>
      execute(executor, name, caller, input),
    /** A worker over the Phase 1 job kinds plus any the caller adds; extra kinds join the built-in ones. */
    worker: (
      extra: Partial<Omit<WorkerOptions, "db" | "ports" | "clock" | "defaults" | "publicUrl">> = {},
    ) => createWorker({ ...options, ...extra, kinds: { ...jobKinds, ...(extra.kinds ?? {}) } }),
    createOrganization: createOrganization.bind(null, db),
    createMember: createMember.bind(null, db),
    ensureRoleGrants: ensureRoleGrants.bind(null, db),
    findOrganization: findOrganization.bind(null, db),
    findMemberByEmail: findMemberByEmail.bind(null, db),
    /** Resolves sign-in claims to a Member; a first sign-in's repair reads the clock port. */
    signIn: (input: Parameters<typeof signIn>[1]) =>
      signIn(db, { ...input, now: input.now ?? clock.now() }),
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
      emailLanding({ db, defaults: options.defaults }, link, secret, signedInAs, clock.now()),
    /** A fresh signed download address for one Document Evidence item on the link's Case, or null. */
    emailEvidenceUrl: (link: ResolvedLink, evidenceId: string) =>
      emailEvidenceUrl({ db, ports: options.ports }, link, evidenceId),
    /**
     * Attaches a file the link's Requirement asks for as Evidence toward it, on channel email,
     * leaving the link usable for the decision. Refuses as a decision through the link would.
     */
    emailAttachEvidence: (link: ResolvedLink, input: EmailAttachInput) =>
      emailAttachEvidence(executor, link, input),
    /** One new link by email to the link's own recipient; answers the same whatever the link's state. */
    resendMagicLink: (secret: string) => resendMagicLink(db, secret, clock.now()),
  };
}

export type Service = ReturnType<typeof createService>;
