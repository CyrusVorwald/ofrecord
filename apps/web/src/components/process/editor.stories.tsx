import type { ProcessDefinition, Requirement } from "@ofrecord/schemas";
import type { StoryObj } from "@storybook/react-vite";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { organizationSettingsOptions } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  editorApi as api,
  caseListExtras,
  caseRow,
  editorMeta,
  inPalette,
  never,
  offline,
  openPalette,
  PROCESS_ID,
  PROJECT_ID,
  page,
  people,
  processListItem,
  processVersion,
  purchaseDefinition,
  purchaseSentences,
  editorQueries as queries,
  recorded,
  sentinelOutcomes,
  sentinelSentences,
  sentOnce,
  session,
  settled,
  unfolded,
  untilAnswered,
  purchaseV2 as v2,
  withToaster,
} from "@/testing/stories";

const v3 = processVersion(3, { definition: purchaseDefinition, sentences: purchaseSentences });
const changed: ProcessDefinition = { ...purchaseDefinition, description: "Sentinel why." };
/** A check's answer on the changed draft: no findings unless `fields` say otherwise. */
const answer = (fields: object = {}) => ({
  findings: [],
  blocking: false,
  sentences: sentinelSentences(changed),
  outcomes: sentinelOutcomes(changed),
  changes: [],
  change_parts: [],
  checks_unavailable: null,
  role_holders: {},
  starts_with: null,
  ...fields,
});
const checking = /POST .*\/process-check$/;
const saving = /POST .*\/processes\/[^/]+\/versions$/;

const meta = { title: "Process/Editor", ...editorMeta() };
export default meta;
type Story = StoryObj<typeof meta>;

const save = (canvas: ReturnType<typeof within>, n = 3) =>
  canvas.getByRole("button", { name: `Publish version ${n}` });
/** Presses Publish once the draft may be published. */
const publish = async (canvas: ReturnType<typeof within>) => {
  await waitFor(() => expect(save(canvas)).not.toHaveAttribute("aria-disabled", "true"));
  await userEvent.click(save(canvas));
};
const report = (canvas: ReturnType<typeof within>) =>
  within(canvas.getByRole("region", { name: "Verification report" }));

/**
 * The current version as it was saved: its stack in the server's sentences, and Save disabled with
 * why, described by the registry's confirmation.
 */
export const Unchanged: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Purchase request", level: 1 })).toBeVisible();
    await waitFor(() => expect(report(canvas).getByText("No findings.")).toBeVisible());
    await expect(save(canvas)).toHaveAttribute("aria-disabled", "true");
    // Described by why it is disabled alone; what publishing does is said once, under the heading.
    await expect(save(canvas)).toHaveAccessibleDescription("No changes to publish.");
    await expect(
      canvas.getByText("New cases use version 3. Cases already open stay on their version."),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: purchaseSentences.requirements.budget }),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Discard changes" })).toBeNull();
    // The intake is the stack's first card, closed to one line (AU-7).
    await expect(canvas.getByRole("button", { name: /^Intake: Starts from / })).toBeVisible();
    await expect(canvas.queryByRole("combobox", { name: "Intake form" })).toBeNull();
    await expect(canvas.queryByRole("region", { name: "What changes" })).toBeNull();
  },
};

let checkedFrom: unknown;

/**
 * Once the draft differs from its version, what saving it changes shows under Save, as the server
 * wrote it against the version the draft was edited from.
 */
export const WhatChanges: Story = {
  beforeEach: api(
    [
      [
        checking,
        (_request, body) => {
          checkedFrom = body.base_version_id;
          return json(200, answer({ changes: ["Sentinel the description changed."] }));
        },
      ],
    ],
    { draft: changed },
  ),
  play: async ({ canvas }) => {
    const changes = await canvas.findByRole("region", { name: "What changes" });
    await expect(within(changes).getByRole("listitem")).toHaveTextContent(
      "Sentinel the description changed.",
    );
    await expect(checkedFrom).toBe(v2.id);
  },
};

/** A draft that changed and checks clean: Save enabled, described by the confirmation alone. */
export const ChangedAndClean: Story = {
  beforeEach: api([], { draft: changed }),
  play: async ({ canvas }) => {
    await waitFor(() => expect(save(canvas)).not.toHaveAttribute("aria-disabled", "true"));
    await expect(save(canvas)).not.toHaveAttribute("aria-describedby");
    await expect(report(canvas).getByText("No findings.")).toBeVisible();
    await expect(report(canvas).getByRole("status")).toHaveTextContent("You can publish now.");
    await expect(canvas.getByRole("textbox", { name: "Description" })).toHaveValue("Sentinel why.");
    await expect(canvas.getByRole("button", { name: "Discard changes" })).toBeVisible();
  },
};

/** The definitions each check of the reminders story was sent, in order. */
const remindersChecked: ProcessDefinition[] = [];

/** Each definition sent to the check is kept in `remindersChecked`. */
const checkingReminders = api([
  [
    checking,
    (_request, body) => {
      remindersChecked.push(body.definition as ProcessDefinition);
      return json(200, answer());
    },
  ],
]);

/** Opens the Process settings card, with `remindersChecked` emptied, and sets its own reminders. */
const setOwnReminders = async (canvas: ReturnType<typeof within>) => {
  remindersChecked.length = 0;
  await userEvent.click(canvas.getByRole("button", { name: /^Process settings: Reminders: / }));
  const reminders = canvas.getByRole("combobox", { name: "Reminders" });
  await userEvent.selectOptions(reminders, "own");
  return reminders;
};
/** Sets the process's own reminders and types 0 in At most, once the check has been sent it. */
const typeCapZero = async (
  canvas: ReturnType<typeof within>,
  user: Pick<typeof userEvent, "clear" | "type">,
) => {
  const reminders = await setOwnReminders(canvas);
  const most = canvas.getByRole("spinbutton", { name: "At most" });
  await user.clear(most);
  await user.type(most, "0");
  await waitFor(() => expect(remindersChecked.at(-1)?.reminders?.max).toBe(0));
  return reminders;
};
/** Waits for the check to be sent `reminders` as the draft's. */
const remindersCheckedAs = (reminders: ProcessDefinition["reminders"]) =>
  waitFor(() => expect(remindersChecked.at(-1)?.reminders).toEqual(reminders));

