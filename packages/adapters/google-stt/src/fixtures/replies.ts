import {
  boolField,
  floatField,
  intField,
  message,
  messageField,
  stringField,
} from "../protobuf.ts";

/**
 * Speech-to-Text v2's `StreamingRecognizeResponse`s, as the test server sends them.
 *
 * Drafted, since no Google credential is held to record them, from the documented proto
 * (`google/cloud/speech/v2/cloud_speech.proto`, read 2026-10-15): `results` is field 6, each
 * `StreamingRecognitionResult` with `alternatives` 1 (`transcript` 1, `confidence` 2), `is_final` 2,
 * `stability` 3, `result_end_offset` 4 (a `Duration`, `seconds` 1 and `nanos` 2), `channel_tag` 5,
 * and `language_code` 6; `speech_event_type` is field 3 and `metadata` 5. A recorded exchange
 * replaces them once a developer project's terms allow one (OPEN_QUESTIONS.md, question 34).
 */
function result(transcript: string, isFinal: boolean, endMs: number): Uint8Array {
  const offset = messageField(
    4,
    intField(1, Math.floor(endMs / 1000)),
    intField(2, (endMs % 1000) * 1_000_000),
  );
  return messageField(
    6,
    messageField(1, stringField(1, transcript), floatField(2, 0.92)),
    boolField(2, isFinal),
    ...(isFinal ? [] : [floatField(3, 0.6)]),
    offset,
    stringField(6, "en-us"),
  );
}

/** A response with one result, and the metadata and event fields a real one carries beside it. */
export const response = (transcript: string, isFinal: boolean, endMs: number) =>
  message(result(transcript, isFinal, endMs), intField(3, 0), messageField(5));

/**
 * One final response written out byte by byte, so the reader is checked against bytes the
 * adapter's own writer did not make: "Hello." final, ending at 1.5 seconds.
 */
export const handWritten = Uint8Array.from([
  0x32,
  0x1b, // results (6), 27 bytes
  0x0a,
  0x0d, // alternatives (1), 13 bytes
  0x0a,
  0x06,
  0x48,
  0x65,
  0x6c,
  0x6c,
  0x6f,
  0x2e, // transcript "Hello."
  0x15,
  0x00,
  0x00,
  0x40,
  0x3f, // confidence 0.75
  0x10,
  0x01, // is_final true
  0x22,
  0x08,
  0x08,
  0x01,
  0x10,
  0x80,
  0xca,
  0xb5,
  0xee,
  0x01, // result_end_offset 1 s 500,000,000 ns
]);
