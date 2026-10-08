import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor, within } from "storybook/test";
import { commandResult, failure, json } from "@/testing/fixtures";
import {
  caseQueries,
  mockApi,
  never,
  offline,
  preview,
  requirementOf,
  storyCase,
  suggestAnswer,
} from "@/testing/stories";
import { DecisionPanel } from "./decision-panel";

const detail = storyCase({ return_asks_setting: "advise" });

const meta = {
  title: "Case/Return asks",
  component: DecisionPanel,
  parameters: { queries: caseQueries() },
  args: { detail, requirement: requirementOf(detail, "budget"), onDecided: fn() },
  decorators: [
    (Story) => (
      <div className="max-w-md p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DecisionPanel>;
export default meta;
type Story = StoryObj<typeof meta>;
type Context = Parameters<NonNullable<Story["play"]>>[0];
type Canvas = Context["canvas"];

/** The suggestion bodies a story sent, and the decisions it posted. */
const suggested: Record<string, unknown>[] = [];
const decided: Record<string, unknown>[] = [];
const answering =
  (suggest: () => Response | Promise<Response>, decide: () => Response = () => json(200, {})) =>
  () => {
    for (const list of [suggested, decided]) list.length = 0;
    mockApi([
      [/\?dry_run=true$/, (_r, body) => json(200, preview(`Sentinel confirm ${body.outcome}.`))],
      [
        /POST .*\/return-asks$/,
        (_r, body) => {
          suggested.push(body);
          return suggest();
        },
      ],
      [
        /POST .*\/decide$/,
        (_r, body) => {
          decided.push(body);
          return decide();
        },
      ],
    ]);
  };
const asks = (canvas: Canvas) => canvas.getByRole("region", { name: "Asks" });
/** Writes `reason`, then puts Return under intent, which opens the asks. */
const open = async ({ canvas, userEvent }: Pick<Context, "canvas" | "userEvent">, reason = "") => {
  if (reason) await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), reason);
  await userEvent.hover(canvas.getByRole("button", { name: "Return" }));
};
/** Presses Return once its confirmation, for the body as it stands, shows. */
const returnIt = async ({ canvas, userEvent }: Pick<Context, "canvas" | "userEvent">) => {
  await userEvent.unhover(canvas.getByRole("button", { name: "Return" }));
  await userEvent.hover(canvas.getByRole("button", { name: "Return" }));
  await canvas.findByText("Sentinel confirm Return.");
  await userEvent.click(canvas.getByRole("button", { name: "Return" }));
};
const LINE = "Sentinel the requester will be asked for these.";

/** Closed until Return is under intent; then, before the first answer, empty with a spinner. */
export const Loading: Story = {
  beforeEach: answering(never),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByRole("region", { name: "Asks" })).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await expect(suggested).toEqual([]);
    await open({ canvas, userEvent });
    await waitFor(() => expect(suggested).toHaveLength(1));
    await expect(suggested[0]).toEqual({ requirement_id: "budget", outcome: "Return" });
    await waitFor(() => expect(asks(canvas).querySelector('[data-slot="spinner"]')).not.toBeNull());
    await expect(within(asks(canvas)).queryByRole("listitem")).toBeNull();
    await expect(canvas.queryByText(LINE)).toBeNull();
  },
};

/** Over a blank reason the line waits for one, and nothing is listed. */
export const BlankReason: Story = {
  name: "Blank reason",
  beforeEach: answering(() => json(200, suggestAnswer([]))),
  play: async ({ canvas, userEvent }) => {
    await open({ canvas, userEvent });
    await within(asks(canvas)).findByRole("combobox", { name: "Ask for" });
    await expect(canvas.queryByText(LINE)).toBeNull();
    await expect(within(asks(canvas)).queryByRole("listitem")).toBeNull();
  },
};