/**
 * Reminders: the organization's default unless the process sets its own three numbers and cap,
 * which start at the deployment's and are sent as typed, or none.
 */
export const Reminders: Story = {
  beforeEach: checkingReminders,
  play: async ({ canvas }) => {
    remindersChecked.length = 0;
    // Reminders sit in the Process settings card after the milestones (AU-7).
    await userEvent.click(canvas.getByRole("button", { name: /^Process settings: Reminders: / }));
    const reminders = canvas.getByRole("combobox", { name: "Reminders" });
    await expect(reminders).toHaveValue("default");
    await userEvent.selectOptions(reminders, "own");
    const first = canvas.getByRole("spinbutton", { name: "First after business days" });
    await expect(first).toHaveValue(1);
    await userEvent.clear(first);
    await userEvent.type(first, "3");
    await remindersCheckedAs({
      firstAfterDays: 3,
      everyDays: 2,
      warnBeforeDays: 1,
      max: 5,
    });
    await userEvent.selectOptions(reminders, "none");
    await waitFor(() => expect(remindersChecked.at(-1)?.reminders?.max).toBe(0));
    // Back to the default, the draft is the version again, so nothing is left to check or save.
    await userEvent.selectOptions(reminders, "default");
    await expect(canvas.queryByRole("spinbutton", { name: "At most" })).toBeNull();
    await waitFor(() => expect(save(canvas)).toHaveAttribute("aria-disabled", "true"));
  },
};

/**
 * Emptying "At most" to retype it leaves it empty, never 0: the draft's own reminders keep sending,
 * with no cap of their own, which is the deployment's 5, as the field says under it (quality
 * web-14, D-11).
 */
export const EmptiedCapKeepsReminders: Story = {
  beforeEach: checkingReminders,
  play: async ({ canvas }) => {
    const reminders = await setOwnReminders(canvas);
    const most = canvas.getByRole("spinbutton", { name: "At most" });
    await userEvent.clear(most);
    await expect(most).toHaveValue(null);
    await expect(most).toHaveAccessibleDescription("Leave empty for 5.");
    await expect(reminders).toHaveValue("own");
    await remindersCheckedAs({
      firstAfterDays: 1,
      everyDays: 2,
      warnBeforeDays: 1,
    });
  },
};

/**
 * The reminders follow the draft: Undo after "Set for this process" says the organization's default
 * again, with no fields under it (quality web-14, D-12).
 */
export const RemindersFollowUndo: Story = {
  beforeEach: checkingReminders,
  decorators: [inPalette],
  play: async ({ canvas, userEvent }) => {
    await setOwnReminders(canvas);
    await expect(canvas.getByRole("spinbutton", { name: "At most" })).toBeVisible();
    await openPalette(userEvent);
    await userEvent.click(screen.getByRole("option", { name: /^Undo/ }));
    await waitFor(() =>
      expect(canvas.getByRole("combobox", { name: "Reminders" })).toHaveValue("default"),
    );
    await expect(canvas.queryByRole("spinbutton", { name: "At most" })).toBeNull();
  },
};

/** The four reminder fields are one group, named Reminders after the select that opened them. */
export const RemindersAreAGroup: Story = {
  beforeEach: checkingReminders,
  play: async ({ canvas }) => {
    await setOwnReminders(canvas);
    const group = within(canvas.getByRole("group", { name: "Reminders" }));
    await expect(group.getAllByRole("spinbutton")).toHaveLength(4);
  },
};

/**
 * A cap typed as 0 sends none, but the fields stay under "Set for this process" with focus in "At
 * most" while the person types, rather than the select turning to None under them (quality
 * web-14, D-12).
 */
export const CapTypedAsZero: Story = {
  beforeEach: checkingReminders,
  play: async ({ canvas, userEvent }) => {
    const reminders = await typeCapZero(canvas, userEvent);
    await expect(reminders).toHaveValue("own");
    await expect(canvas.getByRole("spinbutton", { name: "At most" })).toHaveFocus();
  },
};

/**
 * A cap typed as 0 keeps the four fields while focus moves among them; once focus has left them,
 * the select says None and the fields go (quality web-17, a).
 */
export const CapZeroLeftIsNone: Story = {
  beforeEach: checkingReminders,
  play: async ({ canvas, userEvent }) => {
    const reminders = await typeCapZero(canvas, userEvent);
    await userEvent.tab({ shift: true });
    await expect(
      canvas.getByRole("spinbutton", { name: "Warn business days before" }),
    ).toHaveFocus();
    await expect(reminders).toHaveValue("own");
    await userEvent.tab();
    await expect(canvas.getByRole("spinbutton", { name: "At most" })).toHaveFocus();
    await userEvent.tab();
    await waitFor(() => expect(reminders).toHaveValue("none"));
    await expect(canvas.queryByRole("spinbutton", { name: "At most" })).toBeNull();
    await expect(remindersChecked.at(-1)?.reminders?.max).toBe(0);
  },
};

/**
 * Focus coming back into the four fields after a typed 0 cancels the clear: a window switch blurs
 * At most with nothing focused, and once back, a key, or a press outside the fields that leaves
 * focus where it is, keeps them (quality web-17, a).
 */
export const CapZeroFocusBackKeeps: Story = {
  beforeEach: checkingReminders,
  play: async ({ canvas, userEvent }) => {
    const reminders = await typeCapZero(canvas, userEvent);
    const most = canvas.getByRole("spinbutton", { name: "At most" });
    most.blur();
    most.focus();
    await userEvent.keyboard("{Shift}");
    // A click outside the fields with no focus change, as on a control that keeps focus on press.
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await expect(reminders).toHaveValue("own");
    await expect(canvas.getByRole("spinbutton", { name: "At most" })).toHaveFocus();
  },
};

