import { updateOrganizationSettings } from "@ofrecord/schemas/contracts/organization";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { chatWorkspacesOptions } from "@/lib/notifications";
import { documentTypeList } from "@/lib/tables";
import { fitsItsChoice } from "@/testing/fits";
import { failure, json } from "@/testing/fixtures";
import { layerShown } from "@/testing/stability";
import {
  administrator,
  mockApi,
  never,
  offline,
  projectAdministrator,
  session,
  settled,
  withShell,
  withToaster,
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
  default_home_view: null,
  calendar: {
    time_zone: "America/New_York",
    working_days: [1, 2, 3, 4, 5],
    holidays: "us_federal",
    closed_days: [],
  },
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
/** The Organization's document types: one an outside party sends, one only it holds (review B2). */
const types = [
  {
    id: "t1",
    slug: "financial-report",
    name: "Financial report",
    outside: true,
    archived_at: null,
    created_at: "2026-10-01T00:00:00Z",
  },
  {
    id: "t2",
    slug: "site-visit-report",
    name: "Site visit report",
    outside: false,
    archived_at: null,
    created_at: "2026-10-01T00:00:00Z",
  },
];
const queries = (settings: Settings, reader = administrator()) => [
  [keys.organizationSettings(), settings],
  [keys.session(), reader],
  [documentTypeList.queryKey, { items: types }],
  // Read with the page for a reader who may add Slack (D-4); this deployment draws no Slack cards.
  [chatWorkspacesOptions.queryKey, { slack: false, items: [] }],
];
let sent: Record<string, unknown> | undefined;
let moved = false;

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
            // Each part given replaces its own, as the server merges them (review S4).
            ...("calendar" in body
              ? {
                  calendar: {
                    ...(current.calendar as NonNullable<Settings["calendar"]>),
                    ...(body.calendar as Partial<NonNullable<Settings["calendar"]>>),
                  },
                }
              : {}),
            ...("reminders" in body ? { reminders: body.reminders as Settings["reminders"] } : {}),
            ...("assistant_enabled" in body
              ? { assistant_enabled: body.assistant_enabled as Settings["assistant_enabled"] }
              : {}),
          };
          return json(200, current);
        },
      ],
      // What the last save stored, as the read after it answers.
      [/GET \/api\/v1\/organization\/settings$/, () => json(200, current)],
    ]);
  },
  decorators: [withShell, withToaster],
} satisfies Meta<typeof OrganizationPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const body = within(document.body);
const lineOf = (row: string) => document.getElementById(`${row}-line`)?.textContent;

/**
 * General first, as Linear's Workspace page: the name, a field always shown, and the address name,
 * read only;
 * then one row per setting, its line saying what is in force and its select at the row's end. No
 * Save, and no confirmation sentence printed on the page (SA-8).
 */
export const Administrator: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "General" })).toBeVisible();
    await expect(canvas.getByRole("textbox", { name: "Name" })).toHaveValue("Example");
    await expect(lineOf("organization-slug")).toMatch(
      /^example\. Set when the organization was made/,
    );
    await expect(lineOf("checks-ceiling-row")).toBe(
      "Checks may hold a submission until it is fixed or given a reason. Not set here, so the deployment's default applies. This deployment allows up to require.",
    );
    const ceiling = canvas.getByRole("combobox", { name: "Check ceiling" });
    await expect(ceiling).toHaveValue("");
    await expect(
      within(ceiling)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Not set", "Off", "Advise", "Require"]);
    await expect(canvas.queryByRole("button", { name: "Save" })).toBeNull();
    await expect(canvas.queryByText("Change the organization's settings.")).toBeNull();
  },
};

/** Tightening is saved as it is chosen and said in a toast, whose Undo sends back what was stored. */
export const Tighten: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.selectOptions(
      canvas.getByRole("combobox", { name: "Check ceiling" }),
      "advise",
    );
    await waitFor(() => expect(sent).toEqual({ checks_ceiling: "advise" }));
    await expect(await body.findByText("Check ceiling set to advise")).toBeVisible();
    await userEvent.click(body.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(sent).toEqual({ checks_ceiling: null }));
  },
};

const stored: Settings = { ...unset, checks_ceiling: "advise", checks_ceiling_in_force: "advise" };

