import type { Db } from "@ofrecord/db";
import type { Clock, Ports } from "@ofrecord/ports";
import type {
  ActorKind,
  Channel,
  ChecksCeiling,
  Drafted,
  HistoryDetail,
  OperationDefinition,
  RuleRef,
} from "@ofrecord/schemas";
import type { PermissionName } from "@ofrecord/schemas/lists";
import type { SQL } from "drizzle-orm";
import type { z } from "zod";
import type { OutboundEvent } from "../events.ts";
import type { EffectivePermissions } from "../permissions.ts";
import type { Scope } from "../scope.ts";
import type { BoundSession, Tx } from "../session/index.ts";
import type { PurgeBatch } from "../sql.ts";

/** The Actor a request or job acts as. Permissions are resolved per call; see permissions.ts. */
export interface ActingActor {
  id: string;
  kind: ActorKind;
  displayName: string;
}

/** What every profile hands the service (docs/deployment-profiles.md, defaults). */
export interface ServiceDefaults {
  require_sign_in_for_decisions: boolean;
  /**
   * How members sign in (wave 7, SA-14): the identity adapter the profile selects and the host of
   * its issuer, which "How people sign in" states and nothing configures.
   */
  sign_in: { provider: "oidc" | "workos"; issuer_host: string };
  /**
   * Self-serve sign-up (wave 7, OWN-2), the page people join an organization by their address's
   * domain from (owner, 22 October): whether this deployment offers it, and its own throwaway
   * domains, refused as the vendored list's are.
   */
  sign_up: { offered: boolean; blocked_domains: readonly string[] };
  mcp_tier4_enabled: boolean;
  /** The highest setting any Check may have in force (A). */
  checks_ceiling: ChecksCeiling;
  /**
   * What an Organization with no `checks_ceiling` of its own is at: the profile's value in dev and
   * SaaS, `off` in a deployment the customer runs (docs/deployment-profiles.md, Checks per shape).
   */
  checks_organization_default: "profile" | "off";
  /** How long one model call of a Check run may take before it is stored as `timeout` (A). */
  checks_timeout_ms: number;
  /** The share of items a `decide` Check leaves to a person at least, below any Check's own (A). */
  checks_sample_rate: number;
  /**
   * Whether External Participants act by link (2): the profile's `identity_external` is
   * `magic-link`. Off, invitations are refused, their links answer as no longer working, and their
   * notices are dropped (docs/deployment-profiles.md).
   */
  external_participant_links: boolean;
  /**
   * Whether the deployment serves MCP (docs/deployment-profiles.md, MCP per shape): on in dev and
   * SaaS, off in every boundary shape unless its profile turns it on.
   */
  mcp_enabled: boolean;
  /**
   * Whether an MCP client may name itself by a metadata document at its https address, which
   * OfRecord reads when an administrator allows it: an outbound call, so off where the profile
   * makes none it does not list. Off, clients register instead.
   */
  oauth_metadata_documents: boolean;
  /**
   * Where a webhook or a callback may send (ADR 0014, section 2; docs/deployment-profiles.md,
   * Webhooks per shape): in SaaS any public host over https, never a private or reserved address;
   * in a boundary only the hosts the profile lists; in dev local receivers too, over http.
   */
  webhook_destinations: WebhookDestinations;
  /**
   * Meeting capture where the Organization sets none (wave 6; DECISIONS.md, ADR 0018 group):
   * `transcript` in dev and SaaS, `off` in every boundary shape until an administrator turns it on.
   */
  meeting_capture: "off" | "notes" | "transcript";
  /**
   * Whether people may connect their own calendar where the Organization sets nothing (wave 6,
   * slice C; ADR 0018, section 9): on in dev and SaaS, off in every boundary shape.
   */
  calendar_reading: boolean;
  /**
   * Whether a platform may tell OfRecord a transcript is ready (ADR 0018, section 2): dev and SaaS
   * subscribe; a boundary takes nothing inbound and asks after the meeting ends (ADR 0005).
   */
  platform_notifications: boolean;
  /**
   * OfRecord's own meetings: capture from the browser or the desktop app, invitations it sends,
   * and people's calendars (DECISIONS.md, the entry on Transcripts from where people already meet).
   * Paused: off in every profile unless the file turns it on; transcripts come from Teams or an
   * upload meanwhile.
   */
  native_meetings: boolean;
  /**
   * The deployment's shape (docs/deployment-profiles.md): any but `dev` and `saas` is one a
   * government customer runs, where capture waits on legal holds (wave 6, slice F).
   */
  deployment_shape: string;
  /**
   * Whether legal holds work in this deployment (ADR 0018, section 8): capture for a government
   * customer, a government shape or an Organization marked `government_entity`, stays off without.
   */
  legal_holds: boolean;
}