/** The Organization's own default reminders, which a process's own start from. */
const organizationReminders = { first_after_days: 3, every_days: 4, warn_before_days: 1, max: 7 };

/**
 * "Set for this process" starts from the numbers the Organization already uses, so a small change
 * is one edit (quality web-14, engine C-11).
 */
export const OwnStartsFromTheOrganization: Story = {
  parameters: { queries: queries({ reminders: organizationReminders }) },
  beforeEach: checkingReminders,
  play: async ({ canvas }) => {
    await setOwnReminders(canvas);
    const value = (name: string) => canvas.getByRole("spinbutton", { name });
    await expect(value("First after business days")).toHaveValue(3);
    await expect(value("Then every business days")).toHaveValue(4);
    await expect(value("Warn business days before")).toHaveValue(1);
    await expect(value("At most")).toHaveValue(7);
    await remindersCheckedAs({
      firstAfterDays: 3,
      everyDays: 4,
      warnBeforeDays: 1,
      max: 7,
    });
  },
};

/**
 * A number emptied under "Set for this process" is not carried to None: None takes the start's
 * number in its place, so the check marks nothing that is no longer drawn (quality web-14, C-11).
 */
export const EmptiedThenNone: Story = {
  beforeEach: checkingReminders,
  play: async ({ canvas, userEvent }) => {
    const reminders = await setOwnReminders(canvas);
    await userEvent.clear(canvas.getByRole("spinbutton", { name: "First after business days" }));
    await userEvent.selectOptions(reminders, "none");
    await remindersCheckedAs({
      firstAfterDays: 1,
      everyDays: 2,
      warnBeforeDays: 1,
      max: 0,
    });
  },
};

/**
 * Process settings opened while the Organization's settings are still being read waits inside its
 * card: the editor and its side panel stay (quality web-14 review, M1).
 */
export const SettingsReadPending: Story = {
  parameters: {
    queries: queries().filter(
      ([key]) => JSON.stringify(key) !== JSON.stringify(organizationSettingsOptions.queryKey),
    ),
  },
  beforeEach: api([[/GET .*\/organization\/settings$/, never]]),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Process settings: Reminders: / }));
    await settled();
    await expect(
      canvas.getByRole("button", { name: /^Process settings: Reminders: / }),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: /^Publish/ })).toBeVisible();
  },
};

const bypass = {
  code: "mandatory-bypass",
  level: "blocking",
  message: "Sentinel a case can bypass the budget review.",
  requirementIds: ["budget"],
  milestoneIds: ["approved"],
};

/**
 * A blocking report: what blocks saving under its own heading, then the warnings; a finding tied to
 * a requirement is a button that opens its card with focus on its name, and the card shows it too;
 * an ok finding is left out; Save disabled with why, and the status region names the first finding
 * that blocks.
 */
export const Blocking: Story = {
  beforeEach: api(
    [
      [
        checking,
        () =>
          json(
            200,
            answer({
              blocking: true,
              findings: [
                bypass,
                { code: "rule-gap", level: "warning", message: "Sentinel a warning." },
                { code: "sod-unverified", level: "ok", message: "Sentinel untied." },
              ],
            }),
          ),
      ],
    ],
    { draft: changed },
  ),
  play: async ({ canvas }) => {
    const finding = await report(canvas).findByRole("button", { name: bypass.message });
    await expect(report(canvas).getByRole("heading", { name: "Blocks saving" })).toBeVisible();
    await expect(report(canvas).queryByText("Sentinel untied.")).toBeNull();
    const warning = report(canvas).getByText("Sentinel a warning.");
    await expect(warning).toBeVisible();
    await expect(finding.compareDocumentPosition(warning)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await expect(report(canvas).getByRole("status")).toHaveTextContent(bypass.message);
    await expect(save(canvas)).toHaveAccessibleDescription(
      /Fix the blocking findings to publish\.$/,
    );
    await userEvent.click(finding);
    const card = within(canvas.getByRole("group", { name: "Sentinel budget review" }));
    await waitFor(() => expect(card.getByRole("textbox", { name: "Name" })).toHaveFocus());
    // In the report and in the card; the status region says it after how many block.
    await expect(canvas.getAllByText(bypass.message)).toHaveLength(2);
    await expect(report(canvas).getByRole("status")).toHaveTextContent(
      `1 finding blocks publishing. ${bypass.message}`,
    );
  },
};

/** While the draft is checked, Save waits, and after 300 ms the report says Checking. */
export const CheckingPending: Story = {
  beforeEach: api([[checking, never]], { draft: changed }),
  play: async ({ canvas }) => {
    await expect(await report(canvas).findByText("Checking")).toBeVisible();
    await expect(save(canvas)).toHaveAttribute("aria-disabled", "true");
    await expect(save(canvas)).not.toHaveAttribute("aria-describedby");
  },
};

/** A 400 marks the field it names, and the report sends the reader to it. */
export const FieldProblem: Story = {
  beforeEach: api(
    [
      [
        checking,
        () =>
          json(
            400,
            failure("invalid", "Check the fields marked.", {
              issues: [
                {
                  path: ["definition", "requirements", 1, "name"],
                  message: "Sentinel enter a name.",
                },
              ],
            }),
          ),
      ],
    ],
    { draft: changed },
  ),
  play: async ({ canvas }) => {
    await expect(
      await report(canvas).findByText("Fix the marked fields to see the report."),
    ).toBeVisible();
    await expect(save(canvas)).toHaveAccessibleDescription(/Fix the marked fields to publish\.$/);
    // With the draft's fields in question the server sends no sentences, so a card reads the
    // sentence its version saved, and closed, the problem a save named in it.
    await userEvent.click(
      canvas.getByRole("button", {
        name: `${purchaseSentences.requirements.budget} Sentinel enter a name.`,
      }),
    );
    const name = within(canvas.getByRole("group", { name: "Sentinel budget review" })).getByRole(
      "textbox",
      { name: "Name" },
    );
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(name).toHaveAccessibleDescription("Sentinel enter a name.");
  },
};

/** The first check answers with the purchase request's sentences, every later one a 400 at `path`. */
const answersThenProblem = (path: (string | number)[]) => () => {
  let checks = 0;
  return api([
    [
      checking,
      () =>
        checks++
          ? json(
              400,
              failure("invalid", "Check the fields marked.", {
                issues: [{ path: ["definition", ...path], message: "Sentinel enter a name." }],
              }),
            )
          : json(200, answer({ sentences: purchaseSentences })),
    ],
  ])();
};

/**
 * While a 400 stands, a card the reader changed reads its name: neither the last answer's sentence
 * nor its version's says what the draft now holds.
 */
export const FieldProblemAfterAnEdit: Story = {
  name: "Field problem after an edit",
  beforeEach: answersThenProblem(["stages", 0, "name"]),
  play: async ({ canvas }) => {
    const sentence = purchaseSentences.milestones.approved;
    await waitFor(() => expect(report(canvas).getByText("No findings.")).toBeVisible());
    await userEvent.click(canvas.getByRole("button", { name: sentence }));
    const card = within(canvas.getByRole("group", { name: "Sentinel approved" }));
    await userEvent.selectOptions(card.getByRole("combobox", { name: "Ends the case" }), "closed");
    await expect(
      await report(canvas).findByText("Fix the marked fields to see the report."),
    ).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.queryByRole("button", { name: sentence })).toBeNull());
    await expect(canvas.getByRole("button", { name: "Sentinel approved" })).toBeVisible();
  },
};

