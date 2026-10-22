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
 * texts they yield, for an adapter that resumes the same script from an offset, and, for an adapter
 * that calls out, the same adapter on a provider that never answers.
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

/** What only some fixtures give, which the case that needs it reads. */
function given<K extends "resume" | "stalled">(f: TranscriptionFixture, key: K) {
  const value = f[key];
  if (!value) throw new Error(`The fixture gives no ${key}.`);
  return value as NonNullable<TranscriptionFixture[K]>;
}

/**
 * Behaviour every transcription adapter must show (ADR 0009, section 4). `make` returns a fresh
 * fixture for each case. `resumes`, for an adapter that counts from an offset, and `stalls`, for one
 * that calls out, register the cases that need `resume` and `stalled`; no other adapter runs them.
 */
export function transcriptionContract(
  name: string,
  make: () => TranscriptionFixture | Promise<TranscriptionFixture>,
  { resumes = false, stalls = false }: { resumes?: boolean; stalls?: boolean } = {},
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
      "gives a resumed script exactly when run with resumes, and a stalled provider exactly when run with stalls",
      withFixture(async (f) => {
        expect(f.resume !== undefined, "resume").toBe(resumes);
        expect(f.stalled !== undefined, "stalled").toBe(stalls);
      }),
    );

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
      "ends its events at once on abort, with no error, dropping every final not yet read",
      withFixture(async (f) => {
        const session = f.port.open(OPEN);
        for (const input of f.inputs) await session.write(input);
        session.abort();
        const seen: TranscriptionEvent[] = [];
        const read = (async () => {
          for await (const e of session.events) seen.push(e);
        })();
        const late = new Promise((_, reject) =>
          setTimeout(() => reject(new Error("The events did not end after abort.")), 2000),
        );
        await Promise.race([read, late]);
        expect(seen).toEqual([]);
      }),
    );

    if (resumes)
      it(
        "counts every time from the offset it resumes at",
        withFixture(async (f) => {
          const resume = given(f, "resume");
          const session = f.port.open({ ...OPEN, offsetMs: resume.offsetMs });
          const out = finals(await run(session, resume.inputs));
          expect(out.map((s) => s.text)).toEqual(resume.expected);
          for (const s of out) {
            const offset = s.channel === null ? 0 : (resume.offsetMs[s.channel] ?? 0);
            expect(s.startsMs).toBeGreaterThanOrEqual(offset);
          }
        }),
      );

    if (stalls)
      it(
        "refuses with timeout or provider_error when its provider never answers",
        withFixture(async (f) => {
          const session = given(f, "stalled").open(OPEN);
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
