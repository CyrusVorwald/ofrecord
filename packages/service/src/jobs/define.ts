import type { z } from "zod";
import type { FailedJobSubject, OperationContext } from "../registry/definition.ts";
import type { Scope } from "../scope.ts";
import type { Tx } from "../session/index.ts";
import type { JobKind, JobKindCore, JobOutcome, TypedJob } from "./kind.ts";
import type { ClaimedJob, JobSpec } from "./queue.ts";
import * as queue from "./queue.ts";

/** A Check job's one try and three retries (docs/assisted-submission.md, Failure and latency). */
export const ATTEMPTS = 4;

/**
 * What a kind raises when it runs out of attempts: what the job was for, or, for a kind whose failure
 * is only audited, the reason it is never raised to a person, so no kind leaves it out unsaid.
 */
type FailureOf<P> =
  | {
      failure(ctx: OperationContext, job: TypedJob<P>): Promise<FailedJobSubject | null>;
      quiet?: undefined;
    }
  | {
      failure: null;
      /** Why a failure of this kind is audited and never raised to a person. */
      quiet: string;
    };

type JobKindSpec<S extends z.ZodType> = JobKindCore<z.output<S>> &
  FailureOf<z.output<S>> & {
    name: string;
    payload: S;
    /** Dedupes identical pending work per Organization. */
    key?(payload: z.output<S>, scope: Scope): string;
    /** What the key merges (`JobSpec.keyMode`). */
    keyMode?: JobSpec["keyMode"];
    /** Claimed lowest first among due jobs (`PRIORITY`); work a person waits on when absent. */
    priority?: number;
  };

/** A kind the worker runs, with its name and an `enqueue` that takes only its own payload. */
export type DefinedJobKind<P> = JobKind & {
  name: string;
  /** Inserts the job in the caller's transaction; null when its key already has a pending job. */
  enqueue(tx: Tx, scope: Scope, payload: P, options?: { runAt?: Date }): Promise<string | null>;
  /**
   * Inserts one job per payload in one statement, such as one per open Case, each keyed as `enqueue`
   * keys it and run at its `runAt` or now; answers the ids inserted.
   */
  enqueueAll(
    tx: Tx,
    scope: Scope,
    payloads: readonly P[],
    options?: { runAt?: (payload: P) => Date | undefined },
  ): Promise<string[]>;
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
  const enqueueAll: DefinedJobKind<z.input<S>>["enqueueAll"] = (tx, scope, payloads, options) =>
    queue.enqueueAll(
      tx,
      scope,
      payloads.map((p) => {
        const parsed = spec.payload.parse(p);
        const runAt = options?.runAt?.(p);
        return {
          kind: spec.name,
          payload: parsed as Record<string, unknown>,
          ...(spec.key ? { key: spec.key(parsed, scope) } : {}),
          ...(spec.keyMode ? { keyMode: spec.keyMode } : {}),
          ...(spec.priority !== undefined ? { priority: spec.priority } : {}),
          ...(runAt ? { runAt } : {}),
        };
      }),
    );
  const { failure, onFailed, ended } = spec;
  const common = {
    name: spec.name,
    maxAttempts: spec.maxAttempts,
    leaseSeconds: spec.leaseSeconds,
    ...(spec.timeoutSeconds !== undefined ? { timeoutSeconds: spec.timeoutSeconds } : {}),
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
    ...(ended
      ? {
          ended: (job: ClaimedJob, outcome: JobOutcome) => {
            const read = typedOrNull(job);
            return read ? ended(read, outcome) : [];
          },
        }
      : {}),
    async enqueue(tx: Tx, scope: Scope, payload: z.input<S>, options: { runAt?: Date } = {}) {
      const [id] = await enqueueAll(tx, scope, [payload], { runAt: () => options.runAt });
      return id ?? null;
    },
    enqueueAll,
  };
  const { perform, handler } = spec;
  return perform
    ? { ...common, perform: (job, worker) => perform(typed(job), worker) }
    : { ...common, handler: (ctx, job, worker) => handler(ctx, typed(job), worker) };
}