/**
 * While a 400 stands, a stage keeps the last answer's sentence as a step joins it, since a stage's
 * sentence never names its steps: it does not go and come back, so nothing under it moves (ST-1).
 */
export const StageSentenceHolds: Story = {
  name: "Stage sentence holds through a problem",
  beforeEach: answersThenProblem(["requirements", 4, "name"]),
  play: async ({ canvas }) => {
    const stage = purchaseSentences.stages.review;
    await waitFor(() => expect(report(canvas).getByText("No findings.")).toBeVisible());
    await expect(canvas.getByText(stage)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: /^Add step to / }));
    await expect(
      await report(canvas).findByText("Fix the marked fields to see the report."),
    ).toBeVisible();
    await expect(canvas.getByText(stage)).toBeVisible();
  },
};

/** The field problem in dark mode, its control's text still readable. */
export const FieldProblemDark: Story = {
  ...FieldProblem,
  globals: { theme: "dark" },
};

const warn = (n: number) => ({
  code: "rule-gap",
  level: "warning",
  message: `Sentinel warning ${n}.`,
});

/**
 * On a phone the report sits under the stack, so Publish has its count beside it (AUT-X4), a press
 * from the report, which takes focus; the polite status says the count too.
 */
export const CountAtPublish: Story = {
  tags: ["touch"],
  globals: { viewport: { value: "phone" } },
  beforeEach: api(
    [[checking, () => json(200, answer({ findings: [warn(1), warn(2), warn(3)] }))]],
    { draft: changed },
  ),
  play: async ({ canvas }) => {
    const count = await canvas.findByRole("button", {
      name: "3 warnings: go to the verification report",
    });
    await expect(count.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    // The count alone at 390 px, so the count, Discard and Publish fit beside the crumbs.
    await expect(within(count).getByText("3", { exact: true })).toBeVisible();
    await expect(within(count).getByText("3 warnings")).not.toBeVisible();
    const page = document.documentElement;
    await expect(page.scrollWidth).toBe(page.clientWidth);
    await userEvent.click(count);
    await expect(canvas.getByRole("heading", { name: "Verification report" })).toHaveFocus();
    await expect(report(canvas).getByRole("status")).toHaveTextContent(
      "3 warnings. You can publish now.",
    );
  },
};

/** On a phone a blocking finding is counted apart from the warnings, in its own colour (N6). */
export const CountAtPublishBlocking: Story = {
  globals: { viewport: { value: "phone" } },
  beforeEach: api(
    [
      [
        checking,
        () =>
          json(
            200,
            answer({
              findings: [
                { ...warn(1), code: "unknown-reference", level: "blocking" },
                warn(2),
                warn(3),
              ],
            }),
          ),
      ],
    ],
    { draft: changed },
  ),
  play: async ({ canvas }) => {
    const count = await canvas.findByRole("button", {
      name: "1 blocking, 2 warnings: go to the verification report",
    });
    await expect(within(count).getByText("1", { exact: true })).toHaveClass("text-destructive");
    await expect(within(count).getByText("2", { exact: true })).toBeVisible();
  },
};

/** At 1440 the report is beside the stack, so Publish has no count beside it. */
export const NoCountBesideTheReport: Story = {
  globals: { viewport: { value: "wide" } },
  beforeEach: api([[checking, () => json(200, answer({ findings: [warn(1)] }))]], {
    draft: changed,
  }),
  play: async ({ canvas }) => {
    await waitFor(() => expect(report(canvas).getByText("Sentinel warning 1.")).toBeVisible());
    await expect(
      canvas.queryByRole("button", { name: /go to the verification report$/ }),
    ).toBeNull();
  },
};

/** What the last publish sent. */
let published: Record<string, unknown> | undefined;

/**
 * The intake's card opens to its form and checks, and the settings' card, after the milestones,
 * to Reminders (AU-7); why the version is published is asked in the rail and sent with Publish
 * (AU-13).
 */
export const CardsAndWhy: Story = {
  beforeEach: api(
    [
      [
        saving,
        (_request, body) => {
          published = body;
          return never();
        },
      ],
    ],
    { draft: changed },
  ),
  play: async ({ canvas }) => {
    published = undefined;
    const intake = canvas.getByRole("button", { name: /^Intake: Starts from / });
    await userEvent.click(intake);
    await expect(canvas.getByRole("combobox", { name: "Intake form" })).toHaveValue(
      "purchase-request",
    );
    await userEvent.keyboard("{Escape}");
    await expect(canvas.getByRole("button", { name: /^Intake: / })).toHaveFocus();
    const settings = canvas.getByRole("button", {
      name: /^Process settings: Reminders: the organization's default · /,
    });
    await expect(settings).toBeVisible();
    await userEvent.type(
      canvas.getByRole("textbox", { name: "Why this version (optional)" }),
      "Sentinel audit asked.",
    );
    await waitFor(() => expect(save(canvas)).not.toHaveAttribute("aria-disabled", "true"));
    await userEvent.click(save(canvas));
    await waitFor(() => expect(published?.reason).toBe("Sentinel audit asked."));
  },
};

/** The saves a story sent, by body. */
const saves: Record<string, unknown>[] = [];

/** A save on its way: Sending, busy, and not sent twice when pressed again (quality web-14, D-22). */
export const SavePending: Story = {
  beforeEach: () => {
    saves.length = 0;
    return api(recorded([[saving, never]], saves), { draft: changed })();
  },
  play: async ({ canvas }) => {
    await publish(canvas);
    const sending = await canvas.findByRole("button", { name: "Sending" });
    await sentOnce(sending, () => saves.length, userEvent);
  },
};

/** A save the server refuses on its blocking findings shows its message and the report it carries. */
export const BlockingRefusal: Story = {
  beforeEach: api(
    [
      [
        saving,
        () =>
          json(
            422,
            failure("refused", "Sentinel the process cannot be saved.", {
              refusal: {
                code: "blocking-findings",
                message: "Sentinel the process cannot be saved.",
              },
              report: { findings: [bypass], blocking: true },
            }),
          ),
      ],
    ],
    { draft: changed },
  ),
  play: async ({ canvas }) => {
    await waitFor(() => expect(save(canvas)).not.toHaveAttribute("aria-disabled", "true"));
    await userEvent.click(save(canvas));
    const alert = await canvas.findByRole("alert");
    await expect(alert).toHaveTextContent("Sentinel the process cannot be saved.");
    const refused = canvas.getAllByRole("heading", { name: "Verification report" })[0];
    await expect(refused?.parentElement).toHaveTextContent(bypass.message);
  },
};

let sent: Record<string, unknown> | undefined;

/**
 * Another version was saved first: the save sends the version the draft was edited from, the
 * refusal reads the process again, and the notice says the draft is based on an older version,
 * with Save disabled and its line saying why; Keep my changes bases it on the version now current, so Save names the
 * version it will make, and focus goes to the heading.
 */
export const ProcessChanged: Story = {
  beforeEach: api(
    [
      [
        saving,
        (_request, body) => {
          sent = body;
          return json(
            422,
            failure("refused", "Sentinel version 3 was saved after the version you edited.", {
              refusal: { code: "process-changed", message: "Sentinel version 3 was saved." },
            }),
          );
        },
      ],
      [/GET .*\/processes\/[^/]+\/versions/, () => json(200, page([v3, v2]))],
      [
        /GET .*\/processes\?/,
        () =>
          json(
            200,
            page([processListItem({ current_version_id: v3.id, current_version_number: 3 })]),
          ),
      ],
    ],
    { draft: changed },
  ),
  play: async ({ canvas }) => {
    await waitFor(() => expect(save(canvas)).not.toHaveAttribute("aria-disabled", "true"));
    await userEvent.click(save(canvas));
    await expect(
      await canvas.findByText("Your changes are based on version 2; version 3 is now current."),
    ).toBeVisible();
    await expect(sent?.base_version_id).toBe(v2.id);
    await expect(canvas.queryByRole("alert")).toBeNull();
    await expect(save(canvas)).toHaveAttribute("aria-disabled", "true");
    await expect(save(canvas)).toHaveAccessibleDescription(
      /Version 3 was published after the version you edited\. Keep my changes to publish over it\.$/,
    );
    await expect(canvas.getByRole("link", { name: "See version 3" })).toHaveAttribute(
      "href",
      "/projects/purchasing/processes/purchase-request/versions/3",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Keep my changes" }));
    await waitFor(() => expect(save(canvas, 4)).not.toHaveAttribute("aria-disabled", "true"));
    await expect(canvas.queryByText(/is now current/)).toBeNull();
    await expect(canvas.getByRole("heading", { name: "Purchase request", level: 1 })).toHaveFocus();
  },
};

/** Version 3 removed the budget review, which the draft kept from version 2 edited. */
const [documents, budget] = purchaseDefinition.requirements;
const withoutBudget = processVersion(3, {
  definition: {
    ...purchaseDefinition,
    requirements: [documents as Requirement],
    stages: [
      {
        id: "review",
        name: "Sentinel review",
        requirements: ["documents"],
        completesAt: "approved",
      },
    ],
    milestones: [
      { id: "submitted", name: "Sentinel submitted", requires: ["documents"] },
      { id: "approved", name: "Sentinel approved", requires: ["documents"], final: "approved" },
    ],
  },
  sentences: purchaseSentences,
});
const editedBudget: ProcessDefinition = {
  ...purchaseDefinition,
  requirements: [
    documents as Requirement,
    { ...(budget as Requirement), name: "Sentinel budget check" },
  ],
};
let renewed: ProcessDefinition | undefined;

/**
 * Keep my changes bases the draft on a version that removed a part the draft edited, so its id is
 * one an earlier version gave a different part: its card offers Give it a new id, which takes an id
 * no version held, everywhere the draft names it, and keeps the card open on its name.
 */
export const RetiredId: Story = {
  parameters: { queries: queries({ versions: [withoutBudget, v2] }) },
  beforeEach: api(
    [
      [
        checking,
        (_request, body) => {
          renewed = body.definition as ProcessDefinition;
          return json(200, answer({ sentences: sentinelSentences(renewed) }));
        },
      ],
    ],
    { draft: editedBudget },
  ),
  play: async ({ canvas }) => {
    const renew = () => canvas.queryByRole("button", { name: "Give it a new id" });
    await userEvent.click(canvas.getByRole("button", { name: "Keep my changes" }));
    await userEvent.click(
      await canvas.findByRole("button", { name: "Sentinel budget check: sentinel review." }),
    );
    await userEvent.click(await waitFor(() => renew() as HTMLElement));
    await waitFor(() => expect(canvas.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await expect(canvas.getByRole("textbox", { name: "Name" })).toHaveValue(
      "Sentinel budget check",
    );
    await expect(renew()).toBeNull();
    await waitFor(() =>
      expect(renewed?.requirements.map((r) => r.id)).toEqual(["documents", "requirement"]),
    );
    await expect(renewed?.stages?.[0]?.requirements).toEqual(["documents", "requirement"]);
    await expect(renewed?.milestones[1]?.requires).toEqual(["requirement"]);
  },
};

/** A draft kept from a version that is no longer current says so as the editor opens. */
export const BaseMoved: Story = {
  parameters: { queries: queries({ versions: [v3, v2] }) },
  beforeEach: api([], { draft: changed }),
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Your changes are based on version 2; version 3 is now current."),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Keep my changes" }));
    await expect(canvas.queryByText(/is now current/)).toBeNull();
    await expect(save(canvas, 4)).toBeVisible();
  },
};

