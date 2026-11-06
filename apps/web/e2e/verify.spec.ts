import { createHash } from "node:crypto";
import { expect, test } from "./support/fixtures.ts";
import { expectNoAxeViolations } from "./support/page.ts";

/**
 * The public check of an Audit package (docs/security.md, Verifying a package; wave 7, CMP-10): a
 * server page with no script, so it works on the no-script phone as on a desktop. The package links
 * it with its own hash, so one press shows the answer; a reader with only the files chooses
 * package.json instead, whose hash is computed on the post and kept nowhere.
 */
test("the check answers a hash in its address, and a chosen package.json by its hash", async ({
  page,
}) => {
  const bytes = JSON.stringify({ cases: [], made: "by another OfRecord" });
  const sha = createHash("sha256").update(bytes).digest("hex");

  await page.goto(`/verify?package_hash=${sha}`);
  await expect(page.getByRole("heading", { name: "No package with this hash" })).toBeVisible();

  await page.goto("/verify");
  await expect(page.getByRole("heading", { name: "Check an audit package" })).toBeVisible();
  // axe runs as a script in the page, which the no-script project turns off; the others scan.
  if (test.info().project.name !== "phone-no-js") await expectNoAxeViolations(page);
  await page.getByLabel("Or choose package.json").setInputFiles({
    name: "package.json",
    mimeType: "application/json",
    buffer: Buffer.from(bytes),
  });
  await page.getByRole("button", { name: "Check the file" }).click();
  await expect(page).toHaveURL(new RegExp(`/verify\\?package_hash=${sha}$`));
  await expect(page.getByRole("heading", { name: "No package with this hash" })).toBeVisible();
  await expect(page.getByLabel("Package hash")).toHaveValue(sha);
});
