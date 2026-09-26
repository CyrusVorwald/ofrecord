import type { Db } from "@ofrecord/db";
import type { Clock, Ports } from "@ofrecord/ports";
import { auditOperations } from "./audit/index.ts";
import {
  createMember,
  createOrganization,
  findMemberByEmail,
  findOrganization,
  signIn,
} from "./bootstrap.ts";
import { commandOperations } from "./cases/command.ts";
import { caseReadOperations } from "./cases/reads.ts";
import { startCase } from "./cases/start-case.ts";
import { commentOperations } from "./comments/index.ts";
import { documentOperations } from "./documents/index.ts";
import { formOperations } from "./forms/index.ts";
import { jobKinds } from "./jobs/kinds/index.ts";
import { createWorker, type WorkerOptions } from "./jobs/worker.ts";
import { organizationOperations } from "./organization/index.ts";
import { policyOperations } from "./policies/index.ts";
import { processOperations } from "./processes/index.ts";
import { dataOperations } from "./records/index.ts";
import type { CallerContext } from "./registry/definition.ts";
import { execute } from "./registry/execute.ts";
import { Registry, type ServiceDefaults } from "./registry/index.ts";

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
];

const defaultRegistry = new Registry(operations);

/** The definitions the API, OpenAPI, and MCP emitters read. */
export const listOperations = () => defaultRegistry.definitions();

export interface ServiceOptions {
  db: Db;
  ports: Ports;
  clock: Clock;
  defaults: ServiceDefaults;
}

export function createService(options: ServiceOptions) {
  const executor = { ...options, registry: defaultRegistry };
  return {
    registry: defaultRegistry,
    execute: (name: string, caller: CallerContext, input: unknown) =>
      execute(executor, name, caller, input),
    /** A worker over the Phase 1 job kinds plus any the caller adds (package 7 and 8 register theirs). */
    worker: (extra: Partial<Omit<WorkerOptions, "db" | "ports" | "clock" | "defaults">> = {}) =>
      createWorker({ ...options, kinds: { ...jobKinds, ...(extra.kinds ?? {}) }, ...extra }),
    createOrganization: createOrganization.bind(null, options.db),
    createMember: createMember.bind(null, options.db),
    findOrganization: findOrganization.bind(null, options.db),
    findMemberByEmail: findMemberByEmail.bind(null, options.db),
    signIn: signIn.bind(null, options.db),
  };
}

export type Service = ReturnType<typeof createService>;
