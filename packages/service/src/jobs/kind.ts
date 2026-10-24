import type { Channel } from "@ofrecord/schemas";
import type {
  ActingActor,
  CallerContext,
  OperationContext,
  ServiceDeps,
} from "../registry/definition.ts";
import type { ClaimedJob } from "./queue.ts";

/**
 * What a job kind is and what it may know of the worker running it, apart from the worker itself,
 * so a feature module that declares a kind (jobs/define.ts) imports no worker, and the worker's
 * own imports of feature modules make no cycle (wave 5 static review S1).
 */

/**
 * A job that ran out of attempts is raised to a person (docs/product-principles.md, 2), in the
 * shape of a Camunda incident told in OfRecord's nouns (DECISIONS.md, recorded and raised): on a
 * Case, an acknowledgement Requirement assigned by email to whoever started the Case, or to those
 * who manage its Assignments when that person is gone, of them only those who may complete an
 * Assignment in the Project; with no Case, when none of them may, or when the Case refuses the
 * Requirement, a notice to the same people. Standard enforcement, so it may be waived or removed.
 * The words are plain (principle 10): the error and the audit event stay in the audit log, never in
 * what a person reads.
 */
export interface FailedJobSubject {
  /** The raised Requirement's name: "Deadline tracking failed: Budget review". */
  title: string;
  /** What could not be done, as a verb phrase: "track the deadline for Budget review". */
  what: string;
  caseId?: string;
  /**
   * Who to tell when there is no Case: the uploader of a Document Version, the requester of an
   * Audit package, or those who manage the Organization's definitions.
   */
  ownerActorIds?: string[];
  /** The Project of the owners' notice; null for an Organization-level one. */
  projectId?: string | null;
}

export type JobKind<P = Record<string, unknown>> = {
  maxAttempts: number;
  leaseSeconds: number;
  /**
   * The longest one attempt may run, pg-boss's `expireInSeconds`: past it the worker stops renewing
   * the lease, aborts `WorkerView.signal`, and settles the attempt as failed, so a call that never
   * returns holds no slot for ever. Three leases when absent.
   */
  timeoutSeconds?: number;
  /**
   * What a job that ran out of attempts was for, so it can be raised to a person (notifications/
   * raise.ts); absent or null when the failure is only audited, as for sending a notice.
   */
  failure?(ctx: OperationContext, job: TypedJob<P>): Promise<FailedJobSubject | null>;
  /**
   * What the job's own subject records when it ran out of attempts, such as a Document Version
   * that could not be processed moving to `failed`. Runs in the follow-up that records the
   * failure, before `failure()`, in the same transaction, once.
   */
  onFailed?(ctx: OperationContext, job: TypedJob<P>, error: string): Promise<void>;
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
   * Runs a registry operation as `caller`, as a request does: a press on an approval card decides
   * through the registry as the person (ADR 0014). Absent from a worker built without the registry.
   */
  execute?: RegistryExecute;
  /** What the service runs on, for a kind that reads as a person outside the worker's transactions. */
  deps: ServiceDeps;
  /**
   * Aborted when the attempt passes its time limit (`JobKind.timeoutSeconds`) or the worker stops
   * past its grace; a kind hands it to a port call that takes one, so the call ends with it.
   */
  signal: AbortSignal;
}

/** Runs one registry operation as a caller, as `service.execute` does. */
export type RegistryExecute = (
  name: string,
  caller: CallerContext,
  input: unknown,
) => Promise<{ status: number; body: unknown; replayed: boolean }>;
