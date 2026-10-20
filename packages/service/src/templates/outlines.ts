import type { Outline } from "@ofrecord/schemas";

/**
 * The minutes Outline the templates share (ADR 0016, section 7): who attended, what was discussed,
 * what was decided, and what each person agreed to do, each section citing the transcript.
 */
export const minutesOutline = (id: string, name: string): Outline => ({
  id,
  kind: "minutes",
  name,
  sections: [
    { heading: "Attendees", instruction: "Who attended, by name." },
    { heading: "Discussed", instruction: "What was discussed, citing the transcript." },
    { heading: "Decided", instruction: "What was decided, and by whom." },
    { heading: "Actions", instruction: "What each person agreed to do, and by when." },
  ],
});
