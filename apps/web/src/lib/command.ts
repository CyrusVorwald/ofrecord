import type { CaseCommandName, Issue } from "@ofrecord/schemas";
import { operations } from "@ofrecord/schemas/operations";
import {
  notifyManager,
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useRef } from "react";
import { ApiError, apiFetch, type Input, isTransient, type Output } from "./api";
import { writeCaseDetail } from "./case";
import { useAnswer } from "./form-answer";
import { uuidv7 } from "./ids";
import { filters, type KeyFilters, keys } from "./keys";
import { replicaOf } from "./replica";
import { ECHO_MS } from "./sync";
import { say } from "./toasts";
import { refusedSentence, useShown } from "./writes";

// A command, never applied before the server confirms it (docs/client-architecture.md, write paths).

/** A command on a case, or `start-case`, which has no case until it answers. */
type CommandName = CaseCommandName | "start-case";
export type Body<N extends CommandName> = Omit<
  Input<N>,
  "project_id" | "case_id" | "expected_version"
>;
/** What every command answers once it is applied: the case as it now stands. */
export type Result = Extract<Output<"decide">, { history_id: string | null }>;

/** How long a request the server still holds is given before it is asked again, once. */
export const IN_FLIGHT_RETRY_MS = 1000;

/** Sends once, and once more after `IN_FLIGHT_RETRY_MS` when the server still holds the first. */
export async function retryInFlight<R>(send: () => Promise<R>): Promise<R> {
  try {
    return await send();
  } catch (error) {
    if (!(error instanceof ApiError && error.code === "in_flight")) throw error;
    await new Promise((resolve) => setTimeout(resolve, IN_FLIGHT_RETRY_MS));
    return send();
  }
}

/** The commands sent against the case's version the caller's screen showed (`versioned`). */
type VersionedCommand = {
  [N in CommandName]: (typeof operations)[N] extends { versioned: true } ? N : never;
}[CommandName];

/**
 * The case's version a command is sent against: required of a versioned command, and none for
 * the rest. A caller naming a union of commands passes it always; only a versioned one sends it.
 */
type VersionOf<N extends CommandName> = N extends VersionedCommand
  ? { version: number }
  : { version?: undefined };

const isVersioned = (command: CommandName) =>
  (operations[command] as { versioned?: true }).versioned === true;

/**
 * Where a command goes and what it sends: its body, under the case, and for a versioned command
 * against `version`, the one the caller's screen showed, since a judgement is of what the person
 * saw (runtime R1-6).
 */
export const commandInput = <N extends CommandName>(
  command: N,
  body: Body<N>,
  to: { projectId: string; caseId?: string | undefined; version?: number | undefined },
) =>
  ({
    ...body,
    project_id: to.projectId,
    ...(to.caseId === undefined ? {} : { case_id: to.caseId }),
    ...(to.version === undefined || !isVersioned(command) ? {} : { expected_version: to.version }),
  }) as Input<N>;

/** An applied command's answer, and whether its own change reached the store in time. */
export interface Answered {
  result: Result;
  echoed: Promise<boolean>;
}

/**
 * A command's request: it sends, tells `onSyncId` the feed position its answer reflects, and
 * resolves to the case as the command left it.
 */
export type CommandRequest = (onSyncId: (syncId: string) => void) => Promise<Result>;

/** `command` with `input` under `key`, sent once more when the server still holds the first. */
export const commandRequest =
  <N extends CommandName>(
    command: N,
    input: Input<N>,
    key: string,
    problems?: readonly Issue[],
  ): CommandRequest =>
  (onSyncId) =>
    retryInFlight(() =>
      apiFetch(command, input, {
        idempotencyKey: key,
        onSyncId,
        ...(problems?.length ? { problems } : {}),
      }),
    ) as Promise<Result>;

/**
 * The sync id of an answer that names no feed position: a replayed `send-draft`, which the server
 * answers from the Draft without reading the feed (drafts/send.ts).
 */
const NO_POSITION = "0";

/**
 * Sends one command by `request`, the one path every command takes, a single one, a bulk action's,
 * or a Draft's send (docs/client-architecture.md, Write paths). The answer is the server's,
 * confirmed: the case's previews are dropped, the case goes into its cache entry, and each
 * assignment it closed leaves the store at the answer's position; the wait for its own change is
 * asked for first, which holding the answer would otherwise make look arrived. An answer with no
 * position confirms nothing and waits for nothing, so what only the server can judge is read again.
 * After any other answer but a network failure the case, `caseId`, is read again, as it now stands
 * where the refusal carries it, and a conflict drops its previews.
 */
export async function sendCommand(
  queryClient: QueryClient,
  request: CommandRequest,
  caseId: string | undefined,
): Promise<Answered> {
  let syncId: string | undefined;
  try {
    const result = await request((id) => {
      syncId = id === NO_POSITION ? undefined : id;
    });
    const { sync, store } = replicaOf(queryClient);
    const echoed = syncId === undefined ? Promise.resolve(false) : sync.settle(syncId, ECHO_MS);
    queryClient.removeQueries({ queryKey: keys.casePreviews(result.case.id) });
    await writeCaseDetail(queryClient, result);
    if (syncId !== undefined) store.confirm(result, syncId);
    return { result, echoed };
  } catch (error) {
    if (error instanceof ApiError && error.code !== "network")
      await readRefused(queryClient, error, caseId);
    throw error;
  }
}

