import { z } from "zod";
import { instant, oneFieldSet, rowId } from "../inputs.ts";
import { UNSENT_TEXT_MAX } from "../limits.ts";
import { contract } from "../registry.ts";

/**
 * Unsent words (wave 4; docs/api-surface.md, Collaboration): what a person typed in a comment, a
 * reply, a decision's reason, or a Return's own asks and has not sent, kept on the server so it
 * survives a reload and follows them to another device, as Slack keeps drafts. The caller's own
 * alone, never part of the record, an event anyone else reads, or an Audit package; deleted when
 * sent or cleared, and purged 30 days after it last changed. Both writes are soft.
 */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const place = z
  .string()
  .regex(
    new RegExp(`^(comment|reply:${UUID}|reason:[A-Za-z0-9_-]{1,100}|asks:[A-Za-z0-9_-]{1,100})$`),
    "That is not a place a comment, a reason, or an ask is written.",
  )
  .meta({ id: "UnsentPlace" });

/** A case or a Record, exactly one. */
const subject = {
  case_id: rowId.optional(),
  record_id: rowId.optional(),
};
const oneSubject = <T extends { case_id?: string | undefined; record_id?: string | undefined }>(
  input: T,
) => (input.case_id === undefined) !== (input.record_id === undefined);
const subjectError = { message: "Name a case or a record, not both.", path: ["case_id"] };

const UnsentText = z
  .object({
    case_id: z.string().nullable(),
    record_id: z.string().nullable(),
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
  ),
  output: z.object({ items: z.array(UnsentText) }),
  permissions: [],
  description:
    "What the caller typed on a case or a record and has not sent: a comment, replies, reasons, and asks, each by its place. Only the caller's own, and only on a case or record they can read.",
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
      .refine(oneSubject, subjectError),
    ["case_id"],
    ["record_id"],
  ),
  output: UnsentText,
  description:
    "Keeps what the caller has typed and not sent at one place on a case or a record, for them alone, so it survives a reload and follows them to another device. A blank body clears it. A save whose `client_at` is older than the one kept changes nothing, and the answer is what is kept. Nothing on the record changes, and no one else is told.",
});

export const unsentContracts = [listUnsentTexts, saveUnsentText];
