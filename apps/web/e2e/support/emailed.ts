import type { ProcessDefinition } from "@ofrecord/schemas";
import type { APIRequestContext } from "@playwright/test";
import { test } from "./fixtures.ts";
import { emailedLink } from "./mailpit.ts";
import { grantRole, saveDefinition } from "./projects.ts";
import { type DrivenCase, startPurchase, submitDocuments } from "./purchase.ts";

/**
 * A case in a project of the test's own, set up so one person is asked by email, and the link
 * that email holds: the Roles granted, the purchase request's definition edited, the case started
 * (and its documents submitted, given `submitted`), then the asked person's email found. Each step
 * is a `test.step` named by the test. `started` hears the case's path as soon as it exists, so the
 * test's `finally` cleans it up even when a later step fails.
 */
export async function emailedReview(options: {
  admin: APIRequestContext;
  project: { id: string; slug: string };
  /** The step's name, saying what the edit makes of the process. */
  step: string;
  grants: readonly { address: string; role: string }[];
  edit: (current: ProcessDefinition) => ProcessDefinition;
  /** Who starts the case. */
  starter: APIRequestContext;
  /** The origin to submit the case's documents through; absent, the case waits at Documents. */
  submitted?: string;
  started: (casePath: string) => void;
  inbox: string;
  run: string;
  /** Whom the email asks: their address and the name the step calls them by. */
  asked: { address: string; who: string };
}): Promise<DrivenCase & { link: string; secretPath: string }> {
  const { admin, project, run } = options;
  const driven = await test.step(options.step, async () => {
    for (const { address, role } of options.grants)
      await grantRole(admin, address, role, project.id);
    await saveDefinition(admin, project.id, "purchase-request", options.edit);
    const started = await startPurchase({
      requester: options.starter,
      marker: run,
      projectSlug: project.slug,
    });
    options.started(started.casePath);
    if (options.submitted)
      await submitDocuments({
        requester: options.starter,
        marker: run,
        baseURL: options.submitted,
        ...started,
      });
    return started;
  });
  const { address, who } = options.asked;
  const { link, secretPath } = await test.step(`find the ${who}'s email in Mailpit`, () =>
    emailedLink(options.inbox, address, run, who));
  return { ...driven, link, secretPath };
}

/**
 * The Legal reviewer asked by email of a case the requester starts and submits: the two Roles
 * granted, and the reviewer's email found.
 */
export const legalReviewer = (requester: APIRequestContext, origin: string) => ({
  grants: [
    { address: "requester@example.com", role: "Requester" },
    { address: "reviewer@example.com", role: "Legal" },
  ],
  starter: requester,
  submitted: origin,
  asked: { address: "reviewer@example.com", who: "reviewer" },
});
