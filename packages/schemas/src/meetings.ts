import { z } from "zod";
import { CAPTURE_RULES_MAX } from "./limits.ts";

/**
 * Meetings' values (ADR 0018; DECISIONS.md, Values the ADRs rely on, ADR 0018 group), equal to the
 * database's lists (`@ofrecord/db`, schema/meetings.ts and tenancy.ts).
 */
export const meetingSources = ["ofrecord", "teams", "upload"] as const;
export const captureStates = ["scheduled", "starting", "capturing", "paused", "ended"] as const;
export const attendeeKinds = ["member", "external_participant", "outside"] as const;
export const consentEventKinds = [
  "notice_sent",
  "gate_answered",
  "notice_spoken",
  "notice_repeated",
  "acknowledged",
  "notified_by_announcement",
  "paused",
  "resumed",
  "stopped",
  "objected",
  "speaker_excluded",
  "redacted",
] as const;
export type ConsentEventKind = (typeof consentEventKinds)[number];
export const speakerSources = ["channel", "platform", "confirmed"] as const;

/** Capture: none, typed notes alone, or a transcript; each layer only lowers the one above. */
export const meetingCaptureSettings = ["off", "notes", "transcript"] as const;
export type MeetingCapture = (typeof meetingCaptureSettings)[number];
export const meetingAiSettings = ["off", "on"] as const;
export type MeetingAi = (typeof meetingAiSettings)[number];
export const meetingAcknowledgements = ["announcement", "members_click", "all_explicit"] as const;
export type MeetingAcknowledgement = (typeof meetingAcknowledgements)[number];

/**
 * What a capture rule does when it matches (Granola's policy actions): `block` stops capture,
 * `confirm` asks the capturing person first, and `override` asks them to state that everyone
 * consented, a stronger confirm. The strictest matching rule decides.
 */
export const captureRuleActions = ["block", "confirm", "override"] as const;
export type CaptureRuleAction = (typeof captureRuleActions)[number];

const domain = z
  .string()
  .toLowerCase()
  .regex(/^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, {
    error: "Enter a domain, such as example.com.",
  });

/** One condition: anyone from outside the Organization, an address domain, a Process, or a title. */
const CaptureCondition = z.union([
  z.strictObject({ outside_attendees: z.literal(true) }),
  z.strictObject({ domain }),
  z.strictObject({ process: z.string().min(1).max(100) }),
  z.strictObject({ title_contains: z.string().trim().min(1).max(100) }),
]);

/**
 * A capture rule (ADR 0018, section 6, layer 2): one condition and its action, with an id that
 * stays across edits and a version that rises with each, so the record names what asked.
 */
export const CaptureRule = z
  .strictObject({
    id: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Use lowercase letters, digits, and hyphens."),
    version: z.int().min(1),
    name: z.string().trim().min(1).max(100),
    when: CaptureCondition,
    action: z.enum(captureRuleActions),
  })
  .meta({ id: "CaptureRule" });
export type CaptureRule = z.infer<typeof CaptureRule>;

/** A rule as the record names it: its id and the version that asked. */
export const CaptureRuleRef = z
  .object({ id: z.string(), version: z.int() })
  .meta({ id: "CaptureRuleRef" });

/**
 * A Process's meeting settings (docs/process-definition.md, MeetingSettings): each only lowers the
 * Organization's, and its capture rules only add a block or a confirm, never an override.
 */
export const ProcessMeetingSettings = z
  .strictObject({
    capture: z.enum(meetingCaptureSettings).optional(),
    ai: z.enum(meetingAiSettings).optional(),
    captureRules: z
      .array(
        CaptureRule.refine((r) => r.action !== "override", {
          error: "A process's rule may block or confirm, not override.",
          path: ["action"],
        }),
      )
      .max(CAPTURE_RULES_MAX)
      .optional(),
  })
  .meta({ id: "ProcessMeetingSettings" });
export type ProcessMeetingSettings = z.infer<typeof ProcessMeetingSettings>;

/** Where a platform's transcript stands, and the calendars a person may connect (wave 6, slice C). */
export const platformStates = [
  "waiting",
  "fetched",
  "blocked_by_policy",
  "not_transcribed",
] as const;
export const calendarProviders = ["microsoft", "google"] as const;
