/**
 * The service's kernel: the modules every operation and job runs through (the registry, the
 * session, the job queue and worker, errors, events and the SQL and permission helpers they share).
 * A module is kernel when it is listed here, and `pnpm quality` fails a kernel module that imports,
 * by value or by type, a module that is not, so a feature's change can never break every write
 * (DECISIONS.md, the registry imports no feature module). Features reach the kernel; the kernel
 * reaches a feature only through what `createService` hands it: the Boundary, the event followers,
 * the maintenance tasks and the job failure raise.
 */
export const serviceKernel = [
  "audit/log.ts",
  "errors.ts",
  "events.ts",
  "hash.ts",
  "jobs/define.ts",
  "jobs/kind.ts",
  "jobs/queue.ts",
  "jobs/record-failure.ts",
  "jobs/retry.ts",
  "jobs/worker.ts",
  "limiter.ts",
  "pagination.ts",
  "permissions.ts",
  "projects.ts",
  "registry/context.ts",
  "registry/definition.ts",
  "registry/execute.ts",
  "registry/idempotency.ts",
  "registry/index.ts",
  "scope.ts",
  "serialize.ts",
  "session/index.ts",
  "sql.ts",
  "text.ts",
  // How the request judges email and phone values, which the registry sets per request (S1).
  "value-era.ts",
  "versions.ts",
].map((f) => `packages/service/src/${f}`);
