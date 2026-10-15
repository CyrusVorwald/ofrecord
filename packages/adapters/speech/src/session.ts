import {
  eventStream,
  PortError,
  refuseInput,
  type TranscriptionDescription,
  type TranscriptionEvent,
  type TranscriptionInput,
  type TranscriptionSession,
  transcriptionInputProblems,
} from "@ofrecord/ports";

/** Pushes one event into a session's stream. */
export type Push = (event: TranscriptionEvent) => void;

/**
 * A session for an adapter that answers in process, calling nothing: each input is checked against
 * the port's limits and handled at once, so a write resolves as soon as it is handled.
 */
export function inProcessSession(
  takes: TranscriptionDescription["takes"],
  handle: (input: TranscriptionInput, push: Push) => void,
  finish: (push: Push) => void = () => undefined,
): TranscriptionSession {
  const stream = eventStream<TranscriptionEvent>();
  let open = true;
  const push: Push = (e) => stream.push(e);
  return {
    events: stream,
    async write(input) {
      if (!open) throw new PortError("invalid_input", "The session has ended.");
      refuseInput(transcriptionInputProblems(takes, input));
      handle(input, push);
    },
    async end() {
      if (!open) return;
      open = false;
      finish(push);
      stream.close();
    },
    abort() {
      open = false;
      stream.drop();
    },
  };
}