/** What a webhook's or a callback's address must be, by the profile's shape. */
export interface WebhookDestinations {
  /** Hosts it may send to; null for any public host. */
  hosts: readonly string[] | null;
  /** Whether a private, loopback, or reserved address may be sent to (dev and boundaries). */
  private_addresses: boolean;
  /** Whether plain http may be used (dev only). */
  http: boolean;
}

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

/** A job that ran out of attempts, as the follow-up that records it knows it. */
interface FailedJob {
  id: string;
  kind: string;
  attempts: number;
}

/**
 * A feature's part of the worker's maintenance run (jobs/worker.ts), its count answered under its
 * name: rows deleted a batch at a time, each batch in its own transaction under the worker session
 * within the run's time budget, or a task that answers its own count.
 */
export type MaintenanceTask =
  | { name: string; purge: PurgeBatch | readonly PurgeBatch[] }
  | {
      name: string;
      run(
        deps: RegistryDeps,
        signal: AbortSignal | undefined,
        onError: (error: unknown) => void,
      ): Promise<number>;
    };

/** What a transaction's events changed, as an event follower reads it. */
export interface EventChange {
  caseIds: readonly string[];
  recordIds: readonly string[];
  /** Whether any event is more than a logged try at a webhook delivery, which no webhook hears. */
  deliverable: boolean;
}

/**
 * Work the transaction that writes events queues when they concern it, such as the webhooks'
 * dispatch: `createService` gives the list, so the registry names no feature (DECISIONS.md).
 */
export interface EventFollower {
  /** What the System reads to tell whether the change concerns it, or null when it cannot. */
  wanted(change: EventChange): SQL | null;
  /** Queues its work in the writing transaction, once `wanted` read true. */
  queue(tx: Tx, scope: Scope, change: EventChange): Promise<void>;
}

/** What the service runs on: the database, the ports, the clock, the profile's defaults, and its public origin. */
export interface ServiceDeps {
  db: Db;
  ports: Ports;
  clock: Clock;
  defaults: ServiceDefaults;
  /** The public origin emailed links point at (`OFRECORD_PUBLIC_URL`). */
  publicUrl: string;
  /** The build this process runs (`OFRECORD_RELEASE`), as `get-meta` and `OfRecord-Release` name it. */
  release: string;
  /** Reads a client's metadata document in place of the network; tests pass one. */
  fetchClientMetadata?: (url: string) => Promise<string>;
  /**
   * Told how many events each committed transaction of an operation or a job wrote; the tests'
   * emit-coverage check listens (registry-coverage.test.ts), and nothing else does.
   */
  observeEvents?: (subject: { kind: "operation" | "job"; name: string }, written: number) => void;
  /** The capture relay (wave 6): issues a capture's socket token and settles a paused or stopped one. */
  capture?: CaptureControl;
  /** What a transaction that writes events queues beside them (`writeEvents`); `createService` gives it. */
  followers: readonly EventFollower[];
  /**
   * The features' parts of each worker's maintenance run, in order, made once per worker so a task
   * may keep its own state, such as when it last ran; `createService` gives it (src/maintenance.ts).
   */
  maintenance: () => readonly MaintenanceTask[];
  /** Raises a job that ran out of attempts to a person (notifications/raise.ts); `createService` gives it. */
  raiseFailedJob(
    ctx: OperationContext,
    input: { job: FailedJob; auditEventId: string; subject: FailedJobSubject },
  ): Promise<void>;
}

