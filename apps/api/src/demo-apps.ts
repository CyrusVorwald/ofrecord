import type { CallerContext } from "@ofrecord/service";
import { type Demo, run } from "./demo-common.ts";

/**
 * The demo's App and webhook (ADR 0014): Expense sync, a private App the administrator installed in
 * Purchasing, which files a purchase request for an expense through its own token and has a new
 * version waiting for approval; and the administrator's webhook, which hears each case's commands
 * and ends at Mailpit, which answers it with a refusal, so its log shows tries and their answers.
 * A second run finds Expense sync and adds nothing.
 */
const SLUG = "expense-sync";

const scopes = [
  { operation: "list-cases", purpose: "Find the purchase requests it filed." },
  { operation: "get-case", purpose: "Show a request's standing beside its expense." },
  { operation: "start-case", purpose: "File each expense over 500 USD as a purchase request." },
  { operation: "add-evidence", purpose: "Attach the receipt the expense carried." },
];

const manifest = (extra: object[] = []) => ({
  slug: SLUG,
  name: "Expense sync",
  publisher: "Kettle Basin IT",
  description: "Files expenses from the finance system as purchase requests.",
  api_version: "2026-10-11",
  scopes: [...scopes, ...extra],
  hosts: [
    {
      host: "expenses.kettlebasin.example",
      purpose: "Tell the finance system a request's outcome.",
    },
  ],
});

export async function seedApps(demo: Demo): Promise<number> {
  const installed = (await run(demo, "admin", "list-installations", {})) as {
    items: { slug: string }[];
  };
  if (installed.items.some((i) => i.slug === SLUG)) return 0;
  const projects = (await run(demo, "admin", "list-projects", {})) as {
    items: { id: string; slug: string }[];
  };
  const purchasing = projects.items.find((p) => p.slug === "purchasing");
  if (!purchasing) return 0;
  const app = (await run(demo, "admin", "install-app", {
    manifest: manifest(),
    project_ids: [purchasing.id],
  })) as { id: string; client_id: string; client_secret: string };
  await run(demo, "admin", "create-webhook", {
    url: "http://localhost:8025/api/v1/ofrecord-hook",
    description: "Purchase decisions to the finance system",
    events: ["case.command_applied", "case.ended"],
  });
  const issued = await demo.service.apps.issueToken({
    clientId: app.client_id,
    clientSecret: app.client_secret,
    audience: ["demo"],
  });
  const resolved = issued.ok ? await demo.service.apps.resolve(issued.tokens.access_token) : null;
  if (!resolved) return 1;
  const asApp: CallerContext = resolved;
  const processes = (await run(demo, "admin", "list-processes", {
    project_id: purchasing.id,
  })) as { items: { id: string; slug: string }[] };
  const process = processes.items.find((p) => p.slug === "purchase-request");
  if (process)
    await demo.service.execute("start-case", asApp, {
      project_id: purchasing.id,
      process_id: process.id,
      intake_values: {
        item: "Standing desks",
        amount: { amount: "1840", currency: "USD" },
        vendor: "Harbor Office Supply",
        reason: "Standing desks for the intake team",
      },
      external_ref: {
        source: "Expense sync",
        id: "EXP-2041",
        url: "https://expenses.kettlebasin.example/expenses/2041",
      },
    });
  // Its next version asks to comment on the requests it files, which waits for the administrator.
  await demo.service.execute("submit-app-version", asApp, {
    installation_id: app.id,
    manifest: manifest([
      { operation: "create-comment", purpose: "Say on the request when the expense was paid." },
    ]),
  });
  return 1;
}
