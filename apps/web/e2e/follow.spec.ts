import { api } from "./support/api.ts";
import { expect, onlyInboxOn, test } from "./support/fixtures.ts";
import { axe, phone, toast } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";
import { expectStill } from "./support/stability.ts";
import { noticeRow } from "./support/work.ts";

// Wave 7, daily walkthrough slice C: a mention leads its row before a later reply (D-6), and a
// case is followed or unfollowed from the case itself, by ⇧S, its header, its menu and the
// palette (D-7).

test("a mention leads the row before a later reply, which the row names", async ({
  page,
  person,
  atApproval,
}) => {
  const riley = api((await person("requester")).ctx);
  const note = `Can you confirm the courier quote ${atApproval.run}?`;
  const ada = `@[Ada Approver](actor:${atApproval.approver.actorId})`;
  await riley.post("/api/v1/comments", { case_id: atApproval.caseId, body: `${ada} ${note}` });
  const answered = await api(atApproval.approver.ctx).post<{ id: string }>("/api/v1/comments", {
    case_id: atApproval.caseId,
    body: `Checking ${atApproval.run}.`,
  });
  await riley.post("/api/v1/comments", {
    case_id: atApproval.caseId,
    parent_comment_id: answered.id,
    body: `Thanks ${atApproval.run}.`,
  });
  await onlyInboxOn(page, atApproval.caseId);
  await page.goto("/inbox");
  // The mention leads, and the row names the reply after it.
  await expect(noticeRow(page, atApproval.caseNumber)).toContainText(
    new RegExp(`Riley Requester mentioned you: .*${atApproval.run}.* · and replied`),
  );
});

test("⇧S on the case unfollows it in 1 press and says so; ⇧S again follows", async ({
  page,
  atApproval,
}) => {
  test.skip(phone(page), "A phone has no keys; the case's menu offers it (next test).");
  await page.goto(`/projects/purchasing/cases/${atApproval.caseId}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const header = page.locator("#main header").first();
  const bell = header.getByRole("button", { name: "Unfollow" });
  await expect(bell).toBeVisible();
  await expect(bell).not.toHaveAttribute("aria-pressed");
  await expectStill(page, bell, "hover");
  await expectPresses(page, () => page.keyboard.press("Shift+S"), 1);
  await expect(toast(page, `Unfollowed Case ${atApproval.caseNumber}`)).toBeVisible();
  await expect(header.getByRole("button", { name: "Follow" })).toBeVisible();
  // The Comments heading says the same.
  await expect(
    page.getByRole("region", { name: /^Comments/ }).getByRole("button", { name: "Follow" }),
  ).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.keyboard.press("Shift+S");
  await expect(toast(page, `Following Case ${atApproval.caseNumber}`)).toBeVisible();
  await expect(header.getByRole("button", { name: "Unfollow" })).toBeVisible();
});

test("the case's menu and the palette follow and unfollow it", async ({ page, atApproval }) => {
  await page.goto(`/projects/purchasing/cases/${atApproval.caseId}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Case actions" }).click();
  await page.getByRole("menuitem", { name: "Unfollow case" }).click();
  await expect(toast(page, `Unfollowed Case ${atApproval.caseNumber}`)).toBeVisible();
  if (phone(page)) {
    await page.getByRole("button", { name: "Case actions" }).click();
    await page.getByRole("menuitem", { name: "Follow case" }).click();
  } else {
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("combobox", { name: "Search or go to" }).fill("follow");
    await page.getByRole("option", { name: /^Follow case/ }).click();
  }
  await expect(toast(page, `Following Case ${atApproval.caseNumber}`)).toBeVisible();
});