/** With nothing changed, a version saved since moves the draft onto it without a word. */
export const MovedWithNoChanges: Story = {
  parameters: { queries: queries({ versions: [v3, v2] }) },
  beforeEach: api([], { draft: purchaseDefinition }),
  play: async ({ canvas }) => {
    await expect(save(canvas, 4)).toHaveAccessibleDescription(/No changes to publish\.$/);
    await expect(canvas.queryByText(/is now current/)).toBeNull();
  },
};

/** Version 3 holds exactly the draft, as when this person saved it in another tab. */
const v3Saved = processVersion(3, { definition: changed, sentences: sentinelSentences(changed) });

/**
 * A newer version that is the draft itself is no conflict with oneself (IN-3): the draft moves onto
 * it, says it was saved, and the button names the next number (the authoring walkthrough, A29).
 */
export const SavedInAnotherTab: Story = {
  name: "Saved in another tab",
  decorators: [withToaster],
  parameters: { queries: queries({ versions: [v3Saved, v2] }) },
  beforeEach: api([], { draft: changed, note: "Sentinel why version 3." }),
  play: async ({ canvas }) => {
    await expect(save(canvas, 4)).toHaveAccessibleDescription(/No changes to publish\.$/);
    // The reason went with version 3; version 4 asks afresh (review S2).
    await expect(canvas.getByRole("textbox", { name: "Why this version (optional)" })).toHaveValue(
      "",
    );
    await expect(canvas.queryByText(/is now current/)).toBeNull();
    await expect(canvas.queryByText(/was published after the version you edited/)).toBeNull();
    await expect(
      await within(document.body).findByRole("dialog", {
        name: "Your changes were published as version 3.",
      }),
    ).toBeVisible();
  },
};

