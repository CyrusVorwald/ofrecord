import type { CaseCommandName } from "@ofrecord/schemas";
import {
  notifyManager,
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useRef } from "react";
import { ApiError, apiFetch, type Input, type Output } from "./api";
import { writeCaseDetail } from "./case";
import { uuidv7 } from "./ids";
import { filters, keys } from "./keys";
import { replicaOf } from "./replica";
import { ECHO_MS } from "./sync";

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

/** An applied command's answer, and the change-feed position its change took. */
type Answered = { result: Result; syncId: string | undefined };

/**
 * The lists whose membership only the server can judge, a Project's cases and every list of
 * assignments, move with the command's own change once the delta brings it, asked for at once;
 * when it does not arrive within ECHO_MS, or the store holds nothing, they are read again.
 */
async function readUnjudged(queryClient: QueryClient, projectId: string, syncId?: string) {
  const echoed =
    syncId !== undefined && (await replicaOf(queryClient).sync.settle(syncId, ECHO_MS));
  if (echoed) return;
  void queryClient.invalidateQueries({ queryKey: keys.lists("cases", { project_id: projectId }) });
  void queryClient.invalidateQueries({ queryKey: keys.lists("assignments") });
}

export function useCommand<N extends CommandName>(
  command: N,
  { projectId, caseId }: { projectId: string; caseId?: string },
) {
  const queryClient = useQueryClient();
  // The key lives as long as the body, until the server stores an answer to it; the version a
  // judgement is sent against is not the body.
  const armed = useRef<{ key: string; body: string } | null>(null);

  const mutation = useMutation({
    // A command sent offline fails at once rather than waiting to replay (ADR 0003).
    networkMode: "always",
    mutationFn: async (input: Input<N>): Promise<Answered> => {
      const { expected_version: _version, ...rest } = input as Record<string, unknown>;
      const body = JSON.stringify(rest);
      if (armed.current?.body !== body) armed.current = { key: uuidv7(), body };
      const { key } = armed.current;
      let syncId: string | undefined;
      const send = async () => ({
        result: (await apiFetch(command, input, {
          idempotencyKey: key,
          onSyncId: (id) => (syncId = id),
        })) as Result,
        syncId,
      });
      return retryInFlight(send);
    },
    // The answer is the server's, confirmed: the case and the assignments it closed go into the
    // store at its change-feed position, and "Sending" ends at once. What only the server can judge
    // arrives with the delta, asked for now; past ECHO_MS without it, those lists are read again.
    onSuccess: async ({ result, syncId }) => {
      armed.current = null;
      const answered = result.case.id;
      queryClient.removeQueries({ queryKey: keys.casePreviews(answered) });
      // Asked before the answer is held, which would place an empty store's cursor at it.
      void readUnjudged(queryClient, projectId, syncId);
      await writeCaseDetail(queryClient, result, syncId);
      if (syncId !== undefined) replicaOf(queryClient).store.confirm(result, syncId);
      void queryClient.invalidateQueries({
        queryKey: keys.lists("processes", { project_id: projectId }),
      });
      void queryClient.invalidateQueries({ queryKey: keys.waitingCount() });
      void queryClient.invalidateQueries(filters.caseLists(answered));
      // Ends once the cache has told the screen of the answer, so what follows a send, such as
      // focus on what it changed, finds the answer drawn.
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    },
    onError: async (error) => {
      if (!(error instanceof ApiError) || error.code === "network") return;
      // Every answer the server stored ends the key, so the next press is judged afresh; it stores
      // none for a server failure, a request still in flight, or an answer the app cannot read.
      const stored =
        error.status < 500 && error.code !== "in_flight" && error.code !== "unreadable";
      if (stored) armed.current = null;
      if (error.current) await writeCaseDetail(queryClient, error.current);
      if (!caseId) return;
      // A confirmation worked out for the case as it was is asked for again before the next press.
      if (error.code === "conflict")
        queryClient.removeQueries({ queryKey: keys.casePreviews(caseId) });
      void queryClient.invalidateQueries({ queryKey: keys.caseDetail(caseId) });
    },
  });

  return {
    /** Resolves to the answer, or to null when the command failed, whose reason is in `error`. */
    send: (body: Body<N>, options: { expectedVersion?: number } = {}): Promise<Result | null> =>
      mutation
        .mutateAsync({
          ...body,
          project_id: projectId,
          ...(caseId === undefined ? {} : { case_id: caseId }),
          ...(options.expectedVersion === undefined
            ? {}
            : { expected_version: options.expectedVersion }),
        } as Input<N>)
        .then(({ result }) => result)
        .catch(() => null),
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    error: mutation.error,
    /** The body last sent, which `error` answers. */
    sent: mutation.variables,
    reset: mutation.reset,
  };
}
