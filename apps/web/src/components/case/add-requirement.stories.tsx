import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { expect, fn, screen, waitFor, within } from "storybook/test";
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
  args: {
    detail: withDiscretionary,
    onDone: fn(),
    layer: { open: true, onOpenChange: fn(), onReset: fn(), finalFocus: () => null },
  },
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
  play: async ({ userEvent }) => {
    const which = screen.getByRole("combobox", { name: "Step" });
    await expect([...(which as HTMLSelectElement).options].map((o) => o.text)).toEqual([
      "Security review",
      "A new step",
    ]);
    await expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    await userEvent.type(screen.getByRole("textbox", { name: "Reason" }), "Vendor handles data.");
    await userEvent.hover(screen.getByRole("button", { name: "Add step" }));
    await expect(await screen.findByText("Sentinel adding security.")).toBeVisible();
    await expect(sent.at(-1)).toMatchObject({ requirement_id: "security" });

    await userEvent.selectOptions(which, "A new step");
    await expect(screen.getByRole("textbox", { name: "Name" })).toBeVisible();
    await expect(screen.getByRole("radio", { name: "Review" })).toBeChecked();
    await expect(
      [
        ...(screen.getByRole("combobox", { name: "Who is asked" }) as HTMLSelectElement).options,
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
  play: async ({ userEvent }) => {
    await expect(screen.queryByRole("combobox", { name: "Step" })).toBeNull();
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), " Reviewed ");
    await userEvent.click(screen.getByRole("radio", { name: "Acknowledgement" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Who is asked" }), "Legal");
    await userEvent.type(screen.getByRole("textbox", { name: "Reason" }), "Insurer asks.");
    await userEvent.hover(screen.getByRole("button", { name: "Add step" }));
    await expect(await screen.findByText("Sentinel adding Reviewed.")).toBeVisible();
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
  play: async ({ userEvent }) => {
    const entries = screen.getByRole("status", { name: "Entries", hidden: true }).textContent;
    await userEvent.type(screen.getByRole("textbox", { name: "Reason" }), "Vendor handles data.");
    await userEvent.click(screen.getByRole("button", { name: "Add step" }));
    const address = screen.getByRole("status", { name: "Address", hidden: true });
    await waitFor(() => expect(address).toHaveTextContent("?requirement=security"));
    await expect(screen.getByRole("status", { name: "Entries", hidden: true })).toHaveTextContent(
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
  play: async ({ userEvent }) => {
    await userEvent.type(screen.getByRole("textbox", { name: "Reason" }), "Insurer asks.");
    await userEvent.click(screen.getByRole("button", { name: "Add step" }));
    const name = screen.getByRole("textbox", { name: "Name" });
    await waitFor(() => expect(name).toHaveAttribute("aria-invalid", "true"));
    await expect(name).toHaveAccessibleDescription("Enter a name.");
    await expect(screen.queryByText("Sentinel the request is not valid.")).toBeNull();
  },
};

/**
 * A field's problem clears as the field is typed in, and the general sentence never shows in its
 * place (IN-5).
 */
export const ProblemClearsAsTyped: Story = {
  ...NameProblem,
  play: async (context) => {
    await NameProblem.play?.(context);
    const name = screen.getByRole("textbox", { name: "Name" });
    await waitFor(() => expect(name).toHaveFocus());
    await context.userEvent.type(name, "Insurance check");
    await waitFor(() => expect(name).not.toHaveAttribute("aria-invalid"));
    await expect(name).toHaveAccessibleDescription("");
    await expect(screen.queryByText("Sentinel the request is not valid.")).toBeNull();
  },
};

/**
 * A problem at the kind, a radio group, takes focus on its first radio, and clears as another is
 * chosen.
 */
export const KindProblemTakesFocusAndClears: Story = {
  args: { detail: newOnly },
  beforeEach: () => {
    const refused = () =>
      json(
        400,
        failure("invalid", "Sentinel the request is not valid.", {
          issues: [{ path: ["requirement", "kind"], message: "Sentinel choose another kind." }],
        }),
      );
    commandApi(refused, refused)();
  },
  play: async ({ userEvent }) => {
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "Insurance check");
    const who = screen.getByRole("combobox", { name: "Who is asked" });
    await userEvent.selectOptions(who, within(who).getAllByRole("option")[1] as HTMLElement);
    await userEvent.type(screen.getByRole("textbox", { name: "Reason" }), "Insurer asks.");
    await userEvent.click(screen.getByRole("button", { name: "Add step" }));
    const kinds = screen.getByRole("group", { name: "Kind" });
    await waitFor(() => expect(kinds).toHaveAccessibleDescription("Sentinel choose another kind."));
    await waitFor(() => expect(screen.getByRole("radio", { name: "Review" })).toHaveFocus());
    await userEvent.click(screen.getByRole("radio", { name: "Approval" }));
    await waitFor(() => expect(kinds).toHaveAccessibleDescription(""));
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
  play: async ({ userEvent }) => {
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "Insurance check");
    await userEvent.type(screen.getByRole("textbox", { name: "Reason" }), "Insurer asks.");
    await userEvent.click(screen.getByRole("button", { name: "Add step" }));
    // Said once, where the dry run's answer shows, beside the role the browser found missing.
    await expect(
      await screen.findByText("Sentinel Insurance check refers to Nobody, which does not exist."),
    ).toBeVisible();
    await expect(screen.queryByText(/Reference/)).toBeNull();
  },
};
