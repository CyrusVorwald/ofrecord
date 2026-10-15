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