/** Loosening asks once first, in a dialog naming what checks will start doing; Allow sends it. */
export const LoosenAsksFirst: Story = {
  parameters: { queries: queries(stored) },
  play: async ({ canvas, userEvent }) => {
    const ceiling = canvas.getByRole("combobox", { name: "Check ceiling" });
    await expect(ceiling).toHaveValue("advise");
    await userEvent.selectOptions(ceiling, "require");
    const dialog = await body.findByRole("alertdialog");
    await expect(dialog).toHaveAccessibleDescription(
      "From now on: Checks may hold a submission until it is fixed or given a reason.",
    );
    await expect(sent).toBeUndefined();
    await userEvent.click(within(dialog).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(sent).toEqual({ checks_ceiling: "require" }));
  },
};

/** A reader who administers a project but not the organization reads the lines alone. */
export const ReadOnly: Story = {
  parameters: { queries: queries(unset, projectAdministrator()) },
  play: async ({ canvas }) => {
    await expect(lineOf("checks-ceiling-row")).toMatch(/^Checks may hold a submission/);
    await expect(canvas.queryByRole("combobox", { name: "Check ceiling" })).toBeNull();
    await expect(canvas.queryByRole("textbox", { name: "Name" })).toBeNull();
  },
};

const above: Settings = {
  ...unset,
  checks_ceiling: "require",
  checks_ceiling_default: "advise",
  checks_ceiling_profile: "advise",
  checks_ceiling_in_force: "advise",
};
const refusal = "Sentinel this deployment allows check settings up to advise.";

/** A stored value above a lowered profile stays offered, as stored; a refusal shows under its row. */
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
    await userEvent.selectOptions(ceiling, "off");
    await expect(await canvas.findByText(refusal)).toBeVisible();
  },
};