/** Runs one registry operation as a caller, as a request does (`service.execute`). */
export type RegistryCall = (
  name: string,
  caller: CallerContext,
  input: unknown,
) => Promise<Executed>;

/**
 * The service's dependencies with the registry bound, as `createService` builds them once: what
 * `prepare`, a worker and the chat core run on, since the assistant's turn and a press on an
 * approval card call the registry as the person.
 */
export interface RegistryDeps extends ServiceDeps {
  registryCall: RegistryCall;
}

/** What `start-capture` grants: one connection, as this person, to this Meeting's stream (wave 6). */
export interface CaptureGrant {
  meetingId: string;
  projectId: string;
  caller: CallerContext;
}

/** What the capture operations ask of the relay (meetings/relay.ts), after their transaction commits. */
export interface CaptureControl {
  issue(grant: CaptureGrant): { token: string; expiresAt: Date };
  /** A paused capture's last finals written and its stream held; a stopped one's, and closed. */
  settle(meetingId: string, state: "paused" | "capturing" | "ended"): Promise<void>;
}

/** What a caller (the API, a job, a test) supplies for one operation. */
export interface CallerContext {
  session: BoundSession;
  actor: ActingActor;
  /** web, email, api, or `mcp:<client>` (docs/glossary.md). */
  channel: Channel;
  /** The browser session the call came through, where there is one, which `end-other-sessions` keeps. */
  sessionId?: string;
  idempotencyKey?: string;
  dryRun?: boolean;
  /**
   * Set when the request came through an emailed link (docs/security.md, magic links): the link is
   * used inside the operation's transaction, and `signedInAs` is the Actor of a signed-in session
   * on the same browser, if any, for Requirements that need sign-in.
   */
  /**
   * The emailed link a post came through: who is signed in on its browser, and for an External
   * Participant the proof of the access code entered there (wave 7), the current code's row.
   */
  magicLink?: { id: string; signedInAs?: string; accessCode?: string };
  /**
   * Set when a person pressed a button on an approval card (ADR 0014, Channel and record): the
   * platform's ids and how their chat identity was established, kept in the history entry's detail.
   */
  chat?: NonNullable<HistoryDetail["chat"]>;
  /**
   * Set when an App calls through its Installation's token (ADR 0014, section 1): the operations it
   * may call, which the registry's gate holds it to before anything runs (apps/gate.ts).
   */
  app?: AppCaller;
  /**
   * How the session's person signed in, as the identity provider said: what a Decision resting on
   * that sign-in records (docs/security.md, Identification at decision). Absent for a session that
   * carries none, and for every caller that is not a signed-in person.
   */
  signIn?: SignIn;
  /**
   * Set by the gateway on an outside client's act it let through (ADR 0013, section 9): the rule
   * that decided it and every rule that matched, kept in the history entry's detail and the audit log.
   */
  permission?: NonNullable<HistoryDetail["permission"]>;
  /** Set when the act is a sent Draft (ADR 0013, section 6): the Draft it names in the record. */
  draft?: NonNullable<HistoryDetail["draft"]>;
  /**
   * Set on the assistant's channel, for the turn the person is in (ADR 0013, sections 3 and 8):
   * the words the person typed in it, a free-text value equal to which is theirs, not the model's,
   * and whether the turn has read text written outside the Organization, after which every write
   * outsiders can see is drafted.
   */
  turn?: AssistantTurn;
  /**
   * Set when the person follows the assistant's turn as it is worked (wave 6): each round, each
   * piece of its text, and each entry of its work log as it happens; `signal` ends the turn when
   * they stop it, and the turn is stored with what it did so far (quality F-1). `turnId` is the id
   * the follower knows it by, which the stored turn takes.
   */
  stream?: TurnStream;
}

