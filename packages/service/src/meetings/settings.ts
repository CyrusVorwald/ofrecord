import type { Ports } from "@ofrecord/ports";
import {
  type CaptureRule,
  CaptureRule as CaptureRuleSchema,
  type MeetingAcknowledgement,
  type MeetingAi,
  type MeetingCapture,
  meetingCaptureSettings,
  type ProcessMeetingSettings,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { ServiceDefaults } from "../registry/definition.ts";
import { rows, type Tx } from "../session/index.ts";

/**
 * The meeting settings (ADR 0018, section 6; DECISIONS.md, ADR 0018 group): the Organization's as
 * set, the deployment's defaults for those it leaves unset, and what is in force for one Meeting,
 * the Process's lowering the Organization's.
 */
export interface MeetingSettingsSet {
  capture: MeetingCapture | null;
  ai: MeetingAi | null;
  capture_rules: CaptureRule[] | null;
  notice_text: string | null;
  acknowledgement: MeetingAcknowledgement | null;
  /** Whether people may connect their own calendar (ADR 0018, section 9). */
  calendar_reading: boolean | null;
  /** The Microsoft tenant whose Teams meetings may be linked, once an administrator consented there. */
  teams_tenant_id: string | null;
}

export type MeetingSettingsDefault = {
  [K in Exclude<keyof MeetingSettingsSet, "teams_tenant_id">]: NonNullable<MeetingSettingsSet[K]>;
} & { teams_tenant_id: string | null };

/** In force for one Meeting: the rules the Organization's, then the Process's. */
export type MeetingSettingsInForce = Omit<MeetingSettingsDefault, "capture_rules"> & {
  capture_rules: CaptureRule[];
  /** Which layer turned capture off, when one did. */
  capture_off_by: "organization" | "process" | null;
};

/** The default rule: anyone from outside asks the capturing person first. */
const OUTSIDE_CONFIRM: CaptureRule = {
  id: "outside-attendees",
  version: 1,
  name: "People outside your organization",
  when: { outside_attendees: true },
  action: "confirm",
};

/** Who hears the audio, named in the notice (ADR 0018, section 6: the notice names the provider). */
const providers: Record<string, string> = {
  "google-stt": "Google Cloud Speech-to-Text",
  endpoint: "your organization's own speech service",
  device: "the capturing person's computer",
  fixture: "a test script",
};

/** The notice the capturing person reads first, naming the speech provider in force. */
const defaultNotice = (adapter: string | undefined) =>
  `This meeting is transcribed by OfRecord for the case record, with speech to text by ${
    providers[adapter ?? ""] ?? "OfRecord"
  }. The transcript is kept with the case under its records schedule and is never used to train a model. If you object, say so now and capture stops.`;

export function meetingDefaults(defaults: ServiceDefaults, ports: Ports): MeetingSettingsDefault {
  return {
    capture: defaults.meeting_capture,
    ai: ports.text ? "on" : "off",
    capture_rules: [OUTSIDE_CONFIRM],
    notice_text: defaultNotice(ports.transcription?.describe().adapter),
    acknowledgement: "members_click",
    calendar_reading: defaults.calendar_reading,
    teams_tenant_id: ports.meetingPlatforms?.teams?.describe().homeTenant ?? null,
  };
}

/** The Organization's meeting settings as set, each null when unset. */
export async function meetingSettingsOf(
  tx: Tx,
  organizationId: string,
): Promise<MeetingSettingsSet> {
  const [row] = await rows<{
    meeting_capture: MeetingCapture | null;
    meeting_ai: MeetingAi | null;
    meeting_capture_rules: unknown;
    meeting_notice_text: string | null;
    meeting_acknowledgement: MeetingAcknowledgement | null;
    calendar_reading: boolean | null;
    teams_tenant_id: string | null;
  }>(
    tx,
    sql`SELECT meeting_capture, meeting_ai, meeting_capture_rules, meeting_notice_text, meeting_acknowledgement,
               calendar_reading, teams_tenant_id
          FROM organization_settings WHERE organization_id = ${organizationId}`,
  );
  const rules = row?.meeting_capture_rules;
  return {
    capture: row?.meeting_capture ?? null,
    ai: row?.meeting_ai ?? null,
    capture_rules: Array.isArray(rules) ? rules.map((r) => CaptureRuleSchema.parse(r)) : null,
    notice_text: row?.meeting_notice_text ?? null,
    acknowledgement: row?.meeting_acknowledgement ?? null,
    calendar_reading: row?.calendar_reading ?? null,
    teams_tenant_id: row?.teams_tenant_id ?? null,
  };
}

const order = (capture: MeetingCapture) => meetingCaptureSettings.indexOf(capture);
const lower = <T extends string>(a: T, b: T | undefined, rank: (v: T) => number) =>
  b !== undefined && rank(b) < rank(a) ? b : a;

/** What is in force for a Meeting on a Case of a Process with `process`'s settings. */
export function settingsInForce(
  set: MeetingSettingsSet,
  defaults: MeetingSettingsDefault,
  process: ProcessMeetingSettings | undefined,
): MeetingSettingsInForce {
  const organization = set.capture ?? defaults.capture;
  const capture = lower(organization, process?.capture, order);
  const ai = lower(set.ai ?? defaults.ai, process?.ai, (v) => (v === "on" ? 1 : 0));
  const offBy =
    organization !== "transcript" ? "organization" : capture !== "transcript" ? "process" : null;
  return {
    capture,
    ai,
    capture_rules: [
      ...(set.capture_rules ?? defaults.capture_rules),
      ...(process?.captureRules ?? []),
    ],
    notice_text: set.notice_text ?? defaults.notice_text,
    acknowledgement: set.acknowledgement ?? defaults.acknowledgement,
    calendar_reading: set.calendar_reading ?? defaults.calendar_reading,
    teams_tenant_id: set.teams_tenant_id ?? defaults.teams_tenant_id,
    capture_off_by: offBy,
  };
}

/** What a meeting says while OfRecord's own capture is paused (DECISIONS.md). */
const CAPTURE_PAUSED =
  "Capturing a meeting in OfRecord is paused. Link the Teams meeting, or upload its transcript.";

/** Why capture cannot be asked for, in the product's words; null when it can. */
export function captureUnavailable(
  inForce: MeetingSettingsInForce,
  ports: Ports,
  defaults: Pick<ServiceDefaults, "native_meetings">,
): { code: "capture-unavailable" | "capture-off"; message: string } | null {
  if (!defaults.native_meetings) return { code: "capture-unavailable", message: CAPTURE_PAUSED };
  if (!ports.transcription)
    return { code: "capture-unavailable", message: "Capture is unavailable in this deployment." };
  if (inForce.capture_off_by === "organization")
    return { code: "capture-off", message: "Capture is off for your organization." };
  if (inForce.capture_off_by === "process")
    return { code: "capture-off", message: "Capture is off for this process." };
  return null;
}
