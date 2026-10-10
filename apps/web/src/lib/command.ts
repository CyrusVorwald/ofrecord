import type { CaseCommandName } from "@ofrecord/schemas";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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

/** An applied command's answer, and the change-feed position its change took. */
type Answered = { result: Result; syncId: string | undefined };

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
      try {
        return await send();
      } catch (error) {
        if (!(error instanceof ApiError && error.code === "in_flight")) throw error;
        await new Promise((resolve) => setTimeout(resolve, IN_FLIGHT_RETRY_MS));
        return send();
      }
    },
    // Pending until the command's own change reaches the store, so the lists it holds change as
    // the button stops saying "Sending"; past ECHO_MS, the answer is applied and the lists read.
    onSuccess: async ({ result, syncId }) => {
      armed.current = null;
      const answered = result.case.id;
      queryClient.removeQueries({ queryKey: keys.casePreviews(answered) });
      const echoed =
        syncId !== undefined && (await replicaOf(queryClient).sync.settle(syncId, ECHO_MS));
      await writeCaseDetail(queryClient, result, syncId);
      const lists = echoed ? ["processes"] : ["cases", "processes"];
      for (const list of lists)
        void queryClient.invalidateQueries({
          queryKey: keys.lists(list, { project_id: projectId }),
        });
      void queryClient.invalidateQueries({
        queryKey: echoed ? keys.waitingCount() : keys.lists("assignments"),
      });
      await queryClient.invalidateQueries(filters.caseLists(answered));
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
    error: mutation.error,
    /** The body last sent, which `error` answers. */
    sent: mutation.variables,
    reset: mutation.reset,
  };
}