/** What the assistant's turn tells a person who follows it. */
export type TurnEvent =
  | { type: "round" }
  | { type: "text"; delta: string }
  | { type: "work"; sentence: string };
interface TurnStream {
  emit(event: TurnEvent): void;
  signal: AbortSignal;
  turnId?: string;
}

/** What a turn's write made, told in the write's own transaction (`AssistantTurn.kept`). */
export type TurnMade =
  | { operation: string; body: unknown }
  | { operation: string; draft: { id: string; confirmation: string } };

/** The person's turn with the assistant, as the gateway reads it. */
interface AssistantTurn {
  personText: string;
  readOutsideText: boolean;
  /**
   * Set while the assistant proposes follow-ups (ADR 0018, section 4): every write it makes is the
   * person's Draft, whatever its tier, finding, or a rule says, so a follow-up never acts.
   */
  proposeOnly?: boolean;
  /**
   * Told in the transaction that commits a write the turn made, an act or a Draft, never a preview,
   * so the turn's stored run names it in the same commit (quality F-1).
   */
  kept?(ctx: OperationContext, made: TurnMade): Promise<void>;
}

/** What an App's call carries into the registry's gate. */
export interface AppCaller {
  installationId: string;
  slug: string;
  name: string;
  /** The operations this token may call: the Installation's grants, or fewer when it asked fewer. */
  operations: readonly string[];
  /** What its Installation was granted, which a narrowed token may hold fewer of. */
  granted: readonly string[];
  /** The API version its calls are served at when they name none. */
  apiVersion: string;
}

/** A sign-in as the identity provider described it: `amr`, `acr`, and `auth_time`, each maybe absent. */
export interface SignIn {
  methods: string[] | null;
  contextClass: string | null;
  at: Date | null;
}

/**
 * The caller's permissions as a handler holds them: `require` and `requireOn`, and the decisions
 * below, record that a permission decision ran, which the registry asks of a `handler`-scoped
 * operation (`execute.ts`, the check-ran guard). Reading `organization` or `project()` records
 * nothing: those are for showing what someone holds, never for deciding.
 */
export interface CallerPermissions extends EffectivePermissions {
  /**
   * Whether the caller holds `permission` in the Project, or Organization-wide when `projectId` is
   * null: for a decision that does more than refuse. Never for display, since it records a check.
   */
  holds(permission: PermissionName, projectId: string | null): boolean;
  /** Whether the caller holds `permission` Organization-wide or in any Project; a decision, as `holds`. */
  holdsAnywhere(permission: PermissionName): boolean;
  /** Whether `actorId` is the caller: a row they own is theirs to act on. Recorded only when it is. */
  owns(actorId: string): boolean;
  /** Whether any of the above, `require` or `requireOn` ran in this transaction. */
  readonly decided: boolean;
}

/** What a handler receives: the caller's context inside an open transaction. */
export interface OperationContext extends CallerContext {
  tx: Tx;
  now: Date;
  clock: Clock;
  ports: Ports;
  defaults: ServiceDefaults;
  /** The public origin emailed links point at (`OFRECORD_PUBLIC_URL`). */
  publicUrl: string;
  /** The build this process runs (`ServiceDeps.release`). */
  release: string;
  /** Effective permissions of the acting Actor (permissions.ts), each decision recorded. */
  permissions: CallerPermissions;
  /**
   * Refuses unless the Actor holds `permission` in the Project, or Organization-wide when
   * `projectId` is null; a Project the Actor holds nothing in is not found, never forbidden.
   */
  require(permission: string, projectId: string | null): void;
  /** Work that must happen only once the transaction has committed, such as deleting a stored object. */
  afterCommit(fn: () => Promise<void>): void;
  /** Work that undoes an external effect if the transaction rolls back, such as removing bytes just stored. */
  onRollback(fn: () => Promise<void>): void;
  /** The capture relay, as `ServiceDeps` gives it (wave 6). */
  capture?: CaptureControl;
  /**
   * Queues events for the transaction's change feed. They are written as its last statement, under the
   * Organization's events lock, which is then held only until commit (DECISIONS.md, events last).
   */
  emit(events: readonly OutboundEvent[]): void;
}

