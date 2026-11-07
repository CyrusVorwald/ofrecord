import type { Channel } from "@ofrecord/schemas";
import type { OutboundEvent } from "../events.ts";
import type {
  ActingActor,
  FailedJobSubject,
  OperationContext,
  RegistryDeps,
} from "../registry/definition.ts";
import type { ClaimedJob } from "./queue.ts";

/** What a job that ran out of attempts was for (registry/definition.ts), as a kind declares it. */
export type { FailedJobSubject } from "../registry/definition.ts";

/**
 * What a job kind is and what it may know of the worker running it, apart from the worker itself,
 * so a feature module that declares a kind (jobs/define.ts) imports no worker, and the worker's
 * own imports of feature modules make no cycle (wave 5 static review S1).
 */

/** A kind as the worker runs it, but for what it raises when it runs out of attempts. */
export type JobKindCore<P = Record<string, unknown>> = {
  maxAttempts: number;
  leaseSeconds: number;
  /**
   * The longest one attempt may run, pg-boss's `expireInSeconds`: past it the worker stops renewing
   * the lease, aborts `WorkerView.signal`, and settles the attempt as failed, so a call that never
   * returns holds no slot for ever. Three leases when absent.
   */
  timeoutSeconds?: number;
  /**
   * What the job's own subject records when it ran out of attempts, such as a Document Version
   * that could not be processed moving to `failed`. Runs in the follow-up that records the
   * failure, before `failure()`, in the same transaction, once.
   */
  onFailed?(ctx: OperationContext, job: TypedJob<P>, error: string): Promise<void>;
  /**
   * The events that tell of the job's end, for a kind whose subject keeps no state of its own that
   * says it ran, such as a case brief, whose page reads "drafting" from the job itself. The worker
   * writes them as the job's Organization's System Actor once the job is settled, when it completed
   * it (`complete` found its lease) or ran it out of attempts (`fail` answered `failed`), so a read
   * on the event finds the job ended, and a lost lease writes nothing. A completed job's events are
   * written after the completion commits, so an error writing them cannot run the job again.
   */
  ended?(job: TypedJob<P>, outcome: JobOutcome): readonly OutboundEvent[];
} & (
  | {
      /** Runs in one transaction the worker opens; `worker.kinds` is every kind it knows. */
      handler(ctx: OperationContext, job: TypedJob<P>, worker: WorkerView): Promise<void>;
      perform?: undefined;
    }
  | {
      /** Opens its own transactions with `worker.transaction`, for slow work that holds no lock. */
      perform(job: TypedJob<P>, worker: WorkerView): Promise<void>;
      handler?: undefined;
    }
);

/** A kind as the worker runs it. */
export type JobKind<P = Record<string, unknown>> = JobKindCore<P> & {
  /**
   * What a job that ran out of attempts was for, so it can be raised to a person (notifications/
   * raise.ts); absent, or answering null, when the failure is only audited, as for sending a notice.
   */
  failure?(ctx: OperationContext, job: TypedJob<P>): Promise<FailedJobSubject | null>;
};

/** How a job ended: its work held, or its attempts ran out. */
export type JobOutcome = "completed" | "failed";

/** A claimed job whose payload its kind's schema has read. */
export type TypedJob<P> = Omit<ClaimedJob, "payload"> & { payload: P };

/** What a handler may know of the worker running it. */
export interface WorkerView {
  kinds: Readonly<Record<string, JobKind>>;
  /**
   * Runs `fn` in a transaction of its own as the job's Organization's system Actor, with its
   * after-commit and rollback work run as the worker runs a handler's, on `channel`, `system` unless
   * the job writes what a registry reported, such as the FAC's Facts on `fac` (2).
   */
  transaction<T>(fn: (ctx: OperationContext) => Promise<T>, channel?: Channel): Promise<T>;
  /**
   * Runs `fn` as `transaction` does, under a session bound to `actor`, never the System's, on the
   * channel of its kind, with the permissions its own grants give it: the Check Actor's decision (A).
   * With `snapshot`, it only reads, in one snapshot.
   */
  actingAs<T>(
    actor: ActingActor,
    fn: (ctx: OperationContext) => Promise<T>,
    options?: { snapshot?: boolean },
  ): Promise<T>;
  /**
   * What the service runs on, for a kind that reads as a person outside the worker's transactions.
   * It carries the registry, through which a press on an approval card decides as the person
   * (ADR 0014).
   */
  deps: RegistryDeps;
  /**
   * Aborted when the attempt passes its time limit (`JobKind.timeoutSeconds`) or the worker stops
   * past its grace; a kind hands it to a port call that takes one, so the call ends with it.
   */
  signal: AbortSignal;
}
