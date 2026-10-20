import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { zoneLabel } from "@/lib/time-zones";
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
  case_mailbox: "cases@example.com",
  case_mailbox_available: true,
  calendar: null,
  reminders: null,
  reminders_default: { first_after_days: 1, every_days: 2, warn_before_days: 1, max: 5 },
  meetings: {
    capture: null,
    ai: null,
    capture_rules: null,
    notice_text: null,
    acknowledgement: null,
    calendar_reading: null,
    teams_tenant_id: null,
  },
  meetings_default: {
    capture: "transcript",
    ai: "off",
    capture_rules: [],
    notice_text: "This meeting is transcribed by OfRecord for the case record.",
    acknowledgement: "members_click",
    calendar_reading: true,
    teams_tenant_id: null,
  },
  assistant_enabled: null,
  assistant_enabled_default: true,
  assistant_available: true,
  assistant_in_force: true,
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
    let current: Settings = unset;
    mockApi([
      [
        /PATCH \/api\/v1\/organization\/settings$/,
        (_request, body) => {
          sent = body;
          current = {
            ...current,
            ...("checks_ceiling" in body
              ? { checks_ceiling: body.checks_ceiling as Settings["checks_ceiling"] }
              : {}),
            ...("calendar" in body ? { calendar: body.calendar as Settings["calendar"] } : {}),
            ...("reminders" in body ? { reminders: body.reminders as Settings["reminders"] } : {}),
          };
          return json(200, current);
        },
      ],
      // What the last save stored, as the read after it answers.
      [/GET \/api\/v1\/organization\/settings$/, () => json(200, current)],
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
    await expect(facts(canvas).slice(0, 3)).toEqual([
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
    await expect(save).toHaveAccessibleDescription("Change the organization's settings.");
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
    await expect(facts(canvas)).toContainEqual(["Check ceiling", "Not set"]);
    await expect(canvas.queryByRole("combobox", { name: "Check ceiling" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Save" })).toBeNull();
  },
};

const above: Settings = {
  ...unset,
  checks_ceiling: "require",
  checks_ceiling_default: "advise",
  checks_ceiling_profile: "advise",
  checks_ceiling_in_force: "advise",
  calendar: null,
  reminders: null,
  reminders_default: { first_after_days: 1, every_days: 2, warn_before_days: 1, max: 5 },
  assistant_enabled: null,
  assistant_enabled_default: true,
  assistant_available: true,
  assistant_in_force: true,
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
    await expect(save).toHaveAccessibleDescription(`Change the organization's settings. ${why}`);
  },
};

const newYork: NonNullable<Settings["calendar"]> = {
  time_zone: "America/New_York",
  working_days: [1, 2, 3, 4, 5],
  holidays: "us_federal",
  closed_days: [],
};

/**
 * Before an owner confirms one, the calendar is one sentence filled in already, the browser's zone,
 * Monday to Friday, and US federal holidays, said to count in UTC until confirmed; Confirm sends it
 * as it reads, and the sentence then stands with Change alone.
 */
export const CalendarToConfirm: Story = {
  play: async ({ canvas, userEvent }) => {
    const sentence = await canvas.findByText(
      /^Deadlines count in .+, Monday to Friday, skipping US federal holidays\.$/,
    );
    await expect(sentence).toBeVisible();
    await expect(
      canvas.getByText("Until you confirm it, deadlines count in UTC, every day."),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(sent).toEqual({
        calendar: {
          time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          working_days: [1, 2, 3, 4, 5],
          holidays: "us_federal",
          closed_days: [],
        },
      }),
    );
    await waitFor(() => expect(canvas.queryByRole("button", { name: "Confirm" })).toBeNull());
    // The settings read again after the save, which a loaded machine may take a moment over.
    await waitFor(() =>
      expect(
        canvas.queryByText("Until you confirm it, deadlines count in UTC, every day."),
      ).toBeNull(),
    );
    await expect(canvas.getByRole("button", { name: "Change the working calendar" })).toBeVisible();
  },
};

/**
 * Change opens the calendar's fields: the zone, a checkbox for each day in the week's order, and
 * the holidays. Save sends what they say, and the sentence reads it back; Cancel returns focus to
 * Change.
 */
export const CalendarChange: Story = {
  parameters: { queries: queries({ ...unset, calendar: newYork }) },
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.getByText(
        "Deadlines count in America/New_York, Monday to Friday, skipping US federal holidays.",
      ),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Change the working calendar" }));
    const form = within(canvas.getByRole("form", { name: "Working calendar" }));
    await expect(form.getByRole("combobox", { name: "Time zone" })).toHaveValue(
      zoneLabel("America/New_York"),
    );
    await expect(form.getAllByRole("checkbox")).toHaveLength(7);
    await userEvent.click(form.getByRole("checkbox", { name: "Friday" }));
    await userEvent.selectOptions(form.getByRole("combobox", { name: "Holidays" }), "none");
    await userEvent.click(form.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(sent).toEqual({
        calendar: {
          time_zone: "America/New_York",
          working_days: [1, 2, 3, 4],
          holidays: "none",
          closed_days: [],
        },
      }),
    );
    await expect(
      await canvas.findByText(
        "Deadlines count in America/New_York, Monday to Thursday, with no holidays.",
        {},
        { timeout: 5000 },
      ),
    ).toBeVisible();
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Change the working calendar" })).toHaveFocus(),
    );
  },
};

/**
 * The Organization's own closed days: a date field with Add puts one in the list, each with
 * Remove; Save sends them sorted with the rest, and the sentence names them after the holidays.
 */
export const CalendarClosedDays: Story = {
  parameters: {
    queries: queries({ ...unset, calendar: { ...newYork, closed_days: ["2026-11-27"] } }),
  },
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.getByText(
        "Deadlines count in America/New_York, Monday to Friday, skipping US federal holidays and 27 November 2026.",
      ),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Change the working calendar" }));
    const form = within(canvas.getByRole("form", { name: "Working calendar" }));
    await expect(form.getByText("27 November 2026")).toBeVisible();
    const add = form.getByRole("button", { name: "Add" });
    await expect(add).toBeDisabled();
    await userEvent.type(form.getByLabelText("Add a closed day"), "2026-12-24");
    await userEvent.click(add);
    await expect(form.getByText("24 December 2026")).toBeVisible();
    await userEvent.click(form.getByRole("button", { name: "Remove 27 November 2026" }));
    await expect(form.queryByText("27 November 2026")).toBeNull();
    await userEvent.selectOptions(
      form.getByRole("combobox", { name: "Holidays" }),
      "us_federal_dc",
    );
    await userEvent.click(form.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(sent).toEqual({
        calendar: { ...newYork, holidays: "us_federal_dc", closed_days: ["2026-12-24"] },
      }),
    );
    await expect(
      await canvas.findByText(
        "Deadlines count in America/New_York, Monday to Friday, skipping US federal holidays, Inauguration Day, and 24 December 2026.",
        {},
        { timeout: 5000 },
      ),
    ).toBeVisible();
  },
};

/** A refused working day shows at the days, and the form stays open. */
export const CalendarProblem: Story = {
  parameters: { queries: queries({ ...unset, calendar: newYork }) },
  beforeEach: () =>
    mockApi([
      [
        /PATCH \/api\/v1\/organization\/settings$/,
        () =>
          json(
            400,
            failure("invalid", "The request is not valid.", {
              issues: [
                { path: ["calendar", "working_days"], message: "Choose at least one working day." },
              ],
            }),
          ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Change the working calendar" }));
    const form = within(canvas.getByRole("form", { name: "Working calendar" }));
    for (const day of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"])
      await userEvent.click(form.getByRole("checkbox", { name: day }));
    await userEvent.click(form.getByRole("button", { name: "Save" }));
    await expect(await form.findByText("Choose at least one working day.")).toBeVisible();
  },
};

/** A reader who may not change it reads the calendar as its sentence, or that UTC counts until one is confirmed. */
export const CalendarReadOnly: Story = {
  parameters: { queries: queries(unset, projectAdministrator()) },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText(
        "Deadlines count in UTC, every day, until an organization owner confirms a working calendar.",
      ),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Change the working calendar" })).toBeNull();
  },
};

/**
 * The default reminders read as one sentence, the deployment's until set; Change opens the three
 * numbers and the cap, Save sends them, and the sentence reads them back.
 */
export const RemindersChange: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.getByText(
        "Reminders come first after 1 business day, then every 2 business days, with a warning 1 business day before the deadline, at most 5 to each assignment. A process may set its own.",
      ),
    ).toBeVisible();
    const section = within(canvas.getByRole("region", { name: "Reminders" }));
    await userEvent.click(section.getByRole("button", { name: "Change the reminders" }));
    const form = within(canvas.getByRole("form", { name: "Reminders" }));
    const max = form.getByRole("spinbutton", { name: "At most" });
    await userEvent.clear(max);
    await userEvent.type(max, "3");
    await userEvent.click(form.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(sent).toEqual({
        reminders: { first_after_days: 1, every_days: 2, warn_before_days: 1, max: 3 },
      }),
    );
    await expect(
      await canvas.findByText(/at most 3 to each assignment\. A process may set its own\.$/),
    ).toBeVisible();
  },
};

/**
 * Once confirmed, a change reaches new cases only, said under the sentence; Recompute open deadlines
 * asks to confirm with how many would move, then counts the open ones again and says how many moved.
 */
export const CalendarRecompute: Story = {
  parameters: { queries: queries({ ...unset, calendar: newYork }) },
  beforeEach: () =>
    mockApi([
      [
        /POST \/api\/v1\/organization\/recompute-deadlines$/,
        () => json(200, { cases: 3, moved: 7 }),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.getByText(
        "A change reaches cases started after it. Open deadlines keep the day they were set.",
      ),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Recompute open deadlines" }));
    await expect(
      await canvas.findByText(
        "This moves 7 open deadlines in 3 cases to the days they fall on in this calendar.",
      ),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Move 7 deadlines" }));
    await expect(await canvas.findByText("7 open deadlines moved in 3 cases.")).toBeVisible();
  },
};

/**
 * The assistant, under the deployment's: what not set means and what is in force; turning it off
 * sends the Organization's choice, which hides the panel for everyone in it.
 */
export const AssistantOff: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(facts(canvas).slice(3, 6)).toEqual([
      ["When not set", "On"],
      ["This deployment", "Serves the assistant"],
      ["In force", "On"],
    ]);
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Assistant" }), "off");
    await userEvent.click(canvas.getByRole("button", { name: "Save assistant setting" }));
    await waitFor(() => expect(sent).toEqual({ assistant_enabled: false }));
  },
};