/** The server's line, then each suggested ask with Remove; the rest to add from, by their sentences. */
export const Suggested: Story = {
  beforeEach: answering(() => json(200, suggestAnswer())),
  play: async ({ canvas, userEvent }) => {
    await open({ canvas, userEvent }, "Unsigned.");
    await expect(await canvas.findByText(LINE)).toBeVisible();
    const region = asks(canvas);
    await expect(within(region).getByText("Sentinel ask about the quote.")).toBeVisible();
    await expect(
      within(region).getByRole("button", { name: "Remove: Sentinel ask about the quote." }),
    ).toBeVisible();
    const select = within(region).getByRole("combobox", { name: "Ask for" });
    await expect([...(select as HTMLSelectElement).options].map((o) => o.textContent)).toEqual([
      "Sentinel ask about the check.",
      "Sentinel ask about the vendor.",
    ]);
    await expect(within(region).getByRole("button", { name: "Add ask" })).toBeVisible();
    await expect(within(region).getByRole("button", { name: "Add your own ask" })).toBeVisible();
  },
};

/** No model: the server says so, nothing is suggested, and every candidate is there to pick. */
export const Unavailable: Story = {
  beforeEach: answering(() => json(200, suggestAnswer([], "Sentinel suggestions are away."))),
  play: async ({ canvas, userEvent }) => {
    await open({ canvas, userEvent }, "Unsigned.");
    await expect(await canvas.findByText("Sentinel suggestions are away.")).toBeVisible();
    await expect(within(asks(canvas)).queryByRole("listitem")).toBeNull();
    const select = within(asks(canvas)).getByRole("combobox", { name: "Ask for" });
    await expect((select as HTMLSelectElement).options).toHaveLength(3);
  },
};

/**
 * A suggestion removed stays removed as the reason changes, one shown stays when a later answer
 * no longer suggests it, one added is kept, and the Return carries them, a suggestion naming the
 * run that suggested it.
 */
export const Edited: Story = {
  beforeEach: () => {
    let calls = 0;
    answering(() => json(200, suggestAnswer(calls++ === 0 ? ["quote", "vendor"] : ["vendor"])))();
  },
  play: async ({ canvas, userEvent }) => {
    await open({ canvas, userEvent }, "Unsigned");
    await canvas.findByText(LINE);
    await userEvent.click(
      canvas.getByRole("button", { name: "Remove: Sentinel ask about the vendor." }),
    );
    await userEvent.selectOptions(
      canvas.getByRole("combobox", { name: "Ask for" }),
      "Sentinel ask about the check.",
    );
    await userEvent.click(within(asks(canvas)).getByRole("button", { name: "Add ask" }));
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), ".");
    // Sent once 400 ms after the last change to the reason, with the reason as typed.
    await waitFor(() => expect(suggested).toHaveLength(2));
    await expect(suggested[1]).toMatchObject({ rationale: "Unsigned." });
    await expect(
      canvas.queryByRole("button", { name: "Remove: Sentinel ask about the vendor." }),
    ).toBeNull();
    await expect(
      canvas.getByRole("button", { name: "Remove: Sentinel ask about the quote." }),
    ).toBeVisible();
    await returnIt({ canvas, userEvent });
    await waitFor(() => expect(decided).toHaveLength(1));
    await expect(decided[0]?.asks).toEqual([
      { about: { check: "vendor-on-quote" }, origin: "named" },
      {
        about: { document: "quote" },
        origin: "suggested",
        check_run_id: suggestAnswer().candidates[1]?.check_run_id,
      },
    ]);
  },
};

