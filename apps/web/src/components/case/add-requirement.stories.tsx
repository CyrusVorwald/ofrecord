import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { expect, fn, waitFor } from "storybook/test";
import { commandResult, failure, json } from "@/testing/fixtures";
import {
  caseQueries,
  commandApi,
  definitionQueries,
  preview,
  requirement,
  sent,
  storyCase,
} from "@/testing/stories";
import { AddRequirement } from "./add-requirement";

/** The story case where the reader may add the security review the process keeps, or a new one. */
const withDiscretionary = storyCase({
  evaluation: {
    actions: [
      { command: "add-requirement", requirementId: "security", name: "Security review" },
      { command: "add-requirement" },
    ],
  },
});
const { evaluation } = storyCase();
/** Only a new requirement, on a case already holding the ids reviewed to reviewed-3. */
const newOnly = storyCase({
  evaluation: {
    actions: [{ command: "add-requirement" }],
    requirements: [...evaluation.requirements, requirement({ id: "reviewed-2", name: "Reviewed" })],
    stages: [
      ...evaluation.stages,
      { ...(evaluation.stages[0] as (typeof evaluation.stages)[number]), id: "reviewed-3" },
    ],
  },
});

/** Each dry run confirms the requirement it adds in a sentinel. */
const api = (answer?: () => Response | Promise<Response>) =>
  commandApi((_request, body) => {
    const named = body.requirement as { name: string } | undefined;
    return json(200, preview(`Sentinel adding ${named?.name ?? String(body.requirement_id)}.`));
  }, answer);

const meta = {
  title: "Case/Add requirement",
  component: AddRequirement,
  parameters: { queries: [...caseQueries(), definitionQueries[0]] },
  args: { detail: withDiscretionary, onDone: fn() },
  beforeEach: api(),
  decorators: [
    (Story) => (
      <div className="max-w-md p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AddRequirement>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The process's own first, by name; a new one asks for its name, kind, and who is asked, from the
 * roles that may complete an assignment.
 */
export const DiscretionaryAndNew: Story = {
  name: "Discretionary and new",
  play: async ({ canvas, userEvent }) => {
    const which = canvas.getByRole("combobox", { name: "Requirement" });
    await expect([...(which as HTMLSelectElement).options].map((o) => o.text)).toEqual([
      "Security review",
      "A new requirement",
    ]);
    await expect(canvas.queryByRole("textbox", { name: "Name" })).toBeNull();
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), "Vendor handles data.");
    await userEvent.hover(canvas.getByRole("button", { name: "Add requirement" }));
    await expect(await canvas.findByText("Sentinel adding security.")).toBeVisible();
    await expect(sent.at(-1)).toMatchObject({ requirement_id: "security" });

    await userEvent.selectOptions(which, "A new requirement");
    await expect(canvas.getByRole("textbox", { name: "Name" })).toBeVisible();
    await expect(canvas.getByRole("combobox", { name: "Kind" })).toHaveValue("review");
    await expect(
      [
        ...(canvas.getByRole("combobox", { name: "Who is asked" }) as HTMLSelectElement).options,
      ].map((o) => o.text),
    ).toEqual(["Choose a role", "Requester", "Finance", "Legal"]);
  },
};

/**
 * With nothing discretionary, the new requirement's fields show at once, its name trimmed and its
 * id from its name, unique among the case's requirements, stages, and milestones.
 */
export const NewOnly: Story = {
  name: "New only",
  args: { detail: newOnly },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByRole("combobox", { name: "Requirement" })).toBeNull();
    await userEvent.type(canvas.getByRole("textbox", { name: "Name" }), " Reviewed ");
    await userEvent.selectOptions(
      canvas.getByRole("combobox", { name: "Kind" }),
      "Acknowledgement",
    );
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Who is asked" }), "Legal");
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), "Insurer asks.");
    await userEvent.hover(canvas.getByRole("button", { name: "Add requirement" }));
    await expect(await canvas.findByText("Sentinel adding Reviewed.")).toBeVisible();
    // A milestone, a requirement, and a stage already hold reviewed to reviewed-3.
    await expect(sent.at(-1)).toMatchObject({
      requirement: {
        id: "reviewed-4",
        name: "Reviewed",
        kind: "acknowledgement",
        satisfiedBy: { any: true },
        assignment: { role: "Legal" },
      },
      reason: "Insurer asks.",
    });
  },
};

/** Added, the form gives way to the requirement chosen, in place of the form in the history. */
export const Added: Story = {
  parameters: { url: "/?act=add" },
  beforeEach: api(() => json(200, commandResult(withDiscretionary))),
  decorators: [
    (Story) => {
      const router = useRouter();
      const location = useRouterState({ select: (state) => state.location });
      return (
        <>
          <Story />
          <output aria-label="Address">{location.searchStr}</output>
          <output aria-label="Entries">{router.history.length}</output>
        </>
      );
    },
  ],
  play: async ({ canvas, userEvent }) => {
    const entries = canvas.getByRole("status", { name: "Entries" }).textContent;
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), "Vendor handles data.");
    await userEvent.click(canvas.getByRole("button", { name: "Add requirement" }));
    const address = canvas.getByRole("status", { name: "Address" });
    await waitFor(() => expect(address).toHaveTextContent("?requirement=security"));
    await expect(canvas.getByRole("status", { name: "Entries" })).toHaveTextContent(
      entries as string,
    );
  },
};

/** A problem the server finds with a field shows at that field, and only there. */
export const NameProblem: Story = {
  name: "Name problem",
  args: { detail: newOnly },
  // The browser finds it at once; the dry run beside it, as the server would, refuses it too.
  beforeEach: () => {
    const refused = () =>
      json(
        400,
        failure("invalid", "Sentinel the request is not valid.", {
          issues: [{ path: ["requirement", "name"], message: "Enter a name." }],
        }),
      );
    commandApi(refused, refused)();
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), "Insurer asks.");
    await userEvent.click(canvas.getByRole("button", { name: "Add requirement" }));
    const name = canvas.getByRole("textbox", { name: "Name" });
    await waitFor(() => expect(name).toHaveAttribute("aria-invalid", "true"));
    await expect(name).toHaveAccessibleDescription("Enter a name.");
    await expect(canvas.queryByText("Sentinel the request is not valid.")).toBeNull();
  },
};

/** A new requirement the engine finds faulty: its message, as written. */
export const InvalidRequirement: Story = {
  name: "Invalid requirement",
  args: { detail: newOnly },
  // What only the server finds, which its dry run says beside the browser's own problems.
  beforeEach: () => {
    const refusal = () =>
      json(
        422,
        failure("refused", "Sentinel Insurance check refers to Nobody, which does not exist.", {
          refusal: {
            code: "invalid-requirement",
            message: "Sentinel Insurance check refers to Nobody, which does not exist.",
          },
        }),
      );
    commandApi(refusal, refusal)();
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole("textbox", { name: "Name" }), "Insurance check");
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), "Insurer asks.");
    await userEvent.click(canvas.getByRole("button", { name: "Add requirement" }));
    // Said once, where the dry run's answer shows, beside the role the browser found missing.
    await expect(
      await canvas.findByText("Sentinel Insurance check refers to Nobody, which does not exist."),
    ).toBeVisible();
    await expect(canvas.queryByText(/Reference/)).toBeNull();
  },
};
