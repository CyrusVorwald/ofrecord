import type { commandBodies } from "@ofrecord/schemas";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { uuidv7 } from "./ids";
import { keys } from "./keys";

/**
 * Commands that change a Case's legal state are server-authoritative: never applied optimistically and
 * never undone client-side. A command is armed once (the idempotency key is minted then) and the same
 * key is sent on every attempt, so a retry after a committed write cannot decide twice. The control
 * shows pending until the server answers; on success the canonical Case from the response is written
 * to the cache; on a version conflict the server's current Case replaces the stale one.
 */

/** The commands a Case takes after it starts; the bodies live in the schemas package. */
export type CommandName = Exclude<keyof typeof commandBodies, "start-case">;

export interface CommandInput<P> {
  projectId: string;
  caseId: string;
  /** The Case version the client last saw; required on judgement commands, ignored on others. */
  expectedVersion?: number;
  payload: P;
}

export interface CommandResult<C> {
  case: C;
  history_id: string;
  xid: string;
}

export class CommandRefused extends Error {
  readonly status: number;
  readonly current: unknown;
  constructor(status: number, message: string, current?: unknown) {
    super(message);
    this.status = status;
    this.current = current;
  }
}

async function postCommand<P, C>(
  command: CommandName,
  input: CommandInput<P>,
  idempotencyKey: string,
): Promise<CommandResult<C>> {
  const body: Record<string, unknown> = { ...(input.payload as Record<string, unknown>) };
  if (input.expectedVersion !== undefined) body.expected_version = input.expectedVersion;
  const response = await fetch(
    `/api/v1/projects/${input.projectId}/cases/${input.caseId}/${command}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
      body: JSON.stringify(body),
    },
  );
  if (!response.ok) {
    const parsed = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
      current?: unknown;
    };
    throw new CommandRefused(
      response.status,
      parsed.error?.message ?? "The command was refused.",
      parsed.current,
    );
  }
  return (await response.json()) as CommandResult<C>;
}

export function useCommand<P, C>(command: CommandName) {
  const queryClient = useQueryClient();
  const armedKey = useRef<string | null>(null);

  const mutation = useMutation({
    mutationFn: (input: CommandInput<P>) => {
      armedKey.current ??= uuidv7();
      return postCommand<P, C>(command, input, armedKey.current);
    },
    onSuccess: (result, input) => {
      armedKey.current = null;
      queryClient.setQueryData(keys.case(input.caseId), result.case);
      void queryClient.invalidateQueries({ queryKey: keys.cases() });
      void queryClient.invalidateQueries({ queryKey: keys.assignments() });
    },
    onError: (error, input) => {
      if (error instanceof CommandRefused && error.status === 409) {
        armedKey.current = null;
        if (error.current !== undefined)
          queryClient.setQueryData(keys.case(input.caseId), error.current);
      }
    },
  });

  return {
    ...mutation,
    /** Forget the armed key so the next attempt is a new command, for example after the user edits input. */
    disarm: () => {
      armedKey.current = null;
    },
  };
}