let reads = 0;

/** The reader's own save, while it reads the process again, is no version saved by another. */
export const MovedDuringOwnSave: Story = {
  beforeEach: () => {
    let checks = 0;
    reads = 0;
    return api(
      [
        [saving, () => json(201, v3)],
        // The check the save's invalidation sends never answers, so the save stays on its way.
        [checking, () => (checks++ ? never() : json(200, answer()))],
        [
          /GET .*\/processes\/[^/]+\/versions/,
          () => {
            reads++;
            return json(200, page([v3, v2]));
          },
        ],
        [
          /GET .*\/processes\?/,
          () => {
            reads++;
            return json(
              200,
              page([processListItem({ current_version_id: v3.id, current_version_number: 3 })]),
            );
          },
        ],
      ],
      { draft: changed },
    )();
  },
  play: async ({ canvas }) => {
    await publish(canvas);
    await untilAnswered(/GET .*\/processes(\/[^/]+\/versions|\?)/, 2);
    await expect(reads).toBe(2);
    await expect(canvas.getByRole("button", { name: "Sending" })).toBeVisible();
    await expect(canvas.queryByText(/is now current/)).toBeNull();
  },
};

/** The story's query client, so its play can read the versions again as an event would. */
let client: QueryClient | undefined;

/** Version 3, published by someone else, takes the budget review's deadline away. */
const noDeadline: ProcessDefinition = {
  ...purchaseDefinition,
  requirements: purchaseDefinition.requirements.map((r) => {
    if (r.id !== "budget") return r;
    const { deadlineHours: _, ...rest } = r;
    return rest;
  }),
};
const v3NoDeadline = processVersion(3, {
  definition: noDeadline,
  sentences: sentinelSentences(noDeadline),
});

/**
 * A move onto a newer version, with nothing changed here, starts the deadline's own choice again:
 * Due says what the version moved to holds, not the kind chosen before (quality web-14, D-12).
 */
export const MovedResetsDue: Story = {
  beforeEach: api([
    [/GET .*\/processes\/[^/]+\/versions/, () => json(200, page([v3NoDeadline, v2]))],
    [
      /GET .*\/processes\?/,
      () =>
        json(
          200,
          page([
            processListItem({ current_version_id: v3NoDeadline.id, current_version_number: 3 }),
          ]),
        ),
    ],
  ]),
  decorators: [
    (Story) => {
      client = useQueryClient();
      return <Story />;
    },
  ],
  play: async ({ canvas }) => {
    await userEvent.click(
      await canvas.findByRole("button", { name: "Sentinel budget review: sentinel review." }),
    );
    const budget = await unfolded(canvas, "Sentinel budget review");
    await expect(budget.getByRole("combobox", { name: "Due" })).toHaveValue("hours");
    // Someone else publishes version 3: the process and its versions are read again.
    await client?.invalidateQueries({ queryKey: keys.lists("processes") });
    await waitFor(() => expect(save(canvas, 4)).toBeVisible());
    const moved = await unfolded(canvas, "Sentinel budget review");
    await expect(moved.getByRole("combobox", { name: "Due" })).toHaveValue("");
    await expect(moved.queryByRole("spinbutton", { name: "Due within hours" })).toBeNull();
  },
};

