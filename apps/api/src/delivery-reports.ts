import { type EmailPort, isPortError } from "@ofrecord/ports";
import { isServiceError, type Service } from "@ofrecord/service";
import type { Env, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

/** Where the mail provider posts its delivery reports, outside `/api` as an adapter's surface is. */
export const DELIVERY_REPORTS_PATH = "/hooks/email";

/**
 * A report is one small JSON object. SNS caps a message at 256 KB, but its envelope escapes the
 * event's JSON inside `Message`, which can grow it past that, and a 413 would be discarded.
 */
const REPORT_LIMIT = 1024 * 1024;

/**
 * The mail provider's delivery reports (docs/api-surface.md, Notices, Delivery failures): the
 * email adapter proves the request is the provider's and reads the failures it names, and the
 * service records each by a job, so the answer comes once they are queued and a retry adds
 * nothing. 401 for a request that is not the provider's, 400 for a body that does not parse, so
 * the provider never retries those; 503 when OfRecord cannot judge or record it yet (the
 * provider's certificate could not be read, a subscription not confirmed, the database away, or
 * the notice it names still being sent, its send not yet recorded), so the provider tries again,
 * since SNS discards a message answered with any 4xx but 429; 200 otherwise, a report about
 * nothing OfRecord sent included. Bound only where the adapter reads reports.
 */
export function bindDeliveryReports(
  app: Hono<Env>,
  deps: { service: Service; email: EmailPort },
): void {
  const reports = deps.email.deliveryReports;
  if (!reports) return;
  app.post(
    DELIVERY_REPORTS_PATH,
    bodyLimit({ maxSize: REPORT_LIMIT, onError: (c) => c.json({ taken: 0 }, 413) }),
    async (c) => {
      try {
        const read = await reports.read(c.req.raw);
        return c.json({ taken: await deps.service.recordDeliveryReports(read) });
      } catch (error) {
        if (isPortError(error, "unauthorized")) return c.json({ taken: 0 }, 401);
        if (isPortError(error, "invalid_input")) return c.json({ taken: 0 }, 400);
        if (!isPortError(error) && !isServiceError(error, "unavailable")) throw error;
        // Deferred, not lost: the provider sends it again. The request's access line says why.
        c.set("accessNote", `email.report_deferred: ${error.message}`);
        return c.json({ taken: 0 }, 503);
      }
    },
  );
}
