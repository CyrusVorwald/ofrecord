import { type EmailPort, isPortError } from "@ofrecord/ports";
import type { Service } from "@ofrecord/service";
import type { Env, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

/** Where the mail provider posts its delivery reports, outside `/api` as an adapter's surface is. */
export const DELIVERY_REPORTS_PATH = "/hooks/email";

/** A report is one small JSON object; anything larger is not one. */
const REPORT_LIMIT = 256 * 1024;

/**
 * The mail provider's delivery reports (docs/api-surface.md, Notices, Delivery failures): the
 * email adapter proves the request is the provider's and reads the failures it names, and the
 * service records each by a job, so the answer comes once they are queued and a retry adds
 * nothing. 401 for a request that is not the provider's, 400 for a body that does not parse, so
 * the provider never retries those; 200 otherwise, a report about nothing OfRecord sent included.
 * Bound only where the adapter reads reports.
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
        throw error;
      }
    },
  );
}