/**
 * Where the permission check for a read or write happens: `project` checks `permissions` in the
 * input's `project_id` before the handler; `organization` checks them Organization-wide; `handler`
 * leaves it to the handler, which learns the Project from the row it loads or filters rows to the
 * Projects the caller may read, and must record a check it made (`execute.ts`, the check-ran guard);
 * `own` acts only on the caller's own rows, which row-level security or an owner filter confines,
 * and asks no permission, so only a contract that declares none may name it. Commands are checked
 * by the engine.
 */
type PermissionScope = "project" | "organization" | "handler" | "own";

/**
 * The scope a contract's implementation names: required for a read or a write, absent for a
 * command, and `own` only where the contract declares no permission. A write that declares none
 * names `own` or `handler`, so it either acts on the caller's rows alone or records its own
 * decision; `project` and `organization` would check nothing. Written without distributing over a
 * union, so a contract whose kind or permissions widen falls on the side that names a scope and
 * asks a permission.
 */
type ScopeOf<C extends OperationDefinition> = [C["kind"]] extends ["command"]
  ? { scope?: never }
  : {
      scope: C["permissions"] extends readonly []
        ? [C["kind"]] extends ["read"]
          ? PermissionScope
          : "own" | "handler"
        : Exclude<PermissionScope, "own">;
    };

/**
 * Work an operation does before its transaction opens, such as reading an uploaded file back, so no
 * transaction or lock waits on it; what it answers reaches the handler. It runs once the
 * idempotency key is claimed, so a replay does none of it.
 */
type Prepare<In, P = unknown> = (
  deps: RegistryDeps,
  caller: CallerContext,
  input: In,
) => Promise<P>;

export interface Operation<In extends z.ZodType = z.ZodType, Out extends z.ZodType = z.ZodType>
  extends OperationDefinition<In, Out>,
    Handled<OperationDefinition<In, Out>, unknown, [prepared?: unknown]> {
  /** Every read and write has one (`ScopeOf`); a command has none. */
  scope?: PermissionScope;
}

/** What the service adds to a contract: where the permission check happens, and the handler. */
type Implementation<C extends OperationDefinition, P = unknown> = ScopeOf<C> & Handled<C, P>;

/** The handler and the work around it. */
interface Handled<
  C extends OperationDefinition,
  P = unknown,
  Rest extends unknown[] = [prepared: P],
> {
  /**
   * How the permission check holds the input's Project: `FOR KEY SHARE` for any write, or
   * `FOR UPDATE` for one that must exclude every other write to it, taken at once, since two that
   * each held `KEY SHARE` and then upgraded would deadlock (runtime audit R1-12).
   */
  projectLock?: "update";
  prepare?: Prepare<z.output<C["input"]>, P>;
  /**
   * Tries the transaction again when the database is busy, for an operation whose `prepare` did
   * costly work, such as a model's turn, that its transaction only stores (`whileBusy`).
   */
  retryWhenBusy?: boolean;
  /**
   * What an `Idempotency-Key` keeps of the answer, where the answer itself may not be kept: a list's
   * export answers its file, which must never wait in `idempotency_keys` (wave 7, review S2), so it
   * keeps `RUN_AGAIN` and a replay runs the request again. Absent, the whole answer is kept.
   */
  storedAnswer?: (answer: z.output<C["output"]>) => unknown;
  /**
   * The operation stores its own run under the request's `Idempotency-Key` (`ask-assistant` and
   * `draft-case-brief`, quality F-1 and F-7): its row, written before the work, answers a retry, so
   * the registry claims nothing for it and its end never waits on a claim a retry took over.
   */
  keyedByRun?: boolean;
  handler(
    ctx: OperationContext,
    input: z.output<C["input"]>,
    ...prepared: Rest
  ): Promise<z.output<C["output"]>>;
}

