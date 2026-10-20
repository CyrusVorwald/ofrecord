import type { FinalSegment, TranscriptionPort } from "@ofrecord/ports";

/**
 * The finals a whole transcript turns into, through the transcription port's `platform` adapter
 * (the transcript contract, section 2): a file it cannot read is refused whole.
 */
export async function transcriptSegments(
  port: TranscriptionPort,
  body: string,
): Promise<FinalSegment[]> {
  const session = port.open({ language: "en-US" });
  const finals: FinalSegment[] = [];
  const reading = (async () => {
    for await (const e of session.events) if (e.kind === "final") finals.push(e.segment);
  })();
  try {
    await session.write({ kind: "transcript", format: "webvtt", body });
    await session.end();
    await reading;
  } catch (error) {
    session.abort();
    await reading.catch(() => undefined);
    throw error;
  }
  return finals;
}
