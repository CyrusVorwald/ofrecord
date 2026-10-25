import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { json } from "@/testing/fixtures";
import {
  mockApi,
  PROJECT_ID,
  people,
  policyQueries,
  policyVersion,
  purchaseSentences,
  purchasing,
  session,
  withShell,
} from "@/testing/stories";
import { PolicyPage, PolicyVersionPage } from "./policy-page";

/** One decision made under the version, as the Decisions list answers it. */
const decision = (n: number) => ({
  id: `0190a000-0000-7000-8000-0000000007${String(n).padStart(2, "0")}`,
  case_id: `0190a000-0000-7000-8000-0000000008${String(n).padStart(2, "0")}`,
  case_number: n,
  case_title: `Sentinel case ${n}`,
  requirement_id: "budget",
  requirement_name: "Sentinel budget review",
  outcome: "Approve",
  effect: "satisfies",
  decided_by: people.ada,
  on_behalf_of: null,
  decided_at: "2026-10-01T09:00:00.000Z",
  channel: "web",
  how_identified: "signed_in",
  evidence_named: 1,
  evidence_opened: 1,
  draft: null,
});

/** The decisions under a version, `total` of them, the first `shown` listed; none cite it in words. */
const decisions =
  (total = 0, shown = Math.min(total, 10)) =>
  () =>
    mockApi([
      [
        /GET \/api\/v1\/projects\/[^/]+\/decisions\?/,
        () =>
          json(200, {
            items: Array.from({ length: shown }, (_, i) => decision(i + 1)),
            next_cursor: null,
            total,
            coverage: null,
            filter_words: "Policy version includes any of Sentinel procurement policy, version 2",
          }),
      ],
      [/GET \/api\/v1\/references\//, () => json(200, { items: [], total: 0, next_cursor: null })],
    ]);

const meta = {
  title: "Policies/Policy page",
  component: PolicyPage,
  args: { project: purchasing(), slug: "procurement-policy" },
  parameters: { layout: "fullscreen", queries: policyQueries() },
  beforeEach: decisions(),
  decorators: [withShell],
} satisfies Meta<typeof PolicyPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const ended = policyVersion(1, { effective_from: "2025-01-01", effective_until: "2026-01-01" });
const source = "https://example.gov/procurement";
const current = policyVersion(2, { source_url: source });

/**
 * The version in force today: its citation, its number over when it is in force, who saved it,
 * and its source, then its text with its lines kept; every version, the latest to start first, the
 * one in force marked and each other a link; the requirement that cites it, in the engine's
 * sentence, with its process; and New version for whoever may save one.
 */
export const InForce: Story = {
  parameters: { queries: policyQueries({ versions: [ended, current] }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel policy 3.1")).toBeVisible();
    const shown = within(canvas.getByRole("region", { name: "Version 2" }));
    await expect(shown.getAllByRole("definition").map((d) => d.textContent)).toEqual([
      "1 January 2026",
      "2 September 2026, 09:00 UTC",
      "Ada Approver",
      source,
    ]);
    await expect(shown.getByRole("link", { name: source })).toHaveAttribute("href", source);
    const text = canvas.getByText(/^Sentinel text of version 2\./);
    // The line break is kept as the text has it.
    await expect(text.innerText).toBe("Sentinel text of version 2.\nIts second line.");
    const versions = within(canvas.getByRole("list", { name: "Versions" }));
    const [inForce, earlier] = versions.getAllByRole("listitem");
    await expect(inForce).toHaveTextContent(
      /^Version 2In forceFrom1 January 2026Published2 September 2026, 09:00 UTCPublished by/,
    );
    await expect(earlier).toHaveTextContent(
      "Version 1From1 January 2025Until1 January 2026Published1 September 2026, 09:00 UTCPublished byAda ApproverThe first version.",
    );
    await expect(
      within(earlier as HTMLElement).getByRole("link", { name: "Version 1" }),
    ).toHaveAttribute("href", "/projects/purchasing/policies/procurement-policy/versions/1");
    const cited = within(canvas.getByRole("list", { name: "Cited in this project" }));
    await expect(cited.getAllByRole("listitem").map((r) => r.firstChild?.textContent)).toEqual([
      purchaseSentences.requirements.budget,
    ]);
    await expect(cited.getByRole("link", { name: "Purchase request" })).toHaveAttribute(
      "href",
      "/projects/purchasing/processes/purchase-request",
    );
    await expect(canvas.getByRole("link", { name: "New version" })).toHaveAttribute(
      "href",
      "/projects/purchasing/policies/procurement-policy/edit",
    );
  },
};

/**
 * A version saved to come into force later stays off the page until its day, listed first; one
 * saved after it to start earlier is listed by its day, under it.
 */
export const Scheduled: Story = {
  parameters: {
    queries: policyQueries({
      versions: [
        policyVersion(1),
        policyVersion(2, { effective_from: "2099-01-01" }),
        policyVersion(3, { effective_from: "2026-06-01" }),
      ],
      inForce: policyVersion(3, { effective_from: "2026-06-01" }),
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Version 3", level: 2 })).toBeVisible();
    const versions = within(canvas.getByRole("list", { name: "Versions" }));
    await expect(versions.getAllByRole("listitem").map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^Version 2From1 January 2099Published.*Published by/),
      expect.stringMatching(/^Version 3In forceFrom1 June 2026Published.*Published by/),
      expect.stringMatching(/^Version 1From1 January 2026Published.*Published by/),
    ]);
  },
};

/**
 * Each version's row says what it changed against the one before, as GitHub's revision list does:
 * the lines added and removed, the diff under them on press; one replaced by a later version from
 * the same day says so (authoring A26).
 */
export const RowChanges: Story = {
  parameters: {
    queries: policyQueries({
      versions: [policyVersion(1), policyVersion(2)],
      inForce: policyVersion(2),
    }),
  },
  play: async ({ canvas, userEvent }) => {
    const versions = within(canvas.getByRole("list", { name: "Versions" }));
    const [second, first] = versions.getAllByRole("listitem") as HTMLElement[];
    await expect(first).toHaveTextContent("Replaced the same day by version 2.");
    await expect(first).toHaveTextContent("The first version.");
    const changed = within(second as HTMLElement).getByRole("button", {
      name: "1 line added, 1 line removed",
    });
    await expect(changed).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(changed);
    await expect(
      within(second as HTMLElement).getByText("Sentinel text of version 1."),
    ).toBeVisible();
    await expect(second).not.toHaveTextContent("Replaced the same day");
  },
};

/**
 * A policy created and not yet given a version says so; what nothing in the project cites says so
 * too.
 */
export const NoVersion: Story = {
  args: { slug: "travel" },
  parameters: {
    queries: policyQueries({ versions: [], policy: { slug: "travel", citation: null } }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No version yet.")).toBeVisible();
    await expect(canvas.queryByRole("list", { name: "Versions" })).toBeNull();
    await expect(canvas.getByText("No requirement in this project cites it.")).toBeVisible();
    await expect(canvas.getByRole("link", { name: "New version" })).toBeVisible();
  },
};

/**
 * An organization's policy, to one who manages the project's definitions but not the
 * organization's: read, with no New version.
 */
export const OrganizationPolicy: Story = {
  parameters: { queries: policyQueries({ policy: { project_id: null } }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Version 2", level: 2 })).toBeVisible();
    await expect(canvas.queryByRole("link", { name: "New version" })).toBeNull();
  },
};

/** An organization's policy, to one who manages definitions across the organization: New version. */
export const OrganizationWideManager: Story = {
  parameters: {
    queries: policyQueries({
      policy: { project_id: null },
      reader: session(people.ada, {
        organization: ["project.read", "project.definitions.manage"],
        projects: { [PROJECT_ID]: ["project.read"] },
      }),
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link", { name: "New version" })).toHaveAttribute(
      "href",
      "/projects/purchasing/policies/procurement-policy/edit",
    );
  },
};

/** An earlier version on its own page, its facts and text, with the way to the one in force. */
export const EarlierVersion: Story = {
  parameters: { queries: policyQueries({ versions: [ended, current] }) },
  render: (args) => <PolicyVersionPage {...args} number={1} />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Version 1", level: 2 })).toBeVisible();
    await expect(canvas.getByText("Until")).toBeVisible();
    await expect(canvas.getByText(/^Sentinel text of version 1\./)).toBeVisible();
    await expect(canvas.getByRole("link", { name: "In force today: version 2" })).toHaveAttribute(
      "href",
      "/projects/purchasing/policies/procurement-policy",
    );
  },
};

/**
 * The decisions made under the version in force (AU-9), as Ramp keeps the rule each decision ran
 * under: the latest as the Decisions list's rows, each opening its case on the requirement, and
 * "All 39 decisions" to the Decisions list filtered to the version; Cited in pages and comments is
 * left out while nothing cites it.
 */
export const DecisionsUnderVersion: Story = {
  beforeEach: decisions(39),
  play: async ({ canvas }) => {
    const section = within(
      await canvas.findByRole("list", { name: "Decisions under this version" }),
    );
    const rows = section.getAllByRole("link");
    await expect(rows).toHaveLength(10);
    await expect(rows[0]).toHaveTextContent("Sentinel budget review");
    await expect(rows[0]).toHaveAttribute(
      "href",
      expect.stringContaining("/projects/purchasing/cases/0190a000-0000-7000-8000-000000000801"),
    );
    const all = canvas.getByRole("link", { name: "All 39 decisions" });
    await expect(all).toHaveAttribute(
      "href",
      expect.stringContaining("/projects/purchasing/decisions?filter="),
    );
    await expect(all.getAttribute("href")).toContain("policy_version");
    await expect(canvas.queryByRole("heading", { name: "Cited in pages and comments" })).toBeNull();
    await expect(canvas.queryByText("Nothing cites this yet.")).toBeNull();
  },
};

/** No decision yet under the version: said once. */
export const NoDecisionsYet: Story = {
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText("No decision in this project has been made under this version yet."),
    ).toBeVisible();
  },
};

/** Compare with another version shows the lines from the older to the newer (AU-3). */
export const CompareWith: Story = {
  parameters: { queries: policyQueries({ versions: [ended, current] }) },
  render: (args) => <PolicyVersionPage {...args} number={1} />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.selectOptions(
      canvas.getByRole("combobox", { name: "Compare with" }),
      "Version 2",
    );
    const changes = within(
      canvas.getByRole("region", { name: "Changes from version 1 to version 2" }),
    );
    await expect(changes.getByText("1 line added, 1 line removed.")).toBeVisible();
  },
};

/** A version's page shows what it changed from the version before it, line by line (AU-9). */
export const VersionChanges: Story = {
  parameters: { queries: policyQueries({ versions: [ended, current] }) },
  render: (args) => <PolicyVersionPage {...args} number={2} />,
  play: async ({ canvas }) => {
    const changes = within(canvas.getByRole("region", { name: "Changes from version 1" }));
    await expect(changes.getByText("1 line added, 1 line removed.")).toBeVisible();
    await expect(changes.getByText(/Sentinel text of version 1\./)).toBeVisible();
    await expect(changes.getByText(/Sentinel text of version 2\./)).toBeVisible();
  },
};
