/**
 * A meeting platform's transcripts, read after the meeting (ADR 0018, section 2): Microsoft Teams
 * through Microsoft Graph this wave, Google Meet and Zoom next. The port finds the meeting a join
 * link names, lists and fetches its transcripts as WebVTT, which the `platform` transcription
 * adapter turns into segments, fetches the platform's own AI summary where the cloud serves one,
 * and keeps a subscription to "transcript available" where the deployment takes inbound calls.
 * Nothing the platform posts is trusted beyond its ids: a notification only says what to fetch.
 *
 * Refusals: `blocked_by_policy` when the tenant's policy withholds transcripts from apps (Teams'
 * "Graph API access to transcripts" switch), `not_consented` when the tenant has not granted the app
 * its permissions or access policy, `not_found` when the meeting or transcript is not there or the
 * meeting expired, `rate_limited`, `timeout`, and `provider_error`.
 */
export interface MeetingPlatformPort {
  describe(): MeetingPlatformDescription;
  /** The meeting a join link names, with who was invited. */
  resolve(link: PlatformJoinLink): Promise<PlatformMeeting>;
  /** The meeting's transcripts, oldest first; none until the platform has made one. */
  transcripts(ref: PlatformMeetingRef): Promise<PlatformTranscript[]>;
  /**
   * One transcript as WebVTT, its voice tags the speakers' names; when the tenant withholds names,
   * the same text with none, `speakersWithheld` saying so.
   */
  transcript(
    ref: PlatformMeetingRef,
    id: string,
  ): Promise<{ body: string; speakersWithheld: boolean }>;
  /** The platform's own AI summary of the meeting, null when it made none; absent where the cloud has none. */
  summary?(ref: PlatformMeetingRef): Promise<PlatformSummary | null>;
  /** Asks to be told when a transcript is made, until `expiresAt` (at most three days for Teams). */
  subscribe(ref: PlatformMeetingRef, to: SubscriptionTarget): Promise<PlatformSubscription>;
  renew(tenantId: string, subscriptionId: string, expiresAt: Date): Promise<{ expiresAt: Date }>;
  /** Ends a subscription; one already gone is ended. */
  unsubscribe(tenantId: string, subscriptionId: string): Promise<void>;
  /**
   * Reads one request the platform posted to the notification address: the validation challenge
   * to answer as it was given, or the notifications it carries, each with the secret it must carry.
   * Refuses `invalid_input` for a body that is not the platform's shape.
   */
  notifications(request: Request): Promise<PlatformNotifications>;
}

export interface MeetingPlatformDescription {
  /** `teams`, the value of `meetings.source`. */
  platform: string;
  /** Which of the platform's clouds it reads: `commercial`, `gcc`, `gcc-high`, `dod`, or `local`. */
  cloud: string;
  /** What the record calls its AI summary's writer, such as "Microsoft 365 Copilot"; null where there is none. */
  summaryProduct: string | null;
  /**
   * The tenant the deployment's app is registered in, whose meetings an Organization that names no
   * tenant of its own may link: a boundary's agency; null for a multi-tenant SaaS app.
   */
  homeTenant: string | null;
}

export interface PlatformJoinLink {
  tenantId: string;
  organizerId: string;
  /** The join link as `teamsJoinLink` canonicalised it. */
  joinUrl: string;
}

export interface PlatformMeetingRef {
  tenantId: string;
  organizerId: string;
  /** The platform's id of the online meeting. */
  meetingId: string;
}

export interface PlatformMeeting extends PlatformMeetingRef {
  title: string | null;
  startsAt: string | null;
  endsAt: string | null;
  /** Who was invited, organizer first, by the platform's own identity. */
  participants: PlatformParticipant[];
}

export interface PlatformParticipant {
  /** The platform's identity: an Entra object id for Teams. */
  platformId: string;
  name: string | null;
  email: string | null;
  organizer: boolean;
}

export interface PlatformTranscript {
  id: string;
  createdAt: string;
  endsAt: string | null;
}

export interface PlatformSummary {
  /** The platform's id of the summary, with the content's hash its version. */
  id: string;
  notes: { title: string; text: string; points: { title: string; text: string }[] }[];
  actionItems: { title: string; text: string; owner: string | null }[];
}

export interface SubscriptionTarget {
  notificationUrl: string;
  lifecycleUrl: string;
  /** A secret every notification carries back, so a forged one is told apart. */
  clientState: string;
  expiresAt: Date;
}

export interface PlatformSubscription {
  id: string;
  resource: string;
  expiresAt: Date;
}

export type PlatformNotifications =
  | { validation: string }
  | {
      items: {
        subscriptionId: string;
        clientState: string | null;
        /** `created` for a new transcript; a lifecycle event (`reauthorizationRequired`, `subscriptionRemoved`, `missed`). */
        event: string;
      }[];
    };

/** The most text a transcript may hold, as the transcription port reads it. */
export const PLATFORM_TRANSCRIPT_MAX_BYTES = 5_000_000;
