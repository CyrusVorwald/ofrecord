import { useMutation, useQueryClient } from "@tanstack/react-query";
import { uuidv7 } from "./ids";

/**
 * Commands that change a Case's legal state (decide, waive, add or remove a Requirement, close) are
 * server-authoritative: never applied optimistically, never undone client-side. The hook posts the
 * command with a client-generated idempotency key and the version the client last saw, shows pending on
 * the control that issued it, and on success writes the canonical Case the server returned into the cache.
 * Soft data (comments, drafts, view preferences) uses ordinary optimistic mutations elsewhere.
 */

export interface CommandRequest<P> {
  caseId: string;
  command: string;
  expectedVersion: number;
  payload: P;
}

export interface CommandResult<C> {
  case: C;
  historyId: string;
}

export class CommandRefused extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly current?: unknown,
  ) {
    super(message);
  }
}

async function postCommand<P, C>(request: CommandRequest<P>): Promise<CommandResult<C>> {
  const response = await fetch(`/api/v1/cases/${request.caseId}:${request.command}`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": uuidv7() },
    body: JSON.stringify({ expectedVersion: request.expectedVersion, ...request.payload }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
      current?: unknown;
    };
    throw new CommandRefused(
      response.status,
      body.error?.message ?? "The command was refused.",
      body.current,
    );
  }
  return (await response.json()) as CommandResult<C>;
}

export function useCommand<P, C>(command: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: Omit<CommandRequest<P>, "command">) =>
      postCommand<P, C>({ ...request, command }),
    onSuccess: (result, request) => {
      queryClient.setQueryData(["case", request.caseId], result.case);
      void queryClient.invalidateQueries({ queryKey: ["cases"] });
      void queryClient.invalidateQueries({ queryKey: ["assignments"] });
    },
  });
}
