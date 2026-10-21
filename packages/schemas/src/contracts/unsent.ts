import { z } from "zod";
import { since } from "../api-versions.ts";
import { instant, oneFieldSet, rowId } from "../inputs.ts";
import { UNSENT_TEXT_MAX } from "../limits.ts";
import { contract } from "../registry.ts";

/**
 * Unsent words (wave 4; docs/api-surface.md, Collaboration): what a person typed in a comment, a
 * reply, a decision's reason, or a Return's own asks and has not sent, or the values of a Process's
 * intake form before the case is started (wave 7), kept on the server so it survives a reload and
 * follows them to another device, as Slack keeps drafts. The caller's own
 * alone, never part of the record, an event anyone else reads, or an Audit package; deleted when
 * sent or cleared, and purged 30 days after it last changed. Both writes are soft.
 */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const place = z
  .string()
  .regex(
    new RegExp(
      `^(comment|reply:${UUID}|reason:[A-Za-z0-9_-]{1,100}|asks:[A-Za-z0-9_-]{1,100}|intake)$`,
    ),
    "That is not a place a comment, a reason, an ask, or an intake form is written.",
  )
  .meta({ id: "UnsentPlace" });

/** A case, a Record, or a Process whose intake form is being filled, exactly one. */
const subject = {
  case_id: rowId.optional(),
  record_id: rowId.optional(),
  process_id: since(rowId.optional(), "2026-10-21"),
};
type Named = {
  case_id?: string | undefined;
  record_id?: string | undefined;
  process_id?: string | undefined;
};
const oneSubject = (input: Named) =>
  [input.case_id, input.record_id, input.process_id].filter((v) => v !== undefined).length === 1;
const subjectError = { message: "Name one case, record, or process.", path: ["case_id"] };
/** A Process's one place is its intake form; a case's and a Record's are their fields. */
const placeFits = (input: Named & { place: string }) =>
  (input.process_id !== undefined) === (input.place === "intake");
const placeError = {
  message: "A process's unsent words are its intake form's, at the place intake.",
  path: ["place"],
};

const UnsentText = z
  .object({
    case_id: z.string().nullable(),
    record_id: z.string().nullable(),
    process_id: since(z.string().nullable(), "2026-10-21"),
    place: z.string(),
    /** What was typed; empty once it was sent or cleared. */
    body: z.string(),
    /** When it last changed; null once it was sent or cleared. */
    updated_at: z.string().nullable(),
  })
  .meta({ id: "UnsentText" });

const soft = {
  kind: "write",
  tier: 1,
  permissions: [],
  // A person's own unsent words change no record.
  archived: "allowed",
} as const;

export const listUnsentTexts = contract({
  name: "list-unsent-texts",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/unsent-texts",
  input: oneFieldSet(
    z.strictObject(subject).refine(oneSubject, subjectError),
    ["case_id"],
    ["record_id"],
    ["process_id"],
  ),
  output: z.object({ items: z.array(UnsentText) }),
  permissions: [],
  description:
    "What the caller typed on a case, a record, or a process's intake form and has not sent: a comment, replies, reasons, and asks, each by its place, or the form's values. Only the caller's own, and only on a case, record, or process they can read.",
});

export const saveUnsentText = contract({
  ...soft,
  name: "save-unsent-text",
  group: "collaboration",
  method: "POST",
  path: "/unsent-texts",
  input: oneFieldSet(
    z
      .strictObject({
        ...subject,
        place,
        body: z
          .string()
          .max(UNSENT_TEXT_MAX, `Unsent text is at most ${UNSENT_TEXT_MAX} characters.`),
        /**
         * When the caller's device made this change, as Slack's `client_last_updated_ts`: a save
         * older than the one kept is ignored, so a save that lands after the words were sent cannot
         * bring them back. The server's clock when absent.
         */
        client_at: instant.optional(),
      })
      .refine(oneSubject, subjectError)
      .refine(placeFits, placeError),
    ["case_id"],
    ["record_id"],
    ["process_id"],
  ),
  output: UnsentText,
  description:
    "Keeps what the caller has typed and not sent at one place on a case or a record, or a process's intake form's values as JSON at the place intake, for them alone, so it survives a reload and follows them to another device. A blank body clears it; starting a case clears the intake form's. A save whose `client_at` is older than the one kept changes nothing, and the answer is what is kept. Nothing on the record changes, and no one else is told.",
});

export const unsentContracts = [listUnsentTexts, saveUnsentText];
