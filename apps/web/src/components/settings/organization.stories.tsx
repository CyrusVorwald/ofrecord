import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { failure, json } from "@/testing/fixtures";
import {
  administrator,
  mockApi,
  offline,
  projectAdministrator,
  withShell,
} from "@/testing/stories";
import { OrganizationPage } from "./organization";

type Settings = Output<"get-organization-settings">;
/** The settings of a deployment that allows require, unset, so require is in force. */
const unset: Settings = {
  checks_ceiling: null,
  checks_ceiling_default: "require",
  checks_ceiling_profile: "require",
  checks_ceiling_in_force: "require",
};
const queries = (settings: Settings, reader = administrator()) => [
  [keys.organizationSettings(), settings],
  [keys.session(), reader],
];
let sent: Record<string, unknown> | undefined;

const meta = {
  title: "Settings/Organization",
  component: OrganizationPage,
  parameters: { layout: "fullscreen", queries: queries(unset) },
  beforeEach: () => {
    sent = undefined;
    mockApi([
      [
        /PATCH \/api\/v1\/organization\/settings$/,
        (_request, body) => {
          sent = body;
          return json(200, { ...unset, checks_ceiling: body.checks_ceiling });
        },
      ],
      // What the last save stored, as the read after it answers.
      [
        /GET \/api\/v1\/organization\/settings$/,
        () => json(200, { ...unset, checks_ceiling: sent?.checks_ceiling ?? null }),
      ],
    ]);
  },
  decorators: [withShell],
} satisfies Meta<typeof OrganizationPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const facts = (canvas: ReturnType<typeof within>) =>
  [...canvas.getAllByRole("term")].map((t) => [t.textContent, t.nextElementSibling?.textContent]);

/**
 * To an administrator, what unset means, the most the deployment allows, and what is in force; the
 * ceiling a select of Not set and each value up to the profile's, and Save described by the
 * registry's confirmation, disabled while nothing changed, which sends the value chosen and keeps
 * focus, disabled again once the value is stored.
 */
export const Administrator: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(facts(canvas)).toEqual([
      ["When not set", "Require"],
      ["This deployment allows at most", "Require"],
      ["In force", "Require"],
    ]);
    const ceiling = canvas.getByRole("combobox", { name: "Check ceiling" });
    await expect(ceiling).toHaveValue("");
    await expect(
      within(ceiling)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Not set", "Off", "Advise", "Require"]);
    const save = canvas.getByRole("button", { name: "Save" });
    await expect(save).toHaveAccessibleDescription("Change the check ceiling.");
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await userEvent.selectOptions(ceiling, "advise");
    await expect(save).not.toHaveAttribute("aria-disabled", "true");
    await userEvent.click(save);
    await waitFor(() => expect(sent).toEqual({ checks_ceiling: "advise" }));
    await waitFor(() => expect(save).toHaveAttribute("aria-disabled", "true"));
    await expect(save).toHaveFocus();
    await expect(ceiling).toHaveValue("advise");
  },
};

const stored: Settings = { ...unset, checks_ceiling: "advise", checks_ceiling_in_force: "advise" };

/** From a stored ceiling, Not set sends null, which unsets it. */
export const Unset: Story = {
  parameters: { queries: queries(stored) },
  play: async ({ canvas, userEvent }) => {
    const ceiling = canvas.getByRole("combobox", { name: "Check ceiling" });
    await expect(ceiling).toHaveValue("advise");
    await userEvent.selectOptions(ceiling, "");
    await userEvent.click(canvas.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toEqual({ checks_ceiling: null }));
  },
};

/** A reader who administers a project but not the organization reads the ceiling as text. */
export const ReadOnly: Story = {
  parameters: { queries: queries(unset, projectAdministrator()) },
  play: async ({ canvas }) => {
    await expect(facts(canvas).at(-1)).toEqual(["Check ceiling", "Not set"]);
    await expect(canvas.queryByRole("combobox", { name: "Check ceiling" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Save" })).toBeNull();
  },
};

const above: Settings = {
  checks_ceiling: "require",
  checks_ceiling_default: "advise",
  checks_ceiling_profile: "advise",
  checks_ceiling_in_force: "advise",
};
const refusal = "Sentinel this deployment allows check settings up to advise.";

/**
 * A stored value above a lowered profile stays offered, as stored, Save disabled until another is
 * chosen; a refusal shows under Save.
 */
export const AboveProfileRefusal: Story = {
  parameters: { queries: queries(above) },
  beforeEach: () =>
    mockApi([
      [
        /PATCH \/api\/v1\/organization\/settings$/,
        () =>
          json(
            422,
            failure("refused", refusal, { refusal: { code: "checks-ceiling-above-profile" } }),
          ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const ceiling = canvas.getByRole("combobox", { name: "Check ceiling" });
    await expect(ceiling).toHaveValue("require");
    await expect(
      within(ceiling)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Not set", "Off", "Advise", "Require"]);
    const save = canvas.getByRole("button", { name: "Save" });
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await userEvent.selectOptions(ceiling, "off");
    await userEvent.click(save);
    await expect(await canvas.findByText(refusal)).toBeVisible();
  },
};

/** Offline, the page says once why Save is disabled, and Save names it. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas }) => {
    const why = "You are offline. Changes need a connection.";
    await expect(canvas.getAllByText(why)).toHaveLength(1);
    const save = canvas.getByRole("button", { name: "Save" });
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await expect(save).toHaveAccessibleDescription(`Change the check ceiling. ${why}`);
  },
};
