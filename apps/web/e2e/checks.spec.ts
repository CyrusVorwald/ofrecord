import { createHash } from "node:crypto";
import type { CheckRunView } from "@ofrecord/schemas";
import type { Page } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";
import { pollOptions } from "./support/poll.ts";
import { projectId } from "./support/projects.ts";

/**
 * Acceptance criterion A2 (docs/assisted-submission.md): while a requester fills the purchase
 * request, a concern appears beside the field and nothing is written to a case. Then the reviewer
 * half: a quote added to a case is checked by its job, and the reviewer sees the result beside it.
 * The dev profile's fixture adapter finds "tbd" in a vendor a placeholder, and a quote that does not
 * name Acme a concern.
 */
const advice = "Name the vendor as it appears on the quote.";

test("a concern shows beside the vendor while the requester types, and no case is written", async ({
  page,
  signedIn,
}) => {
  const requester = await signedIn("requester");
  const calls = api(requester.ctx);
  const run = marker();
  await page.goto("/projects/purchasing/cases/new");
  const vendor = page.getByRole("textbox", { name: "Vendor" });
  await vendor.fill(`TBD ${run}`);
  await expect(vendor).toHaveAccessibleDescription(advice);
  // Under the field, and in the list above Start case.
  await expect(page.getByText(advice)).toHaveCount(2);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await axe(page)).toEqual([]);

  // Nothing reached a case: no case carries the marker, and the run belongs to none.
  const project = await projectId(requester.ctx, "purchasing");
  const cases = await calls.get<Page<{ id: string }>>(
    `/api/v1/projects/${project}/cases?q=${run}&limit=50`,
  );
  expect(cases.items).toEqual([]);
  const runs: CheckRunView[] = [];
  let cursor: string | null = "";
  while (cursor !== null) {
    const read: Page<CheckRunView> = await calls.get(
      `/api/v1/projects/${project}/check-runs?check_id=vendor-named&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    runs.push(...read.items);
    cursor = read.next_cursor;
  }
  // The runs of this vendor, by the hash of its value, which the run records.
  const hash = createHash("sha256").update(`TBD ${run}`).digest("hex");
  const mine = runs.filter((r) => r.inputs.some((i) => i.sha256 === hash));
  expect(mine.length).toBeGreaterThan(0);
  expect(
    mine.every((r) => r.case_id === null && r.moment === "filling" && r.result === "concern"),
  ).toBe(true);

  // The list above Start case says what a reviewer may send back.
  await expect(
    page.getByText("Before you submit: 1 thing a reviewer may send back."),
  ).toBeVisible();

  // A real vendor clears the concern: the server's answer says so.
  await vendor.fill(`Northwind ${run}`);
  await expect(
    page.getByText("The checks found nothing a reviewer is likely to send back."),
  ).toBeVisible();
  await expect(page.getByText(advice)).toHaveCount(0);
  await expect(vendor).toHaveAccessibleDescription("");

  // Offline, no check runs and the form says so.
  await page.context().setOffline(true);
  await expect(page.getByText("You are offline. Checks need a connection.")).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.context().setOffline(false);
});

test("the reviewer sees a quote's check results beside it, with the advice once", async ({
  page,
  atReviews,
}) => {
  // The fixture's setup and the poll for the quote's job together pass the default 30 s.
  test.setTimeout(90_000);
  await page.goto(`/projects/purchasing/cases/${atReviews.caseId}?tab=evidence`);
  const result = page.getByText("The check Vendor on quote found a concern. Confidence 90%.");
  // The quote's job answers after the file is added; the case's event shows it.
  await expect(result).toBeVisible({ timeout: pollOptions.timeout });
  await expect(
    page.getByText("A check is advice. Look at the file itself before you decide."),
  ).toHaveCount(1);
  expect(await axe(page)).toEqual([]);
});
