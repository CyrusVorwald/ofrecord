import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { failure, json } from "@/testing/fixtures";
import {
  caseQueries,
  definitionQueries,
  mockApi,
  never,
  preview,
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
const newOnly = storyCase({ evaluation: { actions: [{ command: "add-requirement" }] } });

/** Every body sent, a dry run's confirming it in a sentinel. */
const sent: Record<string, unknown>[] = [];
const api =
  (answer: () => Response | Promise<Response> = never) =>
  () => {
    sent.length = 0;
    return mockApi([
      [
        /\?dry_run=true$/,
        (_request, body) => {
          sent.push(body);
          const named = body.requirement as { name: string } | undefined;
          return json(
            200,
            preview(`Sentinel adding ${named?.name ?? String(body.requirement_id)}.`),
          );
        },
      ],
      [
        /POST .*\/add-requirement$/,
        (_request, body) => {
          sent.push(body);
          return answer();
        },
      ],
    ]);
  };

const meta = {
  title: "Case/Add requirement",
  component: AddRequirement,
  parameters: { queries: [...caseQueries(), definitionQueries[0]] },
  args: { detail: withDiscretionary },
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
    // The case already has a milestone with the id reviewed, so the new one is numbered.
    await expect(sent.at(-1)).toMatchObject({
      requirement: {
        id: "reviewed-2",
        name: "Reviewed",
        kind: "acknowledgement",
        satisfiedBy: { any: true },
        assignment: { role: "Legal" },
      },
      reason: "Insurer asks.",
    });
  },
};

/** A problem the server finds with a field shows at that field, and only there. */
export const NameProblem: Story = {
  name: "Name problem",
  args: { detail: newOnly },
  beforeEach: api(() =>
    json(
      400,
      failure("invalid", "Sentinel the request is not valid.", {
        issues: [{ path: ["requirement", "name"], message: "Enter a name." }],
      }),
    ),
  ),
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
  beforeEach: api(() =>
    json(
      422,
      failure("refused", "Sentinel Insurance check refers to Nobody, which does not exist.", {
        refusal: {
          code: "invalid-requirement",
          message: "Sentinel Insurance check refers to Nobody, which does not exist.",
        },
      }),
    ),
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole("textbox", { name: "Name" }), "Insurance check");
    await userEvent.type(canvas.getByRole("textbox", { name: "Reason" }), "Insurer asks.");
    await userEvent.click(canvas.getByRole("button", { name: "Add requirement" }));
    const alert = await canvas.findByRole("alert");
    await expect(alert).toHaveTextContent(
      "Sentinel Insurance check refers to Nobody, which does not exist.",
    );
    await expect(alert).not.toHaveTextContent("Reference");
  },
};
