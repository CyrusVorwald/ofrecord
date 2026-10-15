import { describe, expect, it } from "vitest";
import { isPortError } from "../errors.ts";
import {
  type CaptureChannel,
  type FinalSegment,
  segmentProblems,
  type TranscriptionEvent,
  type TranscriptionInput,
  type TranscriptionPort,
  type TranscriptionSession,
  transcriptionDescriptionProblems,
} from "../transcription.ts";

/**
 * What the transcription contract runs against: the adapter, a script of inputs and the final
 * texts they yield, the same script resumed from an offset, and, for an adapter that calls out, the
 * same adapter on a provider that never answers.
 */
export interface TranscriptionFixture {
  port: TranscriptionPort;
  inputs: TranscriptionInput[];
  /** Each final's text, in order. */
  expected: string[];
  /** Resumed at `offsetMs`, `inputs` yield `expected`, every time at or past the offset. */
  resume?: {
    offsetMs: Partial<Record<CaptureChannel, number>>;
    inputs: TranscriptionInput[];
    expected: string[];
  };
  stalled?: TranscriptionPort;
  /** Called after each case, to close servers the fixture opened. */
  close?(): Promise<void>;
}

const OPEN = { language: "en-US" };

/** Every event of `session` until it ends, while `inputs` are written and the session ended. */
async function run(session: TranscriptionSession, inputs: TranscriptionInput[]) {
  const events: TranscriptionEvent[] = [];
  const read = (async () => {
    for await (const e of session.events) events.push(e);
  })();
  for (const input of inputs) await session.write(input);
  await session.end();
  await read;
  return events;
}

const finals = (events: TranscriptionEvent[]): FinalSegment[] =>
  events.flatMap((e) => (e.kind === "final" ? [e.segment] : []));

/** An input of a kind `takes` is not. */
function wrongKind(takes: string): TranscriptionInput {
  if (takes === "audio") return { kind: "transcript", format: "webvtt", body: "WEBVTT\n" };
  return { kind: "audio", channel: 0, pcm: new Uint8Array(320) };
}

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(isPortError(error)).toBe(true);
  return (error as { code: string }).code;
}

/**
 * Behaviour every transcription adapter must show (ADR 0009, section 4). `make` returns a fresh
 * fixture for each case.
 */
export function transcriptionContract(
  name: string,
  make: () => TranscriptionFixture | Promise<TranscriptionFixture>,
) {
  const withFixture = (fn: (f: TranscriptionFixture) => Promise<void>) => async () => {
    const f = await make();
    try {
      await fn(f);
    } finally {
      await f.close?.();
    }
  };

  describe(`${name}: transcription contract`, () => {
    it(
      "describes what it takes and the model it writes with",
      withFixture(async (f) => {
        expect(transcriptionDescriptionProblems(f.port.describe())).toEqual([]);
      }),
    );

    it(
      "yields the script's finals in order, each a well-formed segment, and then ends",
      withFixture(async (f) => {
        const events = await run(f.port.open(OPEN), f.inputs);
        const out = finals(events);
        expect(out.map((s) => s.text)).toEqual(f.expected);
        for (const s of out) expect(segmentProblems(s)).toEqual([]);
        for (const e of events.filter((e) => e.kind === "interim"))
          expect(typeof e.text).toBe("string");
        const starts = out.map((s) => `${s.channel}:${s.startsMs}`);
        expect(new Set(starts).size).toBe(starts.length);
      }),
    );

    it(
      "refuses an input of a kind it does not take, before sending anything",
      withFixture(async (f) => {
        const session = f.port.open(OPEN);
        expect(await refusal(session.write(wrongKind(f.port.describe().takes)))).toBe(
          "invalid_input",
        );
        session.abort();
      }),
    );

    it(
      "refuses a write after end, and one after abort",
      withFixture(async (f) => {
        const ended = f.port.open(OPEN);
        await run(ended, []);
        expect(await refusal(ended.write(f.inputs[0] as TranscriptionInput))).toBe("invalid_input");
        const aborted = f.port.open(OPEN);
        aborted.abort();
        expect(await refusal(aborted.write(f.inputs[0] as TranscriptionInput))).toBe(
          "invalid_input",
        );
      }),
    );

    it(
      "ends its events at once on abort, with no error",
      withFixture(async (f) => {
        const session = f.port.open(OPEN);
        const first = f.inputs[0] as TranscriptionInput;
        await session.write(first);
        session.abort();
        const seen: TranscriptionEvent[] = [];
        for await (const e of session.events) seen.push(e);
        expect(seen.length).toBeLessThanOrEqual(f.expected.length * 50);
      }),
    );

    it(
      "counts every time from the offset it resumes at",
      withFixture(async (f) => {
        if (!f.resume) return;
        const session = f.port.open({ ...OPEN, offsetMs: f.resume.offsetMs });
        const out = finals(await run(session, f.resume.inputs));
        expect(out.map((s) => s.text)).toEqual(f.resume.expected);
        for (const s of out) {
          const offset = s.channel === null ? 0 : (f.resume.offsetMs[s.channel] ?? 0);
          expect(s.startsMs).toBeGreaterThanOrEqual(offset);
        }
      }),
    );

    it(
      "refuses with timeout or provider_error when its provider never answers",
      withFixture(async (f) => {
        if (!f.stalled) return;
        const session = f.stalled.open(OPEN);
        const read = (async () => {
          for await (const _ of session.events);
        })().catch((e: unknown) => e);
        const wrote = Promise.all(f.inputs.slice(0, 2).map((i) => session.write(i))).then(() =>
          session.end(),
        );
        expect(["timeout", "provider_error"]).toContain(await refusal(wrote));
        const ended = await read;
        if (ended) expect(isPortError(ended)).toBe(true);
      }),
      30_000,
    );
  });
}
