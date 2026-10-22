import { z } from "zod";
import { since } from "../api-versions.ts";
import { instant, oneFieldSet, rowId } from "../inputs.ts";
import { UNSENT_TEXT_MAX, VERSION_DRAFT_MAX } from "../limits.ts";
import { contract } from "../registry.ts";

/**
 * Unsent words (wave 4; docs/api-surface.md, Collaboration): what a person typed in a comment, a
 * reply, a decision's reason, or a Return's own asks and has not sent, the values of a Process's
 * intake form before the case is started (wave 7), New record's values on an Object (wave 7, OR-9),
 * or an editor's unsaved draft of a Process's, a
 * Form's, or a Policy's next version (wave 7, AU-11), kept on the server so it survives a reload and
 * follows them to another device, as Slack keeps drafts. The caller's own alone, never part of the
 * record, an event anyone else reads, or an Audit package; emptied when sent, saved, or cleared,
 * and purged 30 days after it last changed. The write is soft.
 */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const place = z
  .string()
  .regex(
    new RegExp(
      `^(comment|reply:${UUID}|reason:[A-Za-z0-9_-]{1,100}|asks:[A-Za-z0-9_-]{1,100}|intake|version|new)$`,
    ),
    "That is not a place a comment, a reason, an ask, an intake form, a version's draft, or a new record is written.",
  )
  .meta({ id: "UnsentPlace" });

/**
 * A case, a Record, a Process whose intake form is being filled or whose next version is being
 * edited, or a Form or a Policy whose next version is: exactly one.
 */
const subject = {
  case_id: rowId.optional(),
  record_id: rowId.optional(),
  process_id: since(rowId.optional(), "2026-10-21"),
  form_id: since(rowId.optional(), "2026-10-21"),
  policy_id: since(rowId.optional(), "2026-10-21"),
  /** An Object whose New record is being filled (wave 7, OR-9), at the place `new`. */
  object_id: since(rowId.optional(), "2026-10-21"),
};
type Named = {
  case_id?: string | undefined;
  record_id?: string | undefined;
  process_id?: string | undefined;
  form_id?: string | undefined;
  policy_id?: string | undefined;
  object_id?: string | undefined;
};
const named = (input: Named) =>
  [
    input.case_id,
    input.record_id,
    input.process_id,
    input.form_id,
    input.policy_id,
    input.object_id,
  ].filter((v) => v !== undefined).length;
const oneSubject = (input: Named) => named(input) === 1;
const subjectError = {
  message: "Name one case, record, process, form, policy, or object.",
  path: ["case_id"],
};
/** A definition is named on its own, for its editor's drafts. */
const oneDefinition = (input: Named) =>
  named(input) === 1 &&
  input.case_id === undefined &&
  input.record_id === undefined &&
  input.object_id === undefined;
const definitionError = { message: "Name one process, form, or policy.", path: ["process_id"] };
/**
 * Where each subject's words are kept: a case's and a Record's at their fields; a Process's at its
 * intake form or its next version; a Form's and a Policy's at their next version.
 */
const placeFits = (input: Named & { place: string }) =>
  named(input) !== 1 ||
  (input.case_id !== undefined || input.record_id !== undefined
    ? input.place !== "intake" && input.place !== "version"
    : input.process_id !== undefined
      ? input.place === "intake" || input.place === "version"
      : input.object_id !== undefined
        ? input.place === "new"
        : input.place === "version");
const placeError = {
  message:
    "A process's unsent words are its intake form's or its next version's; a form's and a policy's, their next version's; an object's, its new record's.",
  path: ["place"],
};
/** Words are at most UNSENT_TEXT_MAX; a version's draft, which is JSON, at most VERSION_DRAFT_MAX. */
const fitsPlace = (input: { place: string; body: string }) =>
  input.place === "version" || input.body.length <= UNSENT_TEXT_MAX;
const lengthError = {
  message: `Unsent text is at most ${UNSENT_TEXT_MAX} characters.`,
  path: ["body"],
};

const UnsentText = z
  .object({
    case_id: z.string().nullable(),
    record_id: z.string().nullable(),
    process_id: since(z.string().nullable(), "2026-10-21"),
    form_id: since(z.string().nullable(), "2026-10-21"),
    policy_id: since(z.string().nullable(), "2026-10-21"),
    object_id: since(z.string().nullable(), "2026-10-21"),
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
    ["form_id"],
    ["policy_id"],
    ["object_id"],
  ),
  output: z.object({ items: z.array(UnsentText) }),
  permissions: [],
  description:
    "What the caller typed on a case, a record, a process, a form, a policy, or an object and has not sent: a comment, replies, reasons, and asks, each by its place, an intake form's values, an editor's draft of the next version, or New record's values on an object. Only the caller's own, and only on what they can read.",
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
          .max(VERSION_DRAFT_MAX, `A draft is at most ${VERSION_DRAFT_MAX} characters.`),
        /**
         * When the caller's device made this change, as Slack's `client_last_updated_ts`: a save
         * older than the one kept is ignored, so a save that lands after the words were sent cannot
         * bring them back. The server's clock when absent.
         */
        client_at: instant.optional(),
      })
      .refine(oneSubject, subjectError)
      .refine(placeFits, placeError)
      .refine(fitsPlace, lengthError),
    ["case_id"],
    ["record_id"],
    ["process_id"],
    ["form_id"],
    ["policy_id"],
    ["object_id"],
  ),
  output: UnsentText,
  description:
    "Keeps what the caller has typed and not sent at one place on a case or a record, a process's intake form's values as JSON at the place intake, an editor's unsaved draft of a process's, a form's, or a policy's next version as JSON at the place version, or New record's values on an object as JSON at the place new, for them alone, so it survives a reload and follows them to another device. A blank body clears it; starting a case clears the intake form's, making a record clears the maker's new record's, and saving a version clears the saver's draft of it. A save whose `client_at` is older than the one kept changes nothing, and the answer is what is kept. Nothing on the record changes, and no one else is told.",
});

/**
 * Who else keeps an unsaved draft of a definition's next version (wave 7, AU-11), as Linear and
 * Notion say who else is editing: the person and when they last changed it, never what it holds.
 */
export const listVersionDrafts = contract({
  name: "list-version-drafts",
  group: "collaboration",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/version-drafts",
  input: oneFieldSet(
    z
      .strictObject({
        process_id: rowId.optional(),
        form_id: rowId.optional(),
        policy_id: rowId.optional(),
      })
      .refine(oneDefinition, definitionError),
    ["process_id"],
    ["form_id"],
    ["policy_id"],
  ),
  output: z.object({
    items: z.array(z.object({ actor_id: z.string(), updated_at: z.string() })),
  }),
  since: "2026-10-21",
  permissions: ["project.definitions.manage"],
  description:
    "Who else keeps an unsaved draft of the next version of a process, a form, or a policy the caller may save versions of, and when each last changed it, newest first. Never what a draft holds, which stays its writer's.",
});

export const unsentContracts = [listUnsentTexts, saveUnsentText, listVersionDrafts];