/** A refused command's case, as the refusal carries it, read again, its previews gone on a conflict. */
async function readRefused(queryClient: QueryClient, error: ApiError, caseId: string | undefined) {
  if (error.current) await writeCaseDetail(queryClient, error.current);
  if (!caseId) return;
  if (error.code === "conflict") queryClient.removeQueries({ queryKey: keys.casePreviews(caseId) });
  void queryClient.invalidateQueries({ queryKey: keys.caseDetail(caseId) });
}

/**
 * What applied commands read again, once for the lot: each Project's processes and each case's own
 * lists at once; then, when any change did not reach the store within ECHO_MS, the lists whose
 * membership only the server can judge, a Project's cases and every list of assignments.
 */
export async function readAfter(queryClient: QueryClient, sent: readonly Answered[]) {
  const invalidate = (filter: KeyFilters) => queryClient.invalidateQueries(filter);
  const projects = [...new Set(sent.map((s) => s.result.case.project_id))];
  const reads = [
    ...projects.map((project_id) =>
      invalidate({ queryKey: keys.lists("processes", { project_id }) }),
    ),
    ...sent.map((s) => invalidate(filters.caseLists(s.result.case.id))),
    // The reader's own decision moves where their Inbox asks stand and what they returned (wave 7).
    invalidate({ queryKey: keys.lists("inbox-standings") }),
    invalidate({ queryKey: keys.lists("inbox-reminders") }),
    invalidate({ queryKey: keys.lists("assignments", { returned: true }) }),
    invalidate({ queryKey: keys.lists("work-signals") }),
  ];
  if (!(await Promise.all(sent.map((s) => s.echoed))).every(Boolean)) {
    reads.push(invalidate({ queryKey: keys.lists("assignments") }));
    for (const project_id of projects)
      reads.push(invalidate({ queryKey: keys.lists("cases", { project_id }) }));
  }
  await Promise.all(reads);
}

export function useCommand<N extends CommandName>(
  command: N,
  {
    projectId,
    caseId,
    version,
    onRefused,
  }: {
    projectId: string;
    caseId?: string;
    /** Hears a refusal with the input it answered, even once the control that sent it has gone. */
    onRefused?: (error: ApiError, input: Input<N>) => void;
  } & VersionOf<N>,
) {
  const queryClient = useQueryClient();
  const shown = useShown();
  // The key lives as long as the body, until the server stores an answer to it; the version a
  // judgement is sent against is not the body.
  const armed = useRef<{ key: string; body: string } | null>(null);
  // What the form's own check found in the body it sends now, refused beside its contract's.
  const found = useRef<readonly Issue[]>([]);

  const mutation = useMutation({
    // A command sent offline fails at once rather than waiting to replay (ADR 0003).
    networkMode: "always",
    mutationFn: (input: Input<N>) => {
      const { expected_version: _version, ...rest } = input as Record<string, unknown>;
      const body = JSON.stringify(rest);
      if (armed.current?.body !== body) armed.current = { key: uuidv7(), body };
      return sendCommand(
        queryClient,
        commandRequest(command, input, armed.current.key, found.current),
        (input as { case_id?: string }).case_id,
      );
    },
    // "Sending" ends at once; what only the server can judge arrives with the delta, asked for now.
    onSuccess: async (sent) => {
      armed.current = null;
      void readAfter(queryClient, [sent]);
      // Ends once the cache has told the screen of the answer, so what follows a send, such as
      // focus on what it changed, finds the answer drawn.
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    },
    onError: (error, input) => {
      if (error instanceof ApiError) onRefused?.(error, input);
      // Once the control that sent it has gone, the refusal is said in a toast, as a soft write's
      // is, since nothing else on the screen can say it (Write paths).
      if (!shown.current) say(refusedSentence(error));
      // Every answer the server stored ends the key, so the next press is judged afresh; it stores
      // none for a network or server failure, a limit's 429, a request still in flight, or an
      // answer the app cannot read.
      if (!(error instanceof ApiError) || error.code === "network") return;
      if (
        !isTransient(error as unknown) &&
        error.code !== "in_flight" &&
        error.code !== "unreadable"
      )
        armed.current = null;
    },
  });

  const answer = useAnswer(mutation.error);
  return {
    /** Resolves to the answer, or to null when the command failed, whose reason is in `error`. */
    send: (
      body: Body<N>,
      {
        problems = [],
      }: {
        /** What the form's own check found, such as an intake form's values (owner, 24 October). */
        problems?: readonly Issue[];
      } = {},
    ): Promise<Result | null> => {
      found.current = problems;
      return mutation
        .mutateAsync(commandInput(command, body, { projectId, caseId, version }))
        .then(({ result }) => result)
        .catch(() => null);
    },
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    /**
     * Why it was refused: the browser's refusal at once, with what the server's dry run found
     * merged in as it arrives (owner, 24 October).
     */
    error: answer,
    /** The body last sent, which `error` answers. */
    sent: mutation.variables,
    reset: mutation.reset,
  };
}
