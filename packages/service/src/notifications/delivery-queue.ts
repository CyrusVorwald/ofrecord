import type { DeliveryFailure } from "@ofrecord/ports";
import { enqueueAll } from "../jobs/queue.ts";
import type { Scope } from "../scope.ts";
import type { Tx } from "../session/index.ts";

/**
 * What the send job needs of delivery failures (delivery.ts), apart from the jobs that record them,
 * which raise through the case commands and so cannot be imported where a command tells its notices.
 */
export const RECORD_DELIVERY_FAILURE_JOB = "record-delivery-failure";
export const CHECK_NOTICE_OPENED_JOB = "check-notice-opened";
export const RENEW_LINK_JOB = "renew-expiring-link";

/** How long before a link stops that a new one is sent, if nothing newer reached its person (ET-8). */
export const RENEW_BEFORE_MS = 3 * 24 * 60 * 60 * 1000;

/** The id prefix of an acknowledgement raised for a delivery failure. */
export const DELIVERY_REQUIREMENT_PREFIX = "delivery-failed-";

/** What a sent message carries for its reports to name: its Organization and notice. */
export const noticeReference = (organizationId: string, noticeId: string) =>
  `${organizationId}:${noticeId}`;

/** One recording per notice and failure, however often it is reported. */
export const failureKey = (p: { notification_id: string; failure: string }) =>
  `${RECORD_DELIVERY_FAILURE_JOB}:${p.notification_id}:${p.failure}`;

/** One check per link. */
export const openedKey = (p: { magic_link_id: string }) =>
  `${CHECK_NOTICE_OPENED_JOB}:${p.magic_link_id}`;

export interface FailurePayload {
  notification_id: string;
  failure: DeliveryFailure;
  /** Whether the address is gone for good (`DeliveryReport.permanent`). */
  permanent: boolean;
  said: string;
  at: string;
}

/** Queues the recording of a notice's failure. */
export const enqueueFailure = (tx: Tx, scope: Scope, payload: FailurePayload) =>
  enqueueAll(tx, scope, [
    { kind: RECORD_DELIVERY_FAILURE_JOB, payload: { ...payload }, key: failureKey(payload) },
  ]);

/**
 * Queues a sent link's check for opening at its expiry; the worker purges a link only a day past
 * it, so the row is still there to read.
 */
export function enqueueOpenedCheck(tx: Tx, scope: Scope, link: { id: string; expiresAt: Date }) {
  const payload = { magic_link_id: link.id };
  return enqueueAll(tx, scope, [
    { kind: CHECK_NOTICE_OPENED_JOB, payload, key: openedKey(payload), runAt: link.expiresAt },
  ]);
}

/** One renewal per link. */
export const renewKey = (p: { magic_link_id: string }) => `${RENEW_LINK_JOB}:${p.magic_link_id}`;

/**
 * Queues a sent link's renewal three days before it expires (wave 7, ET-8), as DocuSign warns
 * before an envelope expires: the job sends a new link then, if it is still needed.
 */
export function enqueueRenewal(tx: Tx, scope: Scope, link: { id: string; expiresAt: Date }) {
  const payload = { magic_link_id: link.id };
  return enqueueAll(tx, scope, [
    {
      kind: RENEW_LINK_JOB,
      payload,
      key: renewKey(payload),
      runAt: new Date(link.expiresAt.getTime() - RENEW_BEFORE_MS),
    },
  ]);
}
