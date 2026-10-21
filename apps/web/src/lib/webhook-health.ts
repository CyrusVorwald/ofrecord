import { formatAgo, formatDateTime } from "@/lib/format";
import type { Webhook } from "@/lib/tables";

// A webhook's health in words (wave 7, SA-7), as GitHub's hooks list shows the last delivery's
// result: the list says how its last delivery went, and the page says since when it is failing.

/** Whether a webhook is on and a delivery is still being tried after failing. */
export const isFailing = (hook: Webhook): boolean =>
  hook.status === "active" && hook.failing_since !== null;

/** What the newest delivery's answer was: its status code, or "no answer". */
const answerOf = (code: number | null) => (code === null ? "no answer" : String(code));

/**
 * How the last delivery went: "Delivered 2 minutes ago", "Last delivery failed, 405, 7 minutes
 * ago", "Waiting to send", "Not sent", or "Nothing sent yet".
 */
export function lastDeliveryText(hook: Webhook, now = new Date()): string {
  const last = hook.last_delivery;
  if (!last) return "Nothing sent yet";
  const ago = formatAgo(last.at, now);
  if (last.status === "delivered") return `Delivered ${ago}`;
  if (last.status === "cancelled") return "Not sent";
  if (last.status === "failed" || last.status_code !== null || isFailing(hook))
    return `Last delivery failed, ${answerOf(last.status_code)}, ${ago}`;
  return "Waiting to send";
}

/** Whether the last delivery went badly, for its glyph: failed, or failing and being tried again. */
export const lastFailed = (hook: Webhook): boolean =>
  hook.last_delivery?.status === "failed" ||
  (hook.last_delivery?.status === "pending" && hook.last_delivery.status_code !== null);

/**
 * The page's Status while a webhook is on and failing: "On, failing since 21 Oct 2026, 14:02. It
 * turns off after three days of failures."; undefined otherwise.
 */
export const failingText = (hook: Webhook): string | undefined =>
  isFailing(hook) && hook.failing_since
    ? `On, failing since ${formatDateTime(hook.failing_since)}. It turns off after three days of failures.`
    : undefined;
