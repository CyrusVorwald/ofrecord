import {
  boolField,
  decode,
  embedded,
  intField,
  message,
  messageField,
  bytesField as rawBytes,
  scalar,
  stringField,
  text,
} from "./protobuf.ts";

/**
 * Speech-to-Text v2's streaming messages (`google.cloud.speech.v2`, cloud_speech.proto), the fields
 * the adapter sends and reads by number: a `StreamingRecognizeRequest` with the recognizer and
 * `streaming_config` first, then one with `audio` per frame; a `StreamingRecognizeResponse`'s
 * `results`, each with its best alternative, `is_final`, and `result_end_offset`.
 */
export const CHIRP = {
  /** The model, pinned. */
  model: "chirp_3",
  /** The SaaS location (DECISIONS.md, ADR 0009 group), and its regional host. */
  location: "us",
  host: "us-speech.googleapis.com",
  path: "/google.cloud.speech.v2.Speech/StreamingRecognize",
} as const;

/** `LINEAR16` in `ExplicitDecodingConfig.AudioEncoding`. */
const LINEAR16 = 1;

/**
 * The inline recognizer `_`: its whole configuration travels in the request, so no recognizer
 * resource, with logging or a model of its own, can be named in its place.
 */
export const recognizerOf = (project: string) =>
  `projects/${project}/locations/${CHIRP.location}/recognizers/_`;

/** The first request: the recognizer, Chirp 3, 16 kHz mono LINEAR16, punctuation, interim results. */
export function configRequest(project: string, language: string): Uint8Array {
  const decoding = messageField(8, intField(1, LINEAR16), intField(2, 16_000), intField(3, 1));
  const features = messageField(2, boolField(4, true));
  const config = messageField(
    1,
    features,
    decoding,
    stringField(9, CHIRP.model),
    stringField(10, language),
  );
  const streaming = messageField(2, boolField(2, true));
  return message(stringField(3, recognizerOf(project)), messageField(6, config, streaming));
}

/** A request carrying one frame of audio. */
export const audioRequest = (pcm: Uint8Array) => message(rawBytes(5, pcm));

/** One result of a response: its best alternative's text, whether it is final, and its end. */
export interface StreamingResult {
  transcript: string;
  isFinal: boolean;
  /** Milliseconds from the start of the stream's audio. */
  endMs: number;
}

/** A `google.protobuf.Duration` in milliseconds. */
function durationMs(bytes: Uint8Array | undefined): number {
  if (!bytes) return 0;
  const d = decode(bytes);
  return scalar(d, 1) * 1000 + Math.floor(scalar(d, 2) / 1_000_000);
}

/** The results of one `StreamingRecognizeResponse`; throws `ProtobufError` when it is malformed. */
export function resultsOf(response: Uint8Array): StreamingResult[] {
  return embedded(decode(response), 6).map((result) => {
    const r = decode(result);
    const [best] = embedded(r, 1);
    return {
      transcript: best ? text(decode(best), 1) : "",
      isFinal: scalar(r, 2) === 1,
      endMs: durationMs(embedded(r, 4)[0]),
    };
  });
}