/** Discard changes confirms in place, with Cancel focused. */
export const DiscardOpen: Story = {
  beforeEach: api([], { draft: changed }),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Discard changes" }));
    // Asked in a dialog over the editor, which nothing under it moves for.
    const dialog = await screen.findByRole("alertdialog", { name: "Discard changes?" });
    const confirm = within(dialog);
    await waitFor(() =>
      expect(confirm.getByText("Your changes to Purchase request will be lost.")).toBeVisible(),
    );
    await waitFor(() => expect(confirm.getByRole("button", { name: "Cancel" })).toHaveFocus());
  },
};

/** Offline, the latest report stays with a line that says why it does not change; Save waits. */
export const Offline: Story = {
  parameters: {
    queries: [
      ...queries(),
      [keys.processCheck(PROJECT_ID, PROCESS_ID, changed, v2.id), answer({ findings: [bypass] })],
    ],
  },
  beforeEach: () => {
    api([], { draft: changed })();
    return offline();
  },
  play: async ({ canvas }) => {
    await expect(
      report(canvas).getByText("You are offline. The report needs a connection."),
    ).toBeVisible();
    await expect(report(canvas).getByRole("button", { name: bypass.message })).toBeVisible();
    await expect(save(canvas)).toHaveAttribute("aria-disabled", "true");
  },
};

/**
 * A process with no version starts from nothing: Choose a form, and the problem the check names at
 * the intake form; Save makes version 1.
 */
export const Versionless: Story = {
  parameters: { queries: queries({ versions: [] }) },
  beforeEach: api([
    [
      checking,
      () =>
        json(
          400,
          failure("invalid", "Check the fields marked.", {
            issues: [
              { path: ["definition", "intake"], message: "Sentinel choose an intake form." },
            ],
          }),
        ),
    ],
  ]),
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Publishing makes version 1. New cases use it at once."),
    ).toBeVisible();
    // Closed, the intake's card says what to choose; the report's problem opens it at its field.
    await userEvent.click(
      await canvas.findByRole("button", { name: /^Intake: Choose the form a case starts from\./ }),
    );
    const intake = canvas.getByRole("combobox", { name: "Intake form" });
    await expect(intake).toHaveValue("");
    await expect(within(intake).getByRole("option", { name: "Choose a form" })).toBeInTheDocument();
    await waitFor(() =>
      // The contract's own words, found in the browser (owner, 24 October).
      expect(intake).toHaveAccessibleDescription("Choose an intake form."),
    );
    await expect(save(canvas, 1)).toHaveAttribute("aria-disabled", "true");
    await expect(canvas.getByText("No milestones")).toBeVisible();
  },
};

/** The palette offers Add stage only once there is a milestone for a stage to complete at. */
export const FromThePalette: Story = {
  name: "From the command palette",
  parameters: { queries: queries({ versions: [] }) },
  decorators: [inPalette],
  play: async ({ userEvent }) => {
    const offered = () => screen.queryByRole("option", { name: "Add stage" });
    await openPalette(userEvent);
    await expect(offered()).toBeNull();
    await userEvent.click(screen.getByRole("option", { name: "Add milestone" }));
    await waitFor(() => expect(screen.queryByText("No milestones")).toBeNull());
    await openPalette(userEvent);
    await waitFor(() => expect(offered()).toBeVisible());
  },
};

/** A reader who may not edit definitions is told so, with the way back to the process. */
export const NotPermitted: Story = {
  parameters: { queries: queries({ reader: session() }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("You cannot publish a version of this process")).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Back to Purchase request" })).toHaveAttribute(
      "href",
      "/projects/purchasing/processes/purchase-request",
    );
  },
};

/** What a try-out answers: one requirement that applies, asking Ada, and one that does not. */
const triedAnswer = {
  requirements: [
    {
      id: "budget",
      name: "Sentinel budget review",
      status: "open",
      applies: true,
      why: "Sentinel budget review applies to every case.",
      explanation: "Sentinel waiting on anyone with the Finance role.",
      due: "Sentinel it is due on 3 November 2026.",
      asked: [people.ada.id],
    },
    {
      id: "legal",
      name: "Sentinel legal review",
      status: "not_applicable",
      applies: false,
      why: "Sentinel legal review does not apply because Amount is 900.",
      explanation: null,
      due: null,
      asked: [],
    },
  ],
  milestones: [
    { id: "approved", name: "Approved", reached: false, explanation: "Sentinel not reached." },
  ],
  checks: ["Sentinel vendor named would run."],
  summary: "1 of 2 requirements apply. Nothing was saved or sent.",
};

/**
 * Try it (AU-1), as Airtable's Test automation runs on a real record: the draft run on one of the
 * process's cases, and the engine's sentences of what applies and why, whom it asks, the milestones,
 * and the checks that would run; nothing saved or sent.
 */
export const TryItOnACase: Story = {
  beforeEach: api([
    [
      /^GET .*\/cases\?.*process_id=/,
      () =>
        json(200, {
          items: [caseRow(8, { title: "Sentinel chairs" })],
          next_cursor: null,
          total: 1,
          group_totals: null,
          ...caseListExtras,
        }),
    ],
    [/^POST .*\/process-try$/, () => json(200, triedAnswer)],
  ]),
  play: async ({ canvas }) => {
    const tryIt = within(canvas.getByRole("region", { name: "Try it" }));
    await userEvent.click(tryIt.getByRole("radio", { name: "A case" }));
    const choice = await tryIt.findByRole("combobox", { name: "Case" });
    await waitFor(() => expect(choice).toHaveDisplayValue("Case 8: Sentinel chairs"));
    await userEvent.click(tryIt.getByRole("button", { name: "Try" }));
    await expect(
      await tryIt.findByText("1 of 2 requirements apply. Nothing was saved or sent."),
    ).toBeVisible();
    await expect(tryIt.getByText("Sentinel budget review applies to every case.")).toBeVisible();
    await expect(tryIt.getByText(/^Asked now:/)).toHaveTextContent("Asked now: Ada Approver");
    await expect(
      tryIt.getByText("Sentinel legal review does not apply because Amount is 900."),
    ).toBeVisible();
    await expect(tryIt.getByText("Sentinel vendor named would run.")).toBeVisible();
  },
};

