import type { Page } from "@playwright/test";
import { openDecision } from "./support/decide.ts";
import { expect, test } from "./support/fixtures.ts";

// Unsent words on the server (docs/api-surface.md, Collaboration, Unsent words): a reason and a
// comment typed and not sent survive a reload, and a sent comment leaves nothing behind.

/** The next save of unsent words, which the field sends a second after typing stops. */
const saved = (page: Page, body: string) =>
  page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      r.url().endsWith("/api/v1/unsent-texts") &&
      (r.request().postDataJSON() as { body?: string }).body === body,
  );

test("a reason typed and not sent is there after a reload", async ({ page, atApproval }) => {
  const at = `/projects/purchasing/cases/${atApproval.caseId}?requirement=approval`;
  await page.goto(at);
  const reason = (await openDecision(page, "Return")).getByRole("textbox", { name: "Reason" });
  const kept = saved(page, `Quote is stale ${atApproval.run}`);
  await reason.fill(`Quote is stale ${atApproval.run}`);
  expect((await kept).status()).toBe(200);
  await page.reload();
  const again = await openDecision(page, "Return");
  await expect(again.getByRole("textbox", { name: "Reason" })).toHaveValue(
    `Quote is stale ${atApproval.run}`,
  );
});

test("a comment typed is kept until it is sent, and nothing after", async ({
  page,
  atApproval,
}) => {
  const history = `/projects/purchasing/cases/${atApproval.caseId}?tab=history`;
  await page.goto(history);
  const field = page.getByRole("textbox", { name: "Comment" });
  await field.click();
  await expect(field).toBeFocused();
  const kept = saved(page, `Half a thought ${atApproval.run}`);
  await page.keyboard.type(`Half a thought ${atApproval.run}`);
  await kept;
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Comment" })).toHaveText(
    `Half a thought ${atApproval.run}`,
  );
  const cleared = saved(page, "");
  await page.getByRole("button", { name: "Comment" }).click();
  await cleared;
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Comment" })).toHaveText("");
});
