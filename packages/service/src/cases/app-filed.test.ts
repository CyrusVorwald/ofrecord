import type { AppManifest } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  type StartedCase,
} from "../testing/harness.ts";

/**
 * A Case an App files (wave 5 exploratory X-S8): filed for a Member, its Role pools ask that
 * Member as its starter, so its submission waits on them, and uninstalling the App counts it.
 */
const manifest: AppManifest = {
  slug: "expense-filer",
  name: "Expense filer",
  api_version: "2026-10-11",
  scopes: [
    { operation: "start-case", purpose: "File each expense as a purchase request." },
    { operation: "add-evidence", purpose: "Attach the receipt." },
  ],
};

describe.skipIf(!hasDatabase())("a case an App files", () => {
  let h: Harness;
  let processId: string;
  beforeAll(async () => {
    h = await createHarness();
    processId = (await h.installPurchaseRequest()).processId;
  });
  afterAll(() => h.close());

  it("waits on the Member it was filed for, and uninstalling the App counts it", async () => {
    const installed = await h.run<{ id: string; client_id: string; client_secret: string }>(
      "install-app",
      "admin",
      { manifest, project_ids: [h.organization.projectId] },
    );
    const issued = await h.service.apps.issueToken({
      clientId: installed.client_id,
      clientSecret: installed.client_secret,
      audience: ["http://localhost:3000/oauth/token"],
    });
    if (!issued.ok) throw new Error(issued.description);
    const app = await h.service.apps.resolve(issued.tokens.access_token);
    if (!app) throw new Error("The token did not resolve.");
    const filing = {
      project_id: h.organization.projectId,
      process_id: processId,
      intake_values: {
        amount: { amount: "900", currency: "USD" },
        vendor: "Northwind",
        reason: "Desks",
      },
    };
    const started = await h.run<StartedCase>("start-case", app, {
      ...filing,
      requested_for: h.people.requester.id,
    });
    const detail = await h.run<{
      evaluation: { headline: string; requirements: { id: string; waitingOn: string[] }[] };
    }>("get-case", "admin", { project_id: h.organization.projectId, case_id: started.case.id });
    expect(detail.evaluation.headline).not.toMatch(/^No one is currently able to act/);
    expect(detail.evaluation.requirements.find((r) => r.id === "documents")?.waitingOn).toEqual([
      h.people.requester.id,
    ]);
    // The Member reads the Case filed for them.
    await h.run("get-case", "requester", {
      project_id: h.organization.projectId,
      case_id: started.case.id,
    });
    // Only an App files for someone else.
    expect(
      (
        await failure(
          h.run("start-case", "admin", { ...filing, requested_for: h.people.requester.id }),
        )
      ).message,
    ).toBe("Only an app files a case for someone else.");
    const read = await h.run<{ uninstalling: { filed_cases: number; confirmation: string } }>(
      "get-installation",
      "admin",
      { installation_id: installed.id },
    );
    expect(read.uninstalling.filed_cases).toBe(1);
    expect(read.uninstalling.confirmation).toContain("the 1 open case it filed goes on without it");
  });
});
