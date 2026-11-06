import type { CaseDetail, ProcessDefinition } from "@ofrecord/schemas";
import { api } from "./support/api.ts";
import { expect, marker as runMarker, test } from "./support/fixtures.ts";
import { magicLink, message, search } from "./support/mailpit.ts";
import { scanStatic } from "./support/page.ts";
import { cleanUp } from "./support/projects.ts";
import { addOnPage, emailTo, inboxOrSkip, onDesktop, subawardProject } from "./support/subaward.ts";

/**
 * An access code for an outside participant (wave 7; DECISIONS.md, outside participants get an
 * access-code level of identity proof), on a phone with JavaScript off: Quarter 1 reports ask
 * Ferncliff's people for a code; Avery sets it on the case page; Dana's email says she needs one
 * and carries none; her page asks for it before anything of the case, counts a wrong one, opens
 * with the right one, and her submission is recorded as identified by the link and the code.
 */

test("an outside participant enters the access code given another way before her page opens", async ({
  page,
  browser,
  person,
  origin,
}) => {
  test.setTimeout(240_000);
  const inbox = inboxOrSkip();
  const run = runMarker();
  const made = await subawardProject(person, `Access code ${run}`);
  const { admin, reviewer, calls, org, project } = made;
  const dana = `dana-code-${run}@ferncliff.example`;
  const code = `RIVER${run
    .slice(-4)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "7")}`;
  let casePath: string | undefined;
  try {
    const party =
      await test.step("Quarter 1 reports ask the party's people for a code", async () => {
        await made.enable();
        const processId = await made.processId();
        const current = await calls.get<{
          current_version: { id: string; definition: ProcessDefinition };
        }>(`/api/v1/projects/${project.id}/processes/${processId}`);
        const { definition } = current.current_version;
        await calls.post(`/api/v1/projects/${project.id}/processes/${processId}/versions`, {
          base_version_id: current.current_version.id,
          definition: {
            ...definition,
            requirements: definition.requirements.map((r) =>
              r.id === "q1-reports" ? { ...r, requireAccessCode: true } : r,
            ),
          },
        });
        const record = await made.partyNamed(`Ferncliff Housing Alliance ${run}`);
        await calls.post(`/api/v1/records/${record.id}/participants`, {
          email: dana,
          display_name: "Dana Reyes",
        });
        return record;
      });

    const started = await made.award(party.id, run, origin);
    casePath = started.path;

    const task =
      await test.step("Avery's email asks her to set the code, through sign-in, with no Acknowledge", async () => {
        let text = "";
        await expect
          .poll(
            async () => {
              // By the case's id too: every worker's seed invites admin@example.com, so the
              // administrator's mail alone could pass the inbox's first page.
              for (const m of await search(inbox, `to:admin@example.com ${started.id}`)) {
                if (!m.Subject.startsWith("Set Dana Reyes's access code: ")) continue;
                const full = await message(inbox, m.ID);
                if (full.Text.includes(started.id)) text = full.Text;
              }
              return text;
            },
            { timeout: 60_000 },
          )
          .toContain("Dana Reyes's email is held until you set their access code.");
        expect(text).toContain("Set the code");
        expect(text).not.toContain("Acknowledge");
        expect(magicLink(text)).toBeUndefined();
        return /https?:\/\/\S+\/auth\/sign-in\?\S+/.exec(text)?.[0] as string;
      });

    await test.step("its link lands, after sign-in, on the code's field, filled and focused; Set code sets it", async () => {
      await onDesktop(browser, admin, async (avery) => {
        await avery.goto(task);
        await avery.waitForURL(/\/cases\/.+requirement=access-code-needed-/);
        // The case waits on Avery to set the code, not on Dana.
        await expect(
          avery
            .getByText(
              "Waiting on you to set the access code Dana Reyes of Ferncliff Housing Alliance",
            )
            .first(),
        ).toBeVisible();
        await expect(avery.getByRole("button", { name: "Acknowledge" })).toHaveCount(0);
        const codes = avery.getByRole("list", { name: "Access codes" });
        // Set code's popover on its button, open on arrival (a sheet on a phone).
        const layer = avery.getByRole("dialog", { name: "Access code for Dana Reyes" });
        const field = layer.getByRole("textbox", { name: "Access code" });
        // A generated code of clear characters is filled in and focused: Set code is the one press.
        await expect(field).toBeFocused();
        await expect(field).toHaveValue(/^[2-9A-HJKMNP-Z]{8}$/);
        expect(await search(inbox, `to:${dana}`)).toEqual([]);
        // Avery types her own instead, so the test can enter it on Dana's page.
        await field.fill(code);
        await layer.getByRole("button", { name: "Set code" }).click();
        // Set, and to be given to Dana another way; the web app's stories hold the wording.
        await expect(codes.getByRole("status")).toHaveText(
          /^Access code set\. Give it to Dana Reyes\b/,
        );
        await expect(codes).toContainText("Dana Reyes's access code was set by Avery Admin");
        await expect(layer).toHaveCount(0);
      });
    });

    const link = await test.step("her email says she needs a code and carries none", async () => {
      const sent = await emailTo(inbox, dana, /^Submit: Quarter 1 reports for /);
      // Who gives the code, by name (outside O17); the notice's template snapshot holds the wording.
      expect(sent.Text).toContain("You need an access code");
      expect(sent.Text).toContain(`Avery Admin at ${org} gives you`);
      expect(sent.Text).not.toContain(code);
      expect(sent.HTML).not.toContain(code);
      return magicLink(sent.Text) as string;
    });

    await test.step("her page asks for the code first, and a wrong one says how many tries are left", async () => {
      expect((await page.goto(link))?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Enter your access code");
      await expect(page.getByText("Quarter 1 reports")).toHaveCount(0);
      await scanStatic(browser, await page.content());
      await page.getByLabel("Access code").fill("WRONG999");
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByText("That code is not right. 4 tries left.")).toBeVisible();
      await expect(page.getByLabel("Access code")).toHaveValue("");
      await scanStatic(browser, await page.content());
    });

    await test.step("the right code, typed in lower case, opens her page, and she submits", async () => {
      await page.getByLabel("Access code").fill(code.toLowerCase());
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toContainText("for Quarter 1 reports.");
      await addOnPage(page, "financial.pdf", run, "Financial report");
      await addOnPage(page, "performance.pdf", run, "Performance report");
      await page.getByRole("button", { name: "Submit" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sent");
    });

    await test.step("her submission is identified by the link and the code", async () => {
      const shown = await api(reviewer.ctx).get<CaseDetail>(casePath as string);
      const q1 = shown.decisions.filter((d) => d.requirement_id === "q1-reports").at(-1);
      expect(q1?.identification_method).toBe("participant_link_code");
    });
  } finally {
    await cleanUp(admin.ctx, casePath, project.slug);
  }
});
