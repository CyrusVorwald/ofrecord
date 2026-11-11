import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import { formatDate, utcDay } from "@/lib/format";
import { failure, json } from "@/testing/fixtures";
import {
  keepDraft,
  mockApi,
  never,
  offline,
  POLICY_ID,
  policyQueries,
  policyVersion,
  purchasing,
  type Route,
  settled,
  withShell,
} from "@/testing/stories";
import { EditPolicy } from "./policy-editor";

const saving = new RegExp(`POST /api/v1/policies/${POLICY_ID}/versions$`);
let sent: Record<string, unknown> | undefined;
/** Answers the editor's save for one story with `answer`, keeping what it sent. */
/** How many saves a story sent. */
let saves = 0;
const api = (answer: Route[1]) => () => {
  sent = undefined;
  saves = 0;
  return mockApi([
    [
      saving,
      (request, body) => {
        sent = body;
        saves++;
        return answer(request, body);
      },
    ],
  ]);
};

const meta = {
  title: "Policies/Policy editor",
  component: EditPolicy,
  args: { project: purchasing(), slug: "procurement-policy" },
  parameters: {
    layout: "fullscreen",
    queries: policyQueries({
      versions: [policyVersion(1), policyVersion(2, { source_url: "https://example.gov/p" })],
    }),
  },
  beforeEach: api(never),
  decorators: [withShell],
} satisfies Meta<typeof EditPolicy>;
export default meta;
type Story = StoryObj<typeof meta>;

const save = (canvas: ReturnType<typeof within>) =>
  canvas.getByRole("button", { name: "Publish version 3" });
const confirmation = `Publish a new version of the policy, in force from ${formatDate(utcDay())}.`;

/** Changes the text, so there is something to save. */
const edit = async (canvas: ReturnType<typeof within>, text = "Sentinel a new line.") => {
  const field = canvas.getByRole("textbox", { name: "Text" });
  await userEvent.click(field);
  await userEvent.keyboard(`{Control>}{End}{/Control}\n${text}`);
};

/**
 * The next version, prefilled with the one in force: its text and its source, in force from today,
 * which the registry's confirmation names; until is left empty, and an empty one is not sent.
 * With nothing changed, Save says so (AUT-X3).
 */
export const Prefilled: Story = {
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { name: "Sentinel procurement policy" }),
    ).toBeVisible();
    await expect(canvas.getByRole("textbox", { name: "Text" })).toHaveValue(
      "Sentinel text of version 2.\nIts second line.",
    );
    await expect(canvas.getByLabelText("In force from")).toHaveValue(utcDay());
    await expect(canvas.getByLabelText("In force until")).toHaveValue("");
    await expect(canvas.getByRole("textbox", { name: "Source" })).toHaveValue(
      "https://example.gov/p",
    );
    // Said once under the heading; Publish is described by why it waits alone.
    await expect(canvas.getByText(confirmation)).toBeVisible();
    await expect(save(canvas)).toHaveAccessibleDescription("No changes to publish.");
    await expect(save(canvas)).toHaveAttribute("aria-disabled", "true");
    fireEvent.change(canvas.getByLabelText("In force from"), { target: { value: "2099-01-01" } });
    await expect(
      canvas.getByText("Publish a new version of the policy, in force from 1 January 2099."),
    ).toBeVisible();
    await expect(save(canvas)).not.toHaveAttribute("aria-describedby");
  },
};

/**
 * Once the text changes, "What changes" shows its lines against the version it started from and
 * the requirements whose decisions it will apply to; Discard changes offers the way back.
 */
export const WhatChanges: Story = {
  play: async ({ canvas }) => {
    await edit(canvas);
    const changes = within(await canvas.findByRole("region", { name: "What changes" }));
    await expect(changes.getByText("1 line added.")).toBeVisible();
    await expect(changes.getByText(/Sentinel a new line\./)).toBeVisible();
    await expect(changes.getByText(/^Applies to decisions from .+ on .+\.$/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Discard changes" })).toBeVisible();
  },
};

/** A draft kept on the server for the reader opens as they left it (AU-11). */
export const KeptDraft: Story = {
  beforeEach: () => {
    api(never)();
    keepDraft(
      { policy_id: POLICY_ID },
      {
        text: "Sentinel kept text.",
        effective_from: "2099-01-01",
        effective_until: "",
        source_url: "",
      },
      policyVersion(2).id,
    );
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("textbox", { name: "Text" })).toHaveValue("Sentinel kept text.");
    await expect(canvas.getByLabelText("In force from")).toHaveValue("2099-01-01");
  },
};

/**
 * A draft kept from an earlier day whose In force from is still the day it was last changed moves
 * to today, so it never backs a version onto days already decided (S2).
 */
export const KeptFromAnEarlierDay: Story = {
  beforeEach: () => {
    api(never)();
    keepDraft(
      { policy_id: POLICY_ID },
      {
        text: "Sentinel kept text.",
        effective_from: "2026-10-11",
        effective_until: "",
        source_url: "",
      },
      policyVersion(2).id,
    );
  },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByLabelText("In force from")).toHaveValue(utcDay()));
    await expect(canvas.getByRole("textbox", { name: "Text" })).toHaveValue("Sentinel kept text.");
  },
};