/** Offline, the page says once why, and each select names it. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas }) => {
    const why = "You are offline. Changes need a connection.";
    await expect(canvas.getAllByText(why)).toHaveLength(1);
    await expect(
      canvas.getByRole("combobox", { name: "Check ceiling" }),
    ).toHaveAccessibleDescription(expect.stringContaining(why));
  },
};

let renamed: Record<string, unknown> | undefined;
/** What update-organization answers for what was sent. */
const organizationRow = (body: Record<string, unknown>) => ({
  id: "x",
  name: body.name,
  short_name: body.short_name ?? null,
  slug: "example",
});
/** The name is a field always shown; Enter renames, said in a toast with Undo. No Rename, no Save. */
export const Rename: Story = {
  beforeEach: () =>
    mockApi([
      [
        /PATCH \/api\/v1\/organization$/,
        (_request, body) => {
          renamed = body;
          return json(200, { id: "x", name: body.name, short_name: null, slug: "example" });
        },
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    // The name, not the short name under it.
    const [field] = canvas.getAllByRole("textbox", { name: "Name" });
    await userEvent.clear(field as HTMLElement);
    await userEvent.type(field as HTMLElement, "Harbor County{Enter}");
    await waitFor(() => expect(renamed).toEqual({ name: "Harbor County" }));
    await expect(await body.findByText("Organization renamed to Harbor County")).toBeVisible();
  },
};

let marked: Record<string, unknown> | undefined;
/** Which types outside people may send, chosen per type with Undo (wave 7, review B2). */
export const DocumentTypes: Story = {
  beforeEach: () =>
    mockApi([
      [
        /PATCH \/api\/v1\/document-types\/site-visit-report$/,
        (_request, body) => {
          marked = body;
          return json(200, { ...types[1], outside: body.outside });
        },
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("Outside participants never send it.")).toBeVisible();
    // Each choice read whole, never cut short ("Only this organizatio"; clarity critique).
    const choice = canvas.getByRole("combobox", { name: "Site visit report" }) as HTMLSelectElement;
    await expect(fitsItsChoice(choice)).toBe(true);
    await userEvent.selectOptions(
      canvas.getByRole("combobox", { name: "Site visit report" }),
      "yes",
    );
    await waitFor(() => expect(marked).toEqual({ outside: true }));
    await expect(await body.findByText("Outside people may send Site visit report")).toBeVisible();
  },
};

let shortened: Record<string, unknown> | undefined;
/** The short name outside people's emails come from (wave 7, outside O1): set in place, with Undo. */
export const ShortName: Story = {
  beforeEach: () =>
    mockApi([
      [
        /PATCH \/api\/v1\/organization$/,
        (_request, body) => {
          shortened = body;
          return json(200, organizationRow(body));
        },
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const field = canvas.getByRole("textbox", { name: "Short name" });
    await expect(field).toHaveAccessibleDescription(
      "Who outside people's emails are from, where space is short. Empty uses the name.",
    );
    await userEvent.type(field, "Ex{Enter}");
    await waitFor(() => expect(shortened).toEqual({ name: "Example", short_name: "Ex" }));
    await expect(await body.findByText("Short name set to Ex")).toBeVisible();
  },
};

/**
 * While a rename is out, the field says it is saving; Escape takes nothing back that it cannot, and
 * what is typed meanwhile is kept, never replaced by the name that lands.
 */
export const RenameWhileSaving: Story = {
  beforeEach: () => mockApi([[/PATCH \/api\/v1\/organization$/, never]]),
  play: async ({ canvas, userEvent }) => {
    const field = canvas.getByRole("textbox", { name: "Name" });
    await userEvent.clear(field);
    await userEvent.type(field, "Harbor{Enter}");
    await waitFor(() => expect(field).toHaveAccessibleDescription("Saving…"));
    await userEvent.keyboard("{Escape}");
    await expect(field).toHaveValue("Harbor");
    await userEvent.type(field, " County");
    await expect(field).toHaveValue("Harbor County");
  },
};

const newYork: NonNullable<Settings["calendar"]> = {
  time_zone: "America/New_York",
  working_days: [1, 2, 3, 4, 5],
  holidays: "us_federal",
  closed_days: [],
};
const calendar = (canvas: ReturnType<typeof within>) =>
  within(canvas.getByRole("region", { name: "Working calendar" }));

/**
 * The calendar in force, set when the organization was made (owner, 22 October): its sentence and
 * each part, with nothing to confirm.
 */
export const CalendarInForce: Story = {
  play: async ({ canvas }) => {
    const section = calendar(canvas);
    await expect(
      section.getByText(
        "Deadlines count in America/New_York, Monday to Friday, skipping US federal holidays.",
      ),
    ).toBeVisible();
    await expect(section.queryByText(/confirm/i)).toBeNull();
    await expect(section.queryByRole("button", { name: "Confirm" })).toBeNull();
    await expect(section.getByRole("checkbox", { name: "Saturday" })).not.toBeChecked();
  },
};

/**
 * Each part saves on its own, said in a toast with Undo (the owner's walkthrough, 22 October): a
 * day off saved at once; the save's own line, its room held under the controls, says how many open
 * deadlines still count on the earlier calendar, with Move them, asked first, the one step that
 * changes open cases' dates; nothing under it moves (final review S9, review M4).
 */
export const CalendarSavesEachPart: Story = {
  beforeEach: () => {
    moved = false;
    return mockApi([
      [
        /PATCH \/api\/v1\/organization\/settings$/,
        (_request, body) => {
          sent = body;
          return json(200, {
            ...unset,
            calendar: { ...unset.calendar, ...(body.calendar as Partial<Settings["calendar"]>) },
          });
        },
      ],
      [
        /POST \/api\/v1\/organization\/recompute-deadlines$/,
        (_request, body) => {
          // Seven count on the earlier calendar until they are moved.
          if (!body.dry_run) moved = true;
          return json(200, body.dry_run && moved ? { cases: 0, moved: 0 } : { cases: 3, moved: 7 });
        },
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    const section = calendar(canvas);
    const reminders = canvas.getByRole("heading", { name: "Reminders" });
    const was = reminders.getBoundingClientRect();
    await userEvent.click(section.getByRole("checkbox", { name: "Friday" }));
    await waitFor(() => expect(sent).toEqual({ calendar: { working_days: [1, 2, 3, 4] } }));
    await expect(await body.findByText("Deadlines now count Monday to Thursday")).toBeVisible();
    await expect(body.getByRole("button", { name: "Undo" })).toBeVisible();
    await expect(
      await section.findByText("7 open deadlines in 3 cases still count on the earlier calendar."),
    ).toBeVisible();
    await expect(reminders.getBoundingClientRect()).toEqual(was);
    await userEvent.click(section.getByRole("button", { name: "Move them" }));
    // Asked first in a dialog over the page, the one step that changes open cases' dates.
    const question = await layerShown("alertdialog");
    await expect(
      question.getByText(
        "This moves 7 open deadlines in 3 cases to the days they fall on in this calendar.",
      ),
    ).toBeVisible();
    await userEvent.click(question.getByRole("button", { name: "Move 7 deadlines" }));
    await expect(await section.findByText("Moved 7 open deadlines in 3 cases.")).toBeVisible();
  },
};

/**
 * A closed day is the day typed, whatever the reader's zone (the walkthrough's 6.2): 24 December
 * reads "24 December 2026", saved at once.
 */
export const CalendarClosedDay: Story = {
  parameters: {
    queries: queries({ ...unset, calendar: { ...newYork, closed_days: ["2026-11-27"] } }),
  },
  play: async ({ canvas, userEvent }) => {
    const section = calendar(canvas);
    await expect(section.getByText("27 November 2026")).toBeVisible();
    const field = section.getByLabelText("Add a closed day");
    await userEvent.type(field, "2026-12-24");
    await userEvent.click(section.getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(sent).toEqual({ calendar: { closed_days: ["2026-11-27", "2026-12-24"] } }),
    );
  },
};

/** Under a coarse pointer, a closed day's Remove and Add are as tall as the date field (D-10). */
export const CalendarClosedDayTouch: Story = {
  tags: ["touch"],
  parameters: {
    queries: queries({ ...unset, calendar: { ...newYork, closed_days: ["2026-11-27"] } }),
  },
  play: async ({ canvas }) => {
    const section = calendar(canvas);
    for (const name of ["Remove 27 November 2026", "Add"])
      await expect(section.getByRole("button", { name }).getBoundingClientRect().height).toBe(44);
  },
};

let calendarSends: { bodies: Record<string, unknown>[]; release: () => void } | undefined;

/**
 * Two changes in a row (review S4): the controls wait while the first saves, the second sends its
 * own part from the calendar the first answered, and the first's Undo sends back only its part.
 */
export const CalendarTwoChangesInARow: Story = {
  beforeEach: () => {
    const bodies: Record<string, unknown>[] = [];
    let current = { ...newYork };
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    calendarSends = { bodies, release: () => release() };
    mockApi([
      [
        /PATCH \/api\/v1\/organization\/settings$/,
        async (_request, body) => {
          bodies.push(body);
          // The first save answers only once released, so the second control is tried meanwhile.
          if (bodies.length === 1) await gate;
          current = { ...current, ...(body.calendar as Partial<typeof current>) };
          return json(200, { ...unset, calendar: current });
        },
      ],
      [
        /POST \/api\/v1\/organization\/recompute-deadlines$/,
        () => json(200, { cases: 0, moved: 0 }),
      ],
      [/GET \/api\/v1\/organization\/settings$/, () => json(200, { ...unset, calendar: current })],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    const section = calendar(canvas);
    await userEvent.click(section.getByRole("checkbox", { name: "Friday" }));
    // While the first saves, every part waits.
    await waitFor(() =>
      expect(section.getByRole("checkbox", { name: "Thursday" })).toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
    // Greyed and taking no pick, but keeping focus, never natively disabled (D-2, KB-4).
    await expect(section.getByRole("combobox", { name: "Holidays" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    calendarSends?.release();
    await waitFor(() =>
      expect(section.getByRole("checkbox", { name: "Thursday" })).not.toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
    await userEvent.selectOptions(section.getByRole("combobox", { name: "Holidays" }), "none");
    await waitFor(() =>
      expect(calendarSends?.bodies).toEqual([
        { calendar: { working_days: [1, 2, 3, 4] } },
        { calendar: { holidays: "none" } },
      ]),
    );
    // The first toast's Undo sends back the working days alone, leaving the holidays changed.
    // The first toast: the nearest box around its title that holds an Undo.
    let first: HTMLElement | null = await body.findByText("Deadlines now count Monday to Thursday");
    while (first && !within(first).queryByRole("button", { name: "Undo" }))
      first = first.parentElement;
    await userEvent.click(within(first as HTMLElement).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(calendarSends?.bodies.at(-1)).toEqual({ calendar: { working_days: [1, 2, 3, 4, 5] } }),
    );
  },
};

/** Each calendar save held until the story releases it, one release per save, and how many came. */
let releaseSave: () => void = () => undefined;
let saves = 0;
/**
 * A working day pressed shows the change being saved at once, greyed, with "Saving…" in the held
 * line under the controls, every part waiting with focus kept and Holidays greyed, not disabled
 * (D-2); after a Move them, a later save says "Saving…" there too, never the moved count.
 */
export const CalendarShowsWhatSaves: Story = {
  beforeEach: () => {
    moved = false;
    saves = 0;
    releaseSave = () => undefined;
    let current = { ...newYork };
    return mockApi([
      [
        /PATCH \/api\/v1\/organization\/settings$/,
        async (_request, body) => {
          saves += 1;
          await new Promise<void>((done) => {
            releaseSave = done;
          });
          current = { ...current, ...(body.calendar as Partial<typeof current>) };
          return json(200, { ...unset, calendar: current });
        },
      ],
      [/GET \/api\/v1\/organization\/settings$/, () => json(200, { ...unset, calendar: current })],
      [
        /POST \/api\/v1\/organization\/recompute-deadlines$/,
        (_request, body) => {
          if (!body.dry_run) moved = true;
          return json(200, body.dry_run && moved ? { cases: 0, moved: 0 } : { cases: 1, moved: 2 });
        },
      ],
    ]);
  },
  parameters: { queries: queries({ ...unset, calendar: newYork }) },
  play: async ({ canvas, userEvent }) => {
    const section = calendar(canvas);
    const friday = section.getByRole("checkbox", { name: "Friday" });
    await userEvent.click(friday);
    await waitFor(() => expect(friday).not.toBeChecked());
    await expect(friday).toHaveFocus();
    for (const day of ["Monday", "Thursday", "Friday", "Saturday"])
      await expect(section.getByRole("checkbox", { name: day })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    await expect(section.getByText("Saving…")).toBeVisible();
    const holidays = section.getByRole("combobox", { name: "Holidays" });
    await expect(holidays).toHaveAttribute("aria-disabled", "true");
    await expect(holidays).not.toBeDisabled();
    await expect(getComputedStyle(holidays.parentElement as HTMLElement).opacity).toBe("0.5");
    await waitFor(() => expect(saves).toBe(1));
    releaseSave();
    await expect(
      await section.findByText("2 open deadlines in 1 case still count on the earlier calendar."),
    ).toBeVisible();
    await expect(section.queryByText("Saving…")).toBeNull();
    await expect(friday).not.toBeChecked();
    await userEvent.click(section.getByRole("button", { name: "Move them" }));
    const question = await layerShown("alertdialog");
    await userEvent.click(question.getByRole("button", { name: "Move 2 deadlines" }));
    await expect(await section.findByText("Moved 2 open deadlines in 1 case.")).toBeVisible();
    const saturday = section.getByRole("checkbox", { name: "Saturday" });
    await userEvent.click(saturday);
    await waitFor(() => expect(saturday).toBeChecked());
    await expect(section.getByText("Saving…")).toBeVisible();
    await expect(section.queryByText("Moved 2 open deadlines in 1 case.")).toBeNull();
    await waitFor(() => expect(saves).toBe(2));
    releaseSave();
    await waitFor(() => expect(section.queryByText("Saving…")).toBeNull());
    await expect(saturday).toBeChecked();
  },
};

/**
 * A refused change shows at its part, the server's sentence: the working days' problem said at
 * once and tied to their group, which describes it (D-9).
 */
export const CalendarRefused: Story = {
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
  parameters: {
    queries: queries({ ...unset, calendar: { ...newYork, working_days: [1] } }),
  },
  play: async ({ canvas, userEvent }) => {
    const section = calendar(canvas);
    await userEvent.click(section.getByRole("checkbox", { name: "Monday" }));
    await expect(await section.findByText("Choose at least one working day.")).toBeVisible();
    await expect(section.getByRole("group", { name: "Working days" })).toHaveAccessibleDescription(
      "Choose at least one working day.",
    );
    await expect(section.getByRole("alert")).toHaveTextContent("Choose at least one working day.");
    // Refused, the stored days show again.
    await expect(section.getByRole("checkbox", { name: "Monday" })).toBeChecked();
  },
};

/** A reader who may not change it reads the calendar as its sentence, with no control. */
export const CalendarReadOnly: Story = {
  parameters: { queries: queries(unset, session()) },
  play: async ({ canvas }) => {
    const section = calendar(canvas);
    await expect(
      section.getByText(
        "Deadlines count in America/New_York, Monday to Friday, skipping US federal holidays.",
      ),
    ).toBeVisible();
    await expect(section.queryByRole("checkbox")).toBeNull();
  },
};

/** Opens the reminders' dialog with Change and empties At most: the form and the field. */
async function clearedCap(
  canvas: ReturnType<typeof within>,
  userEvent: { click: (e: Element) => Promise<unknown>; clear: (e: Element) => Promise<unknown> },
) {
  const section = within(canvas.getByRole("region", { name: "Reminders" }));
  await userEvent.click(section.getByRole("button", { name: "Change the reminders" }));
  const form = within(await body.findByRole("form", { name: "Reminders" }));
  const max = form.getByRole("spinbutton", { name: "At most" });
  await userEvent.clear(max);
  return { form, max };
}

/**
 * The default reminders read as one sentence, the deployment's until set; Change opens the three
 * numbers and the cap in a dialog, Save sends them, and the sentence reads them back.
 */
export const RemindersChange: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.getByText(
        "Reminders come first after 1 business day, then every 2 business days, with a warning 1 business day before the deadline, at most 5 to each assignment. A process may set its own.",
      ),
    ).toBeVisible();
    const { form, max } = await clearedCap(canvas, userEvent);
    await userEvent.type(max, "3");
    await userEvent.click(form.getByRole("button", { name: "Save reminders" }));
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
 * Emptying a number to retype it leaves it empty, never 0; Save then is refused under the field in
 * the contract's own words, and nothing is sent. Nothing is sent because the browser's contract
 * check refuses it, and update-organization-settings is not a command, so the check asks the server
 * no dry run either (lib/api.ts, `asks`) (quality web-14, D-11).
 */
export const RemindersEmptied: Story = {
  play: async ({ canvas, userEvent }) => {
    const refused = updateOrganizationSettings.input.safeParse({
      reminders: { first_after_days: 1, every_days: 2, warn_before_days: 1 },
    });
    const sentence = refused.error?.issues.find(
      (i) => i.path.join(".") === "reminders.max",
    )?.message;
    if (!sentence) throw new Error("The contract takes reminders with no cap.");
    const { form, max } = await clearedCap(canvas, userEvent);
    await expect(max).toHaveValue(null);
    await userEvent.click(form.getByRole("button", { name: "Save reminders" }));
    await waitFor(() => expect(max).toHaveAccessibleDescription(sentence));
    await settled();
    await expect(sent).toBeUndefined();
  },
};

/**
 * The assistant, one row: turning it off is saved as chosen, which hides the panel for everyone in
 * the organization; turning it on again asks first.
 */
export const AssistantOff: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(lineOf("assistant-row")).toBe(
      "The assistant answers members and drafts reasons when asked. Not set here, so the deployment's default applies.",
    );
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Assistant" }), "off");
    await waitFor(() => expect(sent).toEqual({ assistant_enabled: false }));
  },
};

/**
 * With no tenant of its own, Microsoft tenant reads "Not connected" beside Connect, the
 * deployment's tenant only as a hint, never as the value (SA-8).
 */
export const TenantNotConnected: Story = {
  parameters: {
    queries: queries({
      ...unset,
      meetings_default: { ...unset.meetings_default, teams_tenant_id: "sentinel-tenant" },
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Not connected")).toBeVisible();
    await expect(
      canvas.getByText("This deployment's own tenant is sentinel-tenant."),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Connect Microsoft tenant" })).toBeVisible();
  },
};

/**
 * A case mailbox the server refuses says so once, at the field, never again under the form, and
 * clears as the field is typed in (D-7).
 */
export const ACaseMailboxProblemShowsOnce: Story = {
  beforeEach: () =>
    mockApi([
      [
        /PATCH \/api\/v1\/organization\/settings$/,
        () =>
          json(
            400,
            failure("invalid", "Sentinel use a mailbox in this tenant.", {
              issues: [
                { path: ["case_mailbox"], message: "Sentinel use a mailbox in this tenant." },
              ],
            }),
          ),
      ],
      [/GET \/api\/v1\/organization\/settings$/, () => json(200, unset)],
    ]),
  play: async ({ canvas, userEvent }) => {
    const mailbox = canvas.getByRole("textbox", { name: "Case mailbox" });
    await userEvent.clear(mailbox);
    await userEvent.type(mailbox, "cases@elsewhere.gov");
    await userEvent.click(canvas.getByRole("button", { name: "Save meeting settings" }));
    await waitFor(() =>
      expect(mailbox).toHaveAccessibleDescription(/Sentinel use a mailbox in this tenant\.$/),
    );
    await expect(canvas.getAllByText("Sentinel use a mailbox in this tenant.")).toHaveLength(1);
    await userEvent.type(mailbox, "x");
    await waitFor(() => expect(mailbox).not.toHaveAttribute("aria-invalid"));
  },
};
