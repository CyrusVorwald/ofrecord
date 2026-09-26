import type { z } from "zod";
import type { FailedJobSubject } from "../notifications/raise.ts";
import type { OperationContext } from "../registry/definition.ts";
import type { Scope } from "../scope.ts";
import type { Tx } from "../session/index.ts";
import type { ClaimedJob } from "./queue.ts";
import * as queue from "./queue.ts";
import type { JobKind, WorkerView } from "./worker.ts";

/** A claimed job whose payload its kind's schema has read. */
export type TypedJob<P> = Omit<ClaimedJob, "payload"> & { payload: P };

type Body<P> =
  | {
      /** Runs in one transaction the worker opens; `worker.kinds` is every kind it knows. */
      handler(ctx: OperationContext, job: TypedJob<P>, worker: WorkerView): Promise<void>;
      perform?: undefined;
    }
  | {
      /** Opens its own transactions with `worker.transaction`, for slow work that holds no lock. */
      perform(job: TypedJob<P>, worker: WorkerView): Promise<void>;
      handler?: undefined;
    };

export type JobKindSpec<S extends z.ZodType> = {
  name: string;
  payload: S;
  /** Dedupes identical pending work per Organization. */
  key?(payload: z.output<S>, scope: Scope): string;
  maxAttempts: number;
  leaseSeconds: number;
  /** What a job that ran out of attempts was for, so it is raised to a person (see `JobKind`). */
  failure?(ctx: OperationContext, job: TypedJob<z.output<S>>): Promise<FailedJobSubject | null>;
  /** What the job's own subject records when it ran out of attempts (see `JobKind`). */
  onFailed?(ctx: OperationContext, job: TypedJob<z.output<S>>, error: string): Promise<void>;
} & Body<z.output<S>>;

/** A kind the worker runs, with its name and an `enqueue` that takes only its own payload. */
export type DefinedJobKind<P> = JobKind & {
  name: string;
  /** Inserts the job in the caller's transaction; null when its key already has a pending job. */
  enqueue(tx: Tx, scope: Scope, payload: P, options?: { runAt?: Date }): Promise<string | null>;
};

/**
 * Declares a job kind once: its name, its payload's schema, its key, its limits, and what it runs.
 * The worker reads the payload through the schema before any hook sees it, and the enqueue sites
 * hand over a payload of the declared shape, so no kind reads a field another site never wrote.
 */
export function defineJobKind<S extends z.ZodType>(
  spec: JobKindSpec<S>,
): DefinedJobKind<z.input<S>> {
  const typed = (job: ClaimedJob): TypedJob<z.output<S>> => ({
    ...job,
    payload: spec.payload.parse(job.payload),
  });
  /**
   * The failure hooks read the payload without throwing: a job that failed because its payload does
   * not parse has nothing for them to record or raise, and its `job_failed` audit, which carries the
   * parse error, is written all the same.
   */
  const typedOrNull = (job: ClaimedJob): TypedJob<z.output<S>> | null => {
    const parsed = spec.payload.safeParse(job.payload);
    return parsed.success ? { ...job, payload: parsed.data } : null;
  };
  const { failure, onFailed } = spec;
  const common = {
    name: spec.name,
    maxAttempts: spec.maxAttempts,
    leaseSeconds: spec.leaseSeconds,
    ...(failure
      ? {
          failure: async (ctx: OperationContext, job: ClaimedJob) => {
            const read = typedOrNull(job);
            return read ? failure(ctx, read) : null;
          },
        }
      : {}),
    ...(onFailed
      ? {
          onFailed: async (ctx: OperationContext, job: ClaimedJob, error: string) => {
            const read = typedOrNull(job);
            if (read) await onFailed(ctx, read, error);
          },
        }
      : {}),
    enqueue(tx: Tx, scope: Scope, payload: z.input<S>, options: { runAt?: Date } = {}) {
      const parsed = spec.payload.parse(payload);
      return queue.enqueue(tx, scope, {
        kind: spec.name,
        payload: parsed as Record<string, unknown>,
        ...(spec.key ? { key: spec.key(parsed, scope) } : {}),
        ...(options.runAt ? { runAt: options.runAt } : {}),
      });
    },
  };
  const { perform, handler } = spec;
  if (perform) return { ...common, perform: (job, worker) => perform(typed(job), worker) };
  if (!handler) throw new Error(`Job kind ${common.name} names neither a handler nor perform.`);
  return { ...common, handler: (ctx, job, worker) => handler(ctx, typed(job), worker) };
}
