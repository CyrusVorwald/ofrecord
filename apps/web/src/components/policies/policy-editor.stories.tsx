import { SidebarProvider } from "@ofrecord/ui/components/sidebar";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, userEvent, waitFor, type within } from "storybook/test";
import { formatDate, utcDay } from "@/lib/format";
import { failure, json } from "@/testing/fixtures";
import {
  mockApi,
  never,
  offline,
  POLICY_ID,
  policyQueries,
  policyVersion,
  purchasing,
} from "@/testing/stories";
import { EditPolicy } from "./policy-editor";

const saving = new RegExp(`POST /api/v1/policies/${POLICY_ID}/versions$`);
let sent: Record<string, unknown> | undefined;
type Handler = Parameters<typeof mockApi>[0][number];
/** Answers the editor's save for one story with `answer`, keeping what it sent. */
const api = (answer: Handler[1]) => () => {
  sent = undefined;
  return mockApi([
    [
      saving,
      (request, body) => {
        sent = body;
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
  decorators: [
    (Story) => (
      <SidebarProvider>
        <div className="flex w-full flex-col">
          <Story />
        </div>
      </SidebarProvider>
    ),
  ],
} satisfies Meta<typeof EditPolicy>;
export default meta;
type Story = StoryObj<typeof meta>;

const save = (canvas: ReturnType<typeof within>) =>
  canvas.getByRole("button", { name: "Save as version 3" });
const confirmation = `Save a new version of the policy, in force from ${formatDate(utcDay())}.`;

/**
 * The next version, prefilled with the one in force: its text and its source, in force from today,
 * which the registry's confirmation names; until is left empty, and an empty one is not sent.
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
    await expect(save(canvas)).toHaveAccessibleDescription(confirmation);
    fireEvent.change(canvas.getByLabelText("In force from"), { target: { value: "2099-01-01" } });
    await expect(
      canvas.getByText("Save a new version of the policy, in force from 1 January 2099."),
    ).toBeVisible();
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
    await waitFor(() =>
      expect(until).toHaveAccessibleDescription(
        "Optional. The first day it is no longer in force. Sentinel the version must end later.",
      ),
    );
    await expect(until).toHaveFocus();
    await expect(sent).toMatchObject({
      text: "Sentinel text of version 2.\nIts second line.",
      effective_from: utcDay(),
      effective_until: "2020-01-01",
      source_url: "https://example.gov/p",
    });
    await expect(canvas.queryByRole("alert")).toBeNull();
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
    await userEvent.click(save(canvas));
    const text = canvas.getByRole("textbox", { name: "Text" });
    await waitFor(() => expect(text).toHaveAccessibleDescription("Sentinel enter the text."));
    await expect(text).toHaveFocus();
    await expect(canvas.getByRole("textbox", { name: "Source" })).toHaveAccessibleDescription(
      "Optional. Where the text is published. Sentinel enter a web address.",
    );
  },
};

/** The save on its way: the button says so and cannot be pressed again. */
export const Pending: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(save(canvas));
    await expect(canvas.getByRole("button", { name: "Sending" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
  },
};

/** Offline, Save is disabled and says why. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas }) => {
    await expect(save(canvas)).toHaveAccessibleDescription(
      `${confirmation} You are offline. Saving needs a connection.`,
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
      canvas.getByRole("heading", { name: "You cannot save a version of this policy", level: 1 }),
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
