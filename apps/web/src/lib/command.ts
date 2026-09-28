import type { CaseCommandName } from "@ofrecord/schemas";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { ApiError, apiFetch, type Input, type Output } from "./api";
import { writeCaseDetail } from "./case";
import { uuidv7 } from "./ids";
import { filters, keys } from "./keys";

// A command on a case, never applied before the server confirms it (docs/client-architecture.md, write paths).

type Body<N extends CaseCommandName> = Omit<
  Input<N>,
  "project_id" | "case_id" | "expected_version"
>;
/** What every command on a case answers once it is applied. */
type Result = Extract<Output<"decide">, { history_id: string | null }>;

/** How long a request the server still holds is given before it is asked again, once. */
export const IN_FLIGHT_RETRY_MS = 1000;

export function useCommand<N extends CaseCommandName>(
  command: N,
  { projectId, caseId }: { projectId: string; caseId: string },
) {
  const queryClient = useQueryClient();
  // The key lives as long as the body; the version a judgement is sent against is not the body.
  const armed = useRef<{ key: string; body: string } | null>(null);

  const mutation = useMutation({
    // A command sent offline fails at once rather than waiting to replay (ADR 0003).
    networkMode: "always",
    mutationFn: async (input: Input<N>): Promise<Result> => {
      const { expected_version: _version, ...rest } = input as Record<string, unknown>;
      const body = JSON.stringify(rest);
      if (armed.current?.body !== body) armed.current = { key: uuidv7(), body };
      const { key } = armed.current;
      const send = () => apiFetch(command, input, { idempotencyKey: key }) as Promise<Result>;
      try {
        return await send();
      } catch (error) {
        if (!(error instanceof ApiError && error.code === "in_flight")) throw error;
        await new Promise((resolve) => setTimeout(resolve, IN_FLIGHT_RETRY_MS));
        return send();
      }
    },
    onSuccess: async (result) => {
      armed.current = null;
      queryClient.removeQueries({ queryKey: keys.casePreviews(caseId) });
      await writeCaseDetail(queryClient, result);
      void queryClient.invalidateQueries({
        queryKey: keys.lists("cases", { project_id: projectId }),
      });
      void queryClient.invalidateQueries({ queryKey: keys.lists("assignments") });
      await queryClient.invalidateQueries(filters.caseLists(caseId));
    },
    onError: async (error) => {
      if (!(error instanceof ApiError) || error.code === "network") return;
      // A conflict and a lost answer end the key: the case moved, or the command was applied.
      if (error.code === "conflict" || error.code === "answer_lost") armed.current = null;
      if (error.current) await writeCaseDetail(queryClient, error.current);
      void queryClient.invalidateQueries({ queryKey: keys.caseDetail(caseId) });
    },
  });

  return {
    /** Resolves to the answer, or to null when the command failed, whose reason is in `error`. */
    send: (body: Body<N>, options: { expectedVersion?: number } = {}) =>
      mutation
        .mutateAsync({
          ...body,
          project_id: projectId,
          case_id: caseId,
          ...(options.expectedVersion === undefined
            ? {}
            : { expected_version: options.expectedVersion }),
        } as Input<N>)
        .catch(() => null),
    isPending: mutation.isPending,
    error: mutation.error,
  };
}