/** An ask in the reviewer's own words joins the list and travels as their words. */
export const OwnWords: Story = {
  name: "Own words",
  beforeEach: answering(() => json(200, suggestAnswer([]))),
  play: async ({ canvas, userEvent }) => {
    await open({ canvas, userEvent }, "See the asks.");
    await canvas.findByText(LINE);
    const words = canvas.getByRole("textbox", { name: "In your own words" });
    await expect(words).toHaveAttribute("maxlength", "300");
    await expect(canvas.getByRole("button", { name: "Add your own ask" })).toBeDisabled();
    await userEvent.type(words, "Sign the second page.{Enter}");
    await expect(within(asks(canvas)).getByText("Sign the second page.")).toBeVisible();
    await expect(words).toHaveValue("");
    await returnIt({ canvas, userEvent });
    await waitFor(() => expect(decided).toHaveLength(1));
    await expect(decided[0]?.asks).toEqual([
      { about: { other: true }, origin: "named", text: "Sign the second page." },
    ]);
  },
};

/** Offline nothing is suggested, and no request goes. */
export const Offline: Story = {
  beforeEach: () => {
    answering(() => json(200, suggestAnswer()))();
    return offline();
  },
  play: async ({ canvas, userEvent }) => {
    await open({ canvas, userEvent }, "Unsigned.");
    await new Promise((resolve) => setTimeout(resolve, 600));
    await expect(suggested).toEqual([]);
    await expect(canvas.queryByText(LINE)).toBeNull();
  },
};

/** Suggesting too often keeps the asks shown and says why beside them. */
export const Limited: Story = {
  beforeEach: () => {
    let calls = 0;
    answering(() =>
      calls++ === 0
        ? json(200, suggestAnswer())
        : json(
            422,
            failure("refused", "Sentinel checks ran too often.", {
              refusal: { code: "checks-limited", message: "Sentinel checks ran too often." },
            }),
          ),
    )();
  },
  play: async ({ canvas, userEvent }) => {
    await open({ canvas, userEvent }, "Unsigned.");
    await canvas.findByText(LINE);
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), " Again.");
    await expect(
      await within(asks(canvas)).findByText("Sentinel checks ran too often."),
    ).toBeVisible();
    await expect(canvas.getByText("Sentinel ask about the quote.")).toBeVisible();
  },
};

/** Asks the server refuses at their fields: the decision's problem, and each at the ask it is about. */
export const RefusedAtField: Story = {
  name: "Refused at the field",
  beforeEach: answering(
    () => json(200, suggestAnswer(["quote", "vendor"])),
    () =>
      json(
        400,
        failure("invalid", "Sentinel 2 fields need changes.", {
          issues: [
            { path: ["asks", 0, "about"], message: "Sentinel the quote is not asked for." },
            { path: ["asks", 1, "about"], message: "Sentinel the vendor is not asked for." },
          ],
        }),
      ),
  ),
  play: async ({ canvas, userEvent }) => {
    await open({ canvas, userEvent }, "Unsigned.");
    await canvas.findByText(LINE);
    await returnIt({ canvas, userEvent });
    await canvas.findByRole("alert");
    const [quote, vendor] = within(asks(canvas)).getAllByRole("listitem");
    await expect(quote).toHaveTextContent("Sentinel the quote is not asked for.");
    await expect(vendor).toHaveTextContent("Sentinel the vendor is not asked for.");
  },
};

/** A decision that returns nothing, or a process without asks, shows none and asks nothing. */
export const NoAsks: Story = {
  name: "No asks",
  args: { detail: storyCase(), requirement: requirementOf(storyCase(), "budget") },
  beforeEach: answering(() => json(200, suggestAnswer())),
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("region", { name: "Asks" })).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect(suggested).toEqual([]);
  },
};

/** A Return with asks answers the case like any decision. */
export const Returned: Story = {
  beforeEach: answering(
    () => json(200, suggestAnswer()),
    () => json(200, commandResult(detail)),
  ),
  play: async ({ canvas, userEvent, args }) => {
    await open({ canvas, userEvent }, "Unsigned.");
    await canvas.findByText(LINE);
    await returnIt({ canvas, userEvent });
    await waitFor(() => expect(args.onDecided).toHaveBeenCalled());
  },
};
