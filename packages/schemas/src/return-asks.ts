import { z } from "zod";
import { since } from "./api-versions.ts";
import { key, rowId } from "./inputs.ts";
import { ASK_TEXT_MAX } from "./limits.ts";
import { checkOverrideReasonKinds } from "./lists.ts";

/**
 * Return asks (A; docs/assisted-submission.md, Return asks): the things a Return asks the requester
 * to fix, each about a Check, a document entry, an intake field, or in the reviewer's own words.
 */
export const ReturnAskAbout = z
  .union([
    z.strictObject({ check: key }),
    z.strictObject({ document: key, role: key.optional() }),
    z.strictObject({ field: key }),
    z.strictObject({ other: z.literal(true) }),
  ])
  .meta({ id: "ReturnAskAbout" });
export type ReturnAskAbout = z.infer<typeof ReturnAskAbout>;

/** What a Return's ask is about, one word for each member of ReturnAskAbout. */
export type AskKind = "check" | "document" | "field" | "other";

const origins = ["suggested", "named"] as const;

/** An ask as the Decision stores it: numbered and worded by the server. */
export const StoredReturnAsk = z
  .object({
    id: z.string(),
    about: ReturnAskAbout,
    /** The sentence shown to the requester. */
    text: z.string(),
    origin: z.enum(origins),
    /** The run that suggested it. */
    check_run_id: z.string().optional(),
  })
  .meta({ id: "StoredReturnAsk" });
export type StoredReturnAsk = z.infer<typeof StoredReturnAsk>;

/**
 * An ask as `decide` sends it: what it is about, where it came from, the run that suggested it when
 * it was suggested, and the reviewer's words for one of their own only.
 */
export const NewReturnAsk = z
  .strictObject(
    {
      about: ReturnAskAbout,
      origin: z.enum(origins),
      check_run_id: rowId.optional(),
      text: z
        .string()
        .trim()
        .max(ASK_TEXT_MAX, `An ask is at most ${ASK_TEXT_MAX} characters.`)
        .optional(),
    },
    { error: "Choose what to ask." },
  )
  .refine((a) => !("other" in a.about) || a.text, {
    path: ["text"],
    message: "Enter what the requester must fix.",
  })
  .refine((a) => "other" in a.about || a.text === undefined, {
    path: ["text"],
    message: "Only an ask in your own words takes text.",
  })
  .refine((a) => (a.origin === "suggested") === (a.check_run_id !== undefined), {
    path: ["check_run_id"],
    message: "A suggested ask names the run that suggested it, and only it does.",
  })
  .refine((a) => !("other" in a.about) || a.origin === "named", {
    path: ["origin"],
    message: "An ask in your own words is named, never suggested.",
  })
  .meta({ id: "NewReturnAsk" });

/** Where an ask stands against the resubmission, as the read words it. */
const askStandings = ["done", "to_do", "doubt", "judge"] as const;
export type AskStanding = (typeof askStandings)[number];

/**
 * The asks of the Return that reopened a Requirement, as a read shows them: who returned it and
 * why, each ask with its standing and the engine's sentence, and the tally once resubmitted.
 */
export const ReturnedAsks = z
  .object({
    decision_id: z.string(),
    by_requirement_id: z.string(),
    by_requirement_name: z.string(),
    /** "Ada Approver sent this back and asked for 3 things." */
    lead: z.string(),
    /** The reason as written; null when none was given. */
    reason: z.string().nullable(),
    asks: z.array(
      StoredReturnAsk.extend({
        /** A field ask's Attribute, the fact a change answers it by; null for any other ask (wave 7). */
        attribute: since(z.string().nullable(), "2026-10-21"),
        standing: z.enum(askStandings),
        sentence: z.string(),
        /** The reason given to submit past it, with the engine's sentence; null when none was. */
        override: z
          .object({
            person: z.string(),
            reason_kind: z.enum(checkOverrideReasonKinds),
            reason: z.string().nullable(),
            sentence: z.string(),
          })
          .nullable(),
      }),
    ),
    /** The reviewer's line once the Requirement was submitted again; else null. */
    tally: z.string().nullable(),
  })
  .meta({ id: "ReturnedAsks" });
export type ReturnedAsks = z.infer<typeof ReturnedAsks>;
