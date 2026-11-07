import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";
import { forgetTickedAsks } from "@/lib/return-asks";
import { commandResult, failure, json } from "@/testing/fixtures";
import {
  caseQueries,
  mockApi,
  narrowDecision,
  never,
  offline,
  preview,
  requirementOf,
  settled,
  storyCase,
  suggestAnswer,
  untilAnswered,
} from "@/testing/stories";
import { DecisionPanel } from "./decision-panel";

const detail = storyCase({ return_asks_setting: "advise" });

const meta = {
  title: "Case/Return asks",
  component: DecisionPanel,
  parameters: { queries: caseQueries() },
  args: { detail, requirement: requirementOf(detail, "budget"), onDecided: fn() },
  decorators: [narrowDecision],
} satisfies Meta<typeof DecisionPanel>;
export default meta;
type Story = StoryObj<typeof meta>;
type Context = Parameters<NonNullable<Story["play"]>>[0];

/** The suggestion bodies a story sent, and the decisions it posted. */
const suggested: Record<string, unknown>[] = [];
/** The dry runs a story asked for. */
const dryRuns: Record<string, unknown>[] = [];
const decided: Record<string, unknown>[] = [];
const answering =
  (suggest: () => Response | Promise<Response>, decide: () => Response = () => json(200, {})) =>
  () => {
    for (const list of [suggested, decided, dryRuns]) list.length = 0;
    forgetTickedAsks();
    mockApi([
      [
        /\?dry_run=true$/,
        (_r, body) => {
          dryRuns.push(body);
          return json(200, preview(`Sentinel confirm ${body.outcome}.`));
        },
      ],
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
/** The open Return's layer, and its asks. */
const box = async () => {
  const layer = await screen.findByRole("dialog", { name: "Return" });
  // Settled past its opening fade, which reads as not visible.
  await waitFor(() => expect(layer).toBeVisible());
  return layer;
};
const asks = async () => within(await box()).getByRole("region", { name: "Asks" });
/** Opens Return's layer, then writes `reason` in it. */
const open = async ({ canvas, userEvent }: Pick<Context, "canvas" | "userEvent">, reason = "") => {
  await userEvent.click(canvas.getByRole("button", { name: /^Return/ }));
  const layer = await box();
  if (reason) await userEvent.type(within(layer).getByRole("textbox", { name: "Reason" }), reason);
  return layer;
};
/** Sends the Return from its layer once its confirmation, for what it sends, shows. */
const returnIt = async ({ userEvent }: Pick<Context, "userEvent">) => {
  const layer = await box();
  const send = within(layer).getByRole("button", { name: /^(Return|Checking…)$/ });
  await waitFor(() => expect(send).not.toHaveAttribute("aria-disabled", "true"));
  await within(layer).findByText("Sentinel confirm Return.");
  await userEvent.click(send);
};
/** Sends the Return and expects it to carry `asks`. */
const returnedWith = async (context: Pick<Context, "userEvent">, asks: unknown[]) => {
  await returnIt(context);
  await waitFor(() => expect(decided).toHaveLength(1));
  await expect(decided[0]?.asks).toEqual(asks);
};
/** Waits for the layer to close, as a Return sent or Escape closes it. */
const closed = () =>
  waitFor(() =>
    expect(document.body.querySelector("[data-base-ui-focus-guard], [role=dialog]")).toBeNull(),
  );
const LINE = "Sentinel the requester will be asked for these.";
/** Opens "More asks" in the layer, where the rows no Check flagged and none ticked are folded. */
const openMore = async (layer: HTMLElement) => {
  const more = await within(layer).findByRole("button", { name: /^More asks/ });
  if (more.getAttribute("aria-expanded") === "false") await userEvent.click(more);
  await waitFor(() => expect(more).toHaveAttribute("aria-expanded", "true"));
};
/** A candidate's row, opening "More asks" first when it is folded there. */
const row = async (layer: HTMLElement, key: string) => {
  const name = new RegExp(`Sentinel ask about the ${key}\\.`);
  const shown = within(layer).queryByRole("checkbox", { name });
  if (shown) return shown;
  await openMore(layer);
  return within(layer).findByRole("checkbox", { name });
};

/**
 * The candidates are read once, with no reason, before the layer opens, so it opens with every row
 * in place; while that read is out the heading shows a spinner and nothing is listed.
 */
export const Loading: Story = {
  beforeEach: answering(never),
  play: async (context) => {
    await waitFor(() => expect(suggested).toHaveLength(1));
    await expect(suggested[0]).toEqual({ requirement_id: "budget", outcome: "Return" });
    await open(context);
    const region = await asks();
    await waitFor(() => expect(region.querySelector('[data-slot="spinner"]')).not.toBeNull());
    await expect(within(region).queryByRole("checkbox")).toBeNull();
    await context.userEvent.keyboard("{Escape}");
    await closed();
  },
};

/** Over a blank reason no line shows; every candidate is a row, none ticked. */
export const BlankReason: Story = {
  name: "Blank reason",
  beforeEach: answering(() => json(200, suggestAnswer([]))),
  play: async (context) => {
    const layer = await open(context);
    await openMore(layer);
    await expect(within(layer).queryByText(LINE)).toBeNull();
    for (const key of ["check", "quote", "vendor"])
      await expect(await row(layer, key)).not.toBeChecked();
    await context.userEvent.keyboard("{Escape}");
    await closed();
  },
};

/**
 * A suggestion is never ticked for the reviewer: once a reason asks for suggestions, the server's
 * line shows and a suggested row is marked "Suggested", in the list's order, left for them to tick.
 */
export const Suggested: Story = {
  beforeEach: answering(() => json(200, suggestAnswer())),
  play: async (context) => {
    const layer = await open(context, "Unsigned.");
    await expect(await within(layer).findByText(LINE)).toBeVisible();
    // A suggestion for a folded row changes only the fold's label, so no row moves (review S4).
    await expect(
      await within(layer).findByRole("button", { name: /^More asks \(\d+, 1 suggested\)$/ }),
    ).toBeVisible();
    await waitFor(async () =>
      expect(await row(layer, "quote")).toHaveAccessibleDescription("Suggested"),
    );
    for (const key of ["check", "quote", "vendor"])
      await expect(await row(layer, key)).not.toBeChecked();
    await expect(await row(layer, "vendor")).not.toHaveAccessibleDescription("Suggested");
    await expect(
      within(layer)
        .getAllByRole("checkbox")
        .map((c) => c.closest("li")?.textContent?.replace("Suggested", "")),
    ).toEqual([
      "Sentinel ask about the check.",
      "Sentinel ask about the quote.",
      "Sentinel ask about the vendor.",
    ]);
    await expect(context.canvas.getByRole("button", { name: "Return" })).toBeVisible();
    await context.userEvent.keyboard("{Escape}");
    await closed();
  },
};

/** No model: the server says so, nothing is suggested, and every candidate is there to tick. */
export const Unavailable: Story = {
  beforeEach: answering(() => json(200, suggestAnswer([], "Sentinel suggestions are away."))),
  play: async (context) => {
    const layer = await open(context, "Unsigned.");
    await expect(await within(layer).findByText("Sentinel suggestions are away.")).toBeVisible();
    await openMore(layer);
    await expect(within(layer).getAllByRole("checkbox")).toHaveLength(3);
    await context.userEvent.keyboard("{Escape}");
    await closed();
  },
};

/**
 * The rows the reviewer ticks, a suggested one naming the run that suggested it, travel with the
 * Return; the button says how many asks wait ("Return · 2 asks"); each tick asks for the dry run
 * again, since asks change what the Return does.
 */
export const Ticked: Story = {
  beforeEach: answering(() => json(200, suggestAnswer())),
  play: async (context) => {
    const { userEvent, canvas } = context;
    const layer = await open(context, "Unsigned.");
    await waitFor(async () =>
      expect(await row(layer, "quote")).toHaveAccessibleDescription("Suggested"),
    );
    const reject = canvas.getByRole("button", { name: "Reject" });
    const before = reject.getBoundingClientRect().left;
    await userEvent.click(await row(layer, "quote"));
    await userEvent.click(await row(layer, "check"));
    await expect(canvas.getByRole("button", { name: "Return · 2 asks" })).toBeVisible();
    // Return keeps its widest label's width, so Reject beside it stays put (review S5).
    await expect(Math.abs(reject.getBoundingClientRect().left - before)).toBeLessThanOrEqual(0.5);
    await returnedWith(context, [
      { about: { check: "vendor-on-quote" }, origin: "named" },
      {
        about: { document: "quote" },
        origin: "suggested",
        check_run_id: suggestAnswer().candidates[1]?.check_run_id,
      },
    ]);
  },
};

/** Each line of "Anything else to fix" is an ask in the reviewer's own words. */
export const OwnWords: Story = {
  name: "Own words",
  beforeEach: answering(() => json(200, suggestAnswer([]))),
  play: async (context) => {
    const { userEvent, canvas } = context;
    const layer = await open(context, "See the asks.");
    const words = within(layer).getByRole("textbox", { name: "Anything else to fix" });
    const before = dryRuns.length;
    await userEvent.type(words, "Sign");
    // A new ask is asked about once the words rest.
    await waitFor(() => expect(dryRuns.length).toBeGreaterThan(before));
    await untilAnswered(/\?dry_run=true$/);
    // The words of an ask change nothing the confirmation says, so typing them asks again for
    // nothing (review S10); a new line is a new ask, which does.
    const asked = dryRuns.length;
    await userEvent.type(words, " the second page.");
    await settled();
    await expect(dryRuns).toHaveLength(asked);
    await userEvent.type(words, "{Enter}Date it.");
    await expect(canvas.getByRole("button", { name: "Return · 2 asks" })).toBeVisible();
    await returnedWith(context, [
      { about: { other: true }, origin: "named", text: "Sign the second page." },
      { about: { other: true }, origin: "named", text: "Date it." },
    ]);
  },
};

/**
 * With many candidates the layer still fits its screen: its middle scrolls, and the reason and the
 * send stay in view (review S3).
 */
export const ManyCandidates: Story = {
  name: "Many candidates fit the screen",
  beforeEach: answering(() => {
    const answer = suggestAnswer([]);
    const many = Array.from({ length: 8 }, (_, n) => ({
      ...answer.candidates[2],
      about: { field: `field-${n}` },
      text: `Sentinel ask about field ${n}.`,
    }));
    return json(200, { ...answer, candidates: many });
  }),
  play: async (context) => {
    const layer = await open(context);
    await openMore(layer);
    const send = within(layer).getByRole("button", { name: /^(Return|Checking…)$/ });
    await waitFor(() => {
      const box = layer.getBoundingClientRect();
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
      expect(send.getBoundingClientRect().bottom).toBeLessThanOrEqual(box.bottom);
    });
    await waitFor(() =>
      expect(within(layer).getByRole("textbox", { name: "Reason" })).toBeVisible(),
    );
    await context.userEvent.keyboard("{Escape}");
    await closed();
  },
};

/** Offline nothing is read or suggested. */
export const Offline: Story = {
  beforeEach: () => {
    answering(() => json(200, suggestAnswer()))();
    return offline();
  },
  play: async ({ canvas }) => {
    await settled();
    await expect(suggested).toEqual([]);
    await expect(canvas.getByRole("button", { name: "Return" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};

/** Suggesting too often keeps the rows and says why beside them. */
export const Limited: Story = {
  beforeEach: () => {
    let calls = 0;
    answering(() =>
      calls++ < 2
        ? json(200, suggestAnswer())
        : json(
            422,
            failure("refused", "Sentinel checks ran too often.", {
              refusal: { code: "checks-limited", message: "Sentinel checks ran too often." },
            }),
          ),
    )();
  },
  play: async (context) => {
    const layer = await open(context, "Unsigned.");
    await within(layer).findByText(LINE);
    await context.userEvent.type(within(layer).getByRole("textbox", { name: "Reason" }), " Again.");
    await expect(await within(layer).findByText("Sentinel checks ran too often.")).toBeVisible();
    await expect(await row(layer, "quote")).toBeVisible();
    await context.userEvent.keyboard("{Escape}");
    await closed();
  },
};

/** Both asks ticked and returned, under `RefusedAtField`: the dialog, once its alert shows. */
async function bothRefused(context: Pick<Context, "canvas" | "userEvent">) {
  const layer = await open(context, "Unsigned.");
  await context.userEvent.click(await row(layer, "quote"));
  await context.userEvent.click(await row(layer, "vendor"));
  await returnIt(context);
  await within(layer).findByRole("alert");
  return layer;
}

/** Asks the server refuses at their fields: each problem at the row it is about. */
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
  play: async (context) => {
    const layer = await bothRefused(context);
    await expect((await row(layer, "quote")).closest("li")).toHaveTextContent(
      "Sentinel the quote is not asked for.",
    );
    await expect((await row(layer, "vendor")).closest("li")).toHaveTextContent(
      "Sentinel the vendor is not asked for.",
    );
    await context.userEvent.keyboard("{Escape}");
    await closed();
  },
};

/**
 * A problem stays with the ask it was named at: unticking an ask before it never moves the next
 * one's problem onto it, and an unticked ask shows none (D-7).
 */
export const AProblemStaysWithItsAsk: Story = {
  ...RefusedAtField,
  name: "A problem stays with its ask",
  play: async (context) => {
    const layer = await bothRefused(context);
    await context.userEvent.click(await row(layer, "quote"));
    const vendor = (await row(layer, "vendor")).closest("li") as HTMLElement;
    await expect(vendor).toHaveTextContent("Sentinel the vendor is not asked for.");
    await expect(vendor).not.toHaveTextContent("Sentinel the quote is not asked for.");
    await expect((await row(layer, "quote")).closest("li")).not.toHaveTextContent(
      "Sentinel the quote is not asked for.",
    );
  },
};

/** A process without asks reads no candidates, and Return opens its layer for the reason alone. */
export const NoAsks: Story = {
  name: "No asks",
  args: { detail: storyCase(), requirement: requirementOf(storyCase(), "budget") },
  beforeEach: answering(() => json(200, suggestAnswer())),
  play: async (context) => {
    await settled();
    await expect(suggested).toEqual([]);
    const layer = await open(context);
    await expect(within(layer).queryByRole("region", { name: "Asks" })).toBeNull();
    await context.userEvent.keyboard("{Escape}");
    await closed();
  },
};

/** A Return with asks answers the case like any decision, and its layer closes. */
export const Returned: Story = {
  beforeEach: answering(
    () => json(200, suggestAnswer()),
    () => json(200, commandResult(detail)),
  ),
  play: async (context) => {
    const layer = await open(context, "Unsigned.");
    await context.userEvent.click(await row(layer, "quote"));
    await returnIt(context);
    await waitFor(() => expect(context.args.onDecided).toHaveBeenCalled());
    await closed();
  },
};