/** A draft based on version 1 while version 2 is current says so, with Keep my changes. */
export const NewerVersion: Story = {
  beforeEach: () => {
    api(never)();
    keepDraft(
      { policy_id: POLICY_ID },
      {
        text: "Sentinel kept text.",
        effective_from: utcDay(),
        effective_until: "",
        source_url: "",
      },
      policyVersion(1).id,
    );
  },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Your changes are based on version 1; version 2 is now current."),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Keep my changes" }));
    await expect(save(canvas)).not.toHaveAttribute("aria-describedby");
  },
};

/** A 400 at the dates: the server's sentence at In force until, which takes focus. */
export const DateProblem: Story = {
  beforeEach: api(() =>
    json(
      400,
      failure("invalid", "1 field needs a change.", {
        issues: [{ path: ["effective_until"], message: "Sentinel the version must end later." }],
      }),
    ),
  ),
  play: async ({ canvas }) => {
    fireEvent.change(canvas.getByLabelText("In force until"), { target: { value: "2020-01-01" } });
    await userEvent.click(save(canvas));
    const until = canvas.getByLabelText("In force until");
    // Found in the browser by the contract, in its words; nothing is saved (owner, 24 October).
    await waitFor(() =>
      expect(until).toHaveAccessibleDescription(
        "Optional. The first day it is no longer in force. The version must end after it starts.",
      ),
    );
    await expect(until).toHaveFocus();
    await expect(sent).toBeUndefined();
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/**
 * The browser refuses the dates at once; the server's dry run of the same save finds the source
 * too, and its problem joins at that field (owner, 24 October). Nothing is saved.
 */
export const TheDryRunsProblemJoins: Story = {
  beforeEach: () => {
    sent = undefined;
    return mockApi([
      [
        new RegExp(`POST /api/v1/policies/${POLICY_ID}/versions\\?dry_run=true$`),
        () =>
          json(
            400,
            failure("invalid", "2 fields need changes.", {
              issues: [
                { path: ["effective_until"], message: "Sentinel the version must end later." },
                { path: ["source_url"], message: "Sentinel the source cannot be reached." },
              ],
            }),
          ),
      ],
      [
        saving,
        (_request, body) => {
          sent = body;
          return never();
        },
      ],
    ]);
  },
  play: async ({ canvas }) => {
    fireEvent.change(canvas.getByLabelText("In force until"), { target: { value: "2020-01-01" } });
    await userEvent.click(save(canvas));
    await waitFor(() =>
      expect(canvas.getByRole("textbox", { name: "Source" })).toHaveAccessibleDescription(
        "Optional. Where the text is published. Sentinel the source cannot be reached.",
      ),
    );
    await expect(canvas.getByLabelText("In force until")).toHaveFocus();
    await expect(sent).toBeUndefined();
  },
};

/** A 400 at the text and the source: each problem at its field, and focus on the text. */
export const FieldProblems: Story = {
  beforeEach: api(() =>
    json(
      400,
      failure("invalid", "2 fields need a change.", {
        issues: [
          { path: ["text"], message: "Sentinel enter the text." },
          { path: ["source_url"], message: "Sentinel enter a web address." },
        ],
      }),
    ),
  ),
  play: async ({ canvas }) => {
    await edit(canvas);
    await userEvent.click(save(canvas));
    const text = canvas.getByRole("textbox", { name: "Text" });
    await waitFor(() => expect(text).toHaveAccessibleDescription("Sentinel enter the text."));
    await expect(text).toHaveFocus();
    await expect(canvas.getByRole("textbox", { name: "Source" })).toHaveAccessibleDescription(
      "Optional. Where the text is published. Sentinel enter a web address.",
    );
  },
};

/** The save on its way: the button says so, and pressing it again sends nothing more (D-22). */
export const Pending: Story = {
  play: async ({ canvas }) => {
    await edit(canvas);
    await userEvent.click(save(canvas));
    const sending = canvas.getByRole("button", { name: "Sending" });
    await expect(sending).toHaveAttribute("aria-busy", "true");
    await userEvent.click(sending);
    await settled();
    await expect(saves).toBe(1);
  },
};

/** Offline, Save is disabled and says why. */
export const Offline: Story = {
  beforeEach: () => {
    api(never)();
    return offline();
  },
  play: async ({ canvas }) => {
    await edit(canvas);
    await expect(save(canvas)).toHaveAccessibleDescription(
      "You are offline. Publishing needs a connection.",
    );
  },
};

/**
 * An organization's policy, to one who manages the project's definitions but not the
 * organization's: told so, with the way back.
 */
export const Refused: Story = {
  parameters: { queries: policyQueries({ policy: { project_id: null } }) },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", {
        name: "You cannot publish a version of this policy",
        level: 1,
      }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("link", { name: "Back to Sentinel procurement policy" }),
    ).toHaveAttribute("href", "/projects/purchasing/policies/procurement-policy");
  },
};

/** The project's policy in an archived project: told so. */
export const Archived: Story = {
  args: { project: purchasing(true) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "This project is archived" })).toBeVisible();
  },
};