/**
 * Implements one contract from packages/schemas (contract first, as ts-rest and oRPC do): the
 * registry entry is the contract as declared, with the handler's input and output typed by it.
 */
export function implement<C extends OperationDefinition, P = unknown>(
  contract: C,
  implementation: Implementation<C, P>,
): Operation<C["input"], C["output"]> {
  return { ...contract, ...(implementation as Operation<C["input"], C["output"]>) };
}

/** What one registry call answers (`execute`). */
export interface Executed {
  status: number;
  body: unknown;
  /** The stored answer of an earlier request with the same key. */
  replayed: boolean;
  /**
   * The response's `meta.sync_id` (ADR 0011): the last event sequence the operation wrote, or the
   * Organization's newest when it wrote none; a replay answers the first request's.
   */
  syncId: number;
}

/**
 * What a rehearsal found: the operation's output, whether it (or a re-evaluation it queued)
 * supersedes a Decision or sends one back, and whether it asks someone outside the Organization.
 */
export interface Rehearsal {
  body: unknown;
  superseded: boolean;
  outside: boolean;
}

/** What the gateway needs of the executor: the operation's own checks, run and rolled back. */
export interface GatewayDeps extends ServiceDeps {
  /** Runs the operation as the caller and rolls it back; answers what it found. */
  rehearse(
    op: Operation,
    caller: CallerContext,
    input: Record<string, unknown>,
  ): Promise<Rehearsal>;
  /** A command's preview, through the registry. */
  preview(op: Operation, caller: CallerContext, input: Record<string, unknown>): Promise<unknown>;
  /** An operation of the registry by name. */
  operation(name: string): Operation | undefined;
}

/** What the gateway decided: a Draft to answer with, or the rule an act goes ahead under. */
export type Gated =
  | { drafted: Drafted }
  | { permission: { rule: RuleRef; matched: RuleRef[] } }
  | Record<string, never>;

/**
 * The boundary every call crosses beside its own checks (ADR 0013; ADR 0014, section 1): an App's
 * floor, the gateway for outside callers, sending a Draft, what a rehearsal caused, what the
 * record keeps of a gated or sent act, and an emailed link's use. Implemented by drafts/boundary.ts and given to the
 * executor by `createService`, so the registry imports no feature module (static review S1).
 */
export interface Boundary {
  /** Refuses an App's call outside its floor, before its input is read. */
  floor(op: Operation, app: AppCaller | undefined): void;
  gate(
    deps: GatewayDeps,
    op: Operation,
    caller: CallerContext,
    input: Record<string, unknown>,
  ): Promise<Gated>;
  send(
    deps: GatewayDeps,
    caller: CallerContext,
    input: Record<string, unknown>,
    run: RegistryCall,
  ): Promise<Executed>;
  /** What the rehearsal's transaction so far caused, read before it rolls back. */
  found(ctx: OperationContext): Promise<Omit<Rehearsal, "body">>;
  /** What the record keeps of an act the gateway let through or a sent Draft ran, in its transaction. */
  settle(
    ctx: OperationContext,
    operation: string,
    input: Record<string, unknown>,
    body: unknown,
  ): Promise<void>;
  /**
   * Uses the emailed link a decision came through, in the decision's transaction, so a refusal
   * rolls the use back too (auth/magic-links.ts).
   */
  useLink(
    ctx: OperationContext,
    link: { id: string; caseId: string; requirementId: string },
    signedInAs: string | undefined,
    accessCode?: string,
  ): Promise<void>;
}