/**
 * Past cases (backlog row 53): the draft replayed over the last 50 closed cases, each change a
 * sentence with the cases it differs on as links.
 */
export const TryItOnPastCases: Story = {
  beforeEach: api([
    [
      /^POST .*\/replay$/,
      () =>
        json(200, {
          cases: 50,
          summary:
            "Over the last 50 closed cases, this draft would have differed in 2 cases. Nothing was saved or sent.",
          changes: [
            {
              requirement_id: "budget",
              kind: "added",
              cases: [caseRow(8), caseRow(9)].map((c) => ({ id: c.id, number: c.number })),
              sentence: "2 of 50 cases would also have needed Sentinel budget review.",
            },
          ],
        }),
    ],
  ]),
  play: async ({ canvas }) => {
    const tryIt = within(canvas.getByRole("region", { name: "Try it" }));
    await userEvent.click(tryIt.getByRole("radio", { name: "Past cases" }));
    await userEvent.click(tryIt.getByRole("button", { name: "Replay" }));
    await expect(
      await tryIt.findByText("2 of 50 cases would also have needed Sentinel budget review."),
    ).toBeVisible();
    await expect(tryIt.getByRole("link", { name: "Case 8" })).toBeVisible();
  },
};

/**
 * A restore named in the address asks first where a draft is kept (review nit): Replace draft opens
 * the editor on version 1, saying it was restored from it.
 */
export const RestoreAsksFirst: Story = {
  args: { restore: 1 },
  parameters: {
    queries: queries({
      versions: [
        v2,
        processVersion(1, {
          definition: { ...purchaseDefinition, description: "Sentinel version 1." },
          sentences: purchaseSentences,
        }),
      ],
    }),
  },
  beforeEach: api([], { draft: { ...purchaseDefinition, description: "Sentinel kept draft." } }),
  play: async ({ canvas }) => {
    const question = within(
      await screen.findByRole("alertdialog", { name: "Replace your draft?" }),
    );
    await waitFor(() =>
      expect(
        question.getByText(
          "Your draft will be replaced with version 1. Its unsaved changes will be lost.",
        ),
      ).toBeVisible(),
    );
    await userEvent.click(question.getByRole("button", { name: "Replace draft" }));
    await expect(await canvas.findByText("Restored from version 1.")).toBeVisible();
  },
};

/** The draft's budget review applying when Amount is more than 1,000, which its intake form never fills. */
const whenLarge: ProcessDefinition = {
  ...purchaseDefinition,
  requirements: purchaseDefinition.requirements.map((r) =>
    r.id === "budget"
      ? { ...r, appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">", value: 1000 }] }] } }
      : r,
  ),
};
const skipped = {
  code: "never-applies",
  level: "blocking",
  message: "Sentinel budget review is skipped by every case.",
  requirementIds: ["budget"],
};
/**
 * A step every case skips (authoring B2): the report says so under Blocks saving and Save waits;
 * Try it offers no field for Amount, which a case you start never has, and says why; and the
 * answer says the finding under the step that does not apply.
 */
export const TryItSaysWhatACaseStartsWithout: Story = {
  beforeEach: api(
    [
      [
        checking,
        () => json(200, answer({ blocking: true, findings: [skipped], starts_with: ["urgent"] })),
      ],
      [
        /^POST .*\/process-try$/,
        () =>
          json(200, {
            ...triedAnswer,
            requirements: [
              {
                ...triedAnswer.requirements[1],
                id: "budget",
                why: "Sentinel budget review does not apply because Amount is not set.",
              },
            ],
            summary: "0 of 1 requirement applies. Nothing was saved or sent.",
          }),
      ],
    ],
    { draft: whenLarge },
  ),
  play: async ({ canvas }) => {
    await expect(
      await report(canvas).findByRole("button", { name: skipped.message }),
    ).toBeVisible();
    await expect(report(canvas).getByRole("heading", { name: "Blocks saving" })).toBeVisible();
    await expect(save(canvas)).toHaveAttribute("aria-disabled", "true");
    const tryIt = within(canvas.getByRole("region", { name: "Try it" }));
    // Amount, which no case starts with, is offered apart, as set during the case.
    const group = await tryIt.findByRole("group", { name: "Set during the case" });
    await expect(group).toHaveAccessibleDescription(
      "No case starts with these. Fill one in to try the case once someone sets it.",
    );
    await expect(within(group).getByRole("textbox", { name: /Sentinel amount/ })).toBeVisible();
    await userEvent.click(tryIt.getByRole("button", { name: "Try" }));
    const why = await tryIt.findByText(
      "Sentinel budget review does not apply because Amount is not set.",
    );
    await expect(why.closest("li")).toHaveTextContent(skipped.message);
  },
};

/**
 * A sample fact the server refuses shows at its field alone: the request's general sentence is not
 * said beside it, and the problem clears as the field changes (D-7).
 */
export const ASampleFactsProblemShowsAtItsFieldAlone: Story = {
  beforeEach: api(
    [
      [
        /^POST .*\/process-try$/,
        () =>
          json(
            400,
            failure("invalid", "The request is not valid.", {
              issues: [{ path: ["values", "amount"], message: "Sentinel enter a smaller amount." }],
            }),
          ),
      ],
    ],
    { draft: whenLarge },
  ),
  play: async ({ canvas }) => {
    const tryIt = within(canvas.getByRole("region", { name: "Try it" }));
    const amount = await tryIt.findByRole("textbox", { name: /Sentinel amount/ });
    await userEvent.type(amount, "5");
    await userEvent.click(tryIt.getByRole("button", { name: "Try" }));
    await waitFor(() =>
      expect(amount).toHaveAccessibleDescription(/Sentinel enter a smaller amount\./),
    );
    await expect(tryIt.queryByText("The request is not valid.")).toBeNull();
    await userEvent.type(amount, "0");
    await waitFor(() => expect(amount).not.toHaveAttribute("aria-invalid"));
  },
};
