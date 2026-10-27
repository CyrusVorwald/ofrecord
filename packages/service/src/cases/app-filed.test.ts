import { htmlText } from "@ofrecord/ports/testing";
import type { AppManifest, HistoryEntryPublic } from "@ofrecord/schemas";
import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBundle } from "../audit-package/bundle.ts";
import { rows } from "../session/index.ts";
import { packageOf, parseCsv } from "../testing/audit-scenario.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  type StartedCase,
} from "../testing/harness.ts";
import { readCaseHeading } from "./summary.ts";

/**
 * A Case an App files (wave 5 exploratory X-S8): filed for a Member, its Role pools ask that
 * Member as its starter, so its submission waits on them, every read names them as who started it,
 * and uninstalling the App counts it.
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
  afterAll(() => h?.close());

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
        item: "Northwind",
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
    // Every place that names the starter names the Member, by the one rule (`starterIdOf`), and the
    // history says who pressed Start and for whom.
    const requester = h.people.requester.id;
    expect(started.case.started_by_actor_id).toBe(requester);
    const listed = await h.run<{ items: { id: string; started_by_actor_id: string }[] }>(
      "list-cases",
      "admin",
      { project_id: h.organization.projectId },
    );
    expect(listed.items.find((c) => c.id === started.case.id)?.started_by_actor_id).toBe(requester);
    const history = await h.run<{ items: HistoryEntryPublic[] }>("get-case-history", "admin", {
      project_id: h.organization.projectId,
      case_id: started.case.id,
    });
    expect(history.items[0]?.on_behalf_of_actor_id).toBe(requester);
    expect(history.items[0]?.sentence).toBe("Expense filer started the case for Riley Requester.");
    const heading = await h.sql("admin", (tx) => readCaseHeading(tx, started.case.id));
    expect(heading.started).toMatch(/^Started by Riley Requester on /);
    const bundle = await h.sql("admin", (tx) =>
      buildBundle(tx, {
        caseId: started.case.id,
        projectId: h.organization.projectId,
        asOf: new Date(),
      }),
    );
    expect(bundle.cases[0]?.started_by_actor_id).toBe(requester);
    // The package's CSV and HTML name the Member too (quality K-6).
    const { files } = await packageOf(h, "generate-audit-package", "admin", {
      project_id: h.organization.projectId,
      case_id: started.case.id,
    });
    const [header = [], row = []] = parseCsv(new TextDecoder().decode(files.get("csv/cases.csv")));
    expect(row[header.indexOf("started_by_name")]).toBe("Riley Requester");
    expect(htmlText(new TextDecoder().decode(files.get("package.html"))).join("\n")).toMatch(
      /Started\n[^\n]* by Riley Requester/,
    );
    // The Member reads the Case filed for them.
    await h.run("get-case", "requester", {
      project_id: h.organization.projectId,
      case_id: started.case.id,
    });
    // The Member reads it as its starter wherever a reader is asked: a mention reaches them,
    // and as a follower they hear of a comment, though they hold no read_all and no pool names them.
    const noticesTo = (caseId: string) =>
      h.sql("system", (tx) =>
        rows<{ kind: string; drop_reason: string | null; requirement_id: string | null }>(
          tx,
          sql`SELECT n.kind, n.drop_reason, cr.requirement_id FROM notifications n
                LEFT JOIN assignments a ON a.id = n.assignment_id
                LEFT JOIN case_requirements cr ON cr.id = a.case_requirement_id
               WHERE n.case_id = ${caseId} AND n.actor_id = ${requester} ORDER BY n.created_at`,
        ),
      );
    const comment = (body: string) =>
      h.run("create-comment", "admin", { case_id: started.case.id, body });
    await comment(`Over to ${mentionMarkdown("Riley Requester", requester)}.`);
    await comment("A comment for whoever follows the case.");
    await h.drain();
    const heard = (await noticesTo(started.case.id)).filter((n) => n.kind !== "assigned");
    // The comment's notice is theirs as a follower; the default preference keeps it from mail.
    expect(heard.map((n) => [n.kind, n.drop_reason])).toEqual([
      ["mentioned", null],
      ["commented", "preference"],
    ]);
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
    // Separation of duties bars the Member filed for as the case's submitter: holding Finance,
    // Budget review still never asks or tells them, from the start on.
    await h.grantRole("requester", "Finance");
    const barred = await h.run<StartedCase>("start-case", app, {
      ...filing,
      intake_values: { ...filing.intake_values, amount: { amount: "30000", currency: "USD" } },
      requested_for: requester,
    });
    await h.bindQuoteAndJustification(barred.case.id);
    await h.decide("requester", barred.case.id, "documents", "Submit");
    await h.drain();
    const reviews = await h.run<{
      evaluation: { requirements: { id: string; status: string; waitingOn: string[] }[] };
    }>("get-case", "admin", { project_id: h.organization.projectId, case_id: barred.case.id });
    const budget = reviews.evaluation.requirements.find((r) => r.id === "budget");
    expect(budget?.status).toBe("open");
    expect(budget?.waitingOn).toEqual([h.people.reviewer.id]);
    const assigned = (await noticesTo(barred.case.id)).filter((n) => n.kind === "assigned");
    expect(assigned.map((n) => n.requirement_id)).toEqual(["documents"]);
    await h.revokeGrants("requester", { role: "Finance" });
  });
});
