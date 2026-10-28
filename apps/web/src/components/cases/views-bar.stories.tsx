import type { ViewRow } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import { OFFLINE_REASON } from "@/components/command-button";
import { Toaster } from "@/components/toaster";
import {
  DELIVERY_FAILED_VIEW,
  FOLLOWING_VIEW,
  NO_ONE_VIEW,
  STARTED_VIEW,
  validateCasesSearch,
} from "@/lib/case-list";
import { keys } from "@/lib/keys";
import { viewShown } from "@/lib/shown-views";
import { failure, json } from "@/testing/fixtures";
import {
  listQueries,
  mockApi,
  offline,
  PROJECT_ID,
  people,
  type Route,
  session,
  viewRow,
  wide,
} from "@/testing/stories";
import { ViewsBar } from "./views-bar";

const mine = viewRow({
  id: "0190a000-0000-7000-8000-00000000e001",
  name: "Sentinel my open cases",
});
const shared = viewRow({
  id: "0190a000-0000-7000-8000-00000000e002",
  name: "Sentinel team overdue",
  owner_actor_id: people.riley.id,
  is_shared: true,
  may_change: false,
  may_share: false,
  definition: { ...mine.definition, filter: { field: "overdue", op: "is", value: true } },
});

/** The views the server holds, as a read of them answers after a write. */
const listed = (items: ViewRow[]): Route => [
  /GET .*\/views\?/,
  () => json(200, { items, next_cursor: null }),
];

/** Started by me, Following, and No one can act each holding a case. */
const gatedHolding = [STARTED_VIEW, FOLLOWING_VIEW, NO_ONE_VIEW].map((view) => [
  viewShown(PROJECT_ID, view).queryKey,
  { items: [{}], total: 1, next_cursor: null },
]);

const manager = session(people.ada, {
  organization: [],
  projects: { [PROJECT_ID]: ["project.read", "project.assignments.manage"] },
});

const meta = {
  title: "Cases/Views",
  component: ViewsBar,
  parameters: { layout: "fullscreen", queries: listQueries([mine, shared]) },
  args: { projectId: PROJECT_ID, search: {}, go: fn() },
  // The bar reads the address and writes a new one, as the page has it do.
  render: function Render(args) {
    const location = useRouterState({ select: (state) => state.location });
    const navigate = useNavigate();
    return (
      <main className="flex flex-col">
        <Toaster />
        <ViewsBar
          {...args}
          search={validateCasesSearch(location.search)}
          go={(next, options) => void navigate({ to: ".", search: next, ...options })}
        />
        <output aria-label="Address">{decodeURIComponent(location.searchStr)}</output>
      </main>
    );
  },
} satisfies Meta<typeof ViewsBar>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Presses Save as new view and types `name`: its popover. */
async function nameView(
  canvas: ReturnType<typeof within>,
  userEvent: Parameters<NonNullable<Story["play"]>>[0]["userEvent"],
  name: string,
) {
  await userEvent.click(canvas.getByRole("button", { name: "Save as new view" }));
  const named = await naming();
  await userEvent.type(named.getByRole("textbox", { name: "Name" }), name);
  return named;
}

/** Save as new view's popover, once it has opened beside its button. */
const naming = async () => {
  const layer = await screen.findByRole("dialog", { name: "Save as new view" });
  await waitFor(() => expect(layer).toBeVisible());
  return within(layer);
};

type Canvas = Parameters<NonNullable<Story["play"]>>[0]["canvas"];
const tabs = (canvas: Canvas) => within(canvas.getByRole("navigation", { name: "Views" }));
const address = (canvas: Canvas) => canvas.getByRole("status", { name: "Address" });
const toasts = () => within(document.body).getByRole("region", { name: "Notifications" });

/** Active first, then the other built-in Views, then the saved ones; a shared one is marked. */
export const BuiltInAndSaved: Story = {
  name: "Built-in and saved",
  globals: wide,
  play: async ({ canvas }) => {
    await expect(
      tabs(canvas)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual([
      "Active",
      "Waiting on me",
      "Overdue",
      "All",
      "Sentinel my open cases",
      "Sentinel team overdue",
    ]);
    await expect(tabs(canvas).getByRole("link", { name: "All" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(tabs(canvas).getByRole("link", { name: "Active" })).toHaveAttribute(
      "href",
      "/?view=active&final_state=active",
    );
    await expect(
      tabs(canvas).getByRole("link", { name: "Sentinel team overdue Shared" }),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /Save|Reset/ })).toBeNull();
  },
};

/** A changed View is marked, and offers quietly to reset, save to it, or save as a new View. */
export const Changed: Story = {
  name: "A changed view",
  globals: wide,
  parameters: { url: `/?view=${mine.id}&final_state=active&overdue=true` },
  play: async ({ canvas }) => {
    const tab = tabs(canvas).getByRole("link", { name: "Sentinel my open cases Changed" });
    await expect(tab).toHaveAttribute("aria-current", "page");
    await expect(
      canvas.getAllByRole("button").map((button) => button.textContent || button.ariaLabel),
    ).toEqual(["Actions for Sentinel my open cases", "Reset", "Save changes", "Save as new view"]);
  },
};

/**
 * Reset returns the list to its View and focus to the View's tab, and says so with Undo, which
 * brings the changes back, unsaved.
 */
export const Reset: Story = {
  globals: wide,
  parameters: { url: `/?view=${mine.id}&final_state=active&overdue=true` },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Reset" }));
    await expect(address(canvas)).toHaveTextContent(`?view=${mine.id}&final_state=active`);
    await waitFor(() =>
      expect(tabs(canvas).getByRole("link", { name: "Sentinel my open cases" })).toHaveFocus(),
    );
    const toast = await within(toasts()).findByRole("dialog", {
      name: "Reset view Sentinel my open cases",
    });
    await userEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(address(canvas)).toHaveTextContent(`?view=${mine.id}&final_state=active&overdue=true`),
    );
  },
};

/** Another's shared View is theirs to change, as the server says, so only a new View is offered. */
export const SharedByAnother: Story = {
  name: "Another's shared view",
  globals: wide,
  parameters: { url: `/?view=${shared.id}&overdue=true&final_state=active` },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByRole("button", { name: "Save changes" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Save as new view" })).toBeVisible();
    // Its reader may keep it as a favourite or subscribe, but not share or delete it.
    await userEvent.click(canvas.getByRole("button", { name: /Actions for/ }));
    const menu = within(await within(document.body).findByRole("menu"));
    await waitFor(() =>
      expect(menu.getByRole("menuitemcheckbox", { name: "Favorite" })).toBeVisible(),
    );
    await expect(menu.queryByRole("menuitem", { name: "Delete view" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("menu")).toBeNull());
  },
};

/**
 * Favorite keeps the View in the sidebar, Subscribe tells the reader of each new match, and state
 * changes, as Linear's "issue status changed", of each matching case ending or reopening.
 */
export const FavoriteAndSubscribe: Story = {
  name: "Favorite and subscribe",
  globals: wide,
  parameters: { url: `/?view=${shared.id}&overdue=true` },
  beforeEach: () => {
    sentFollows.length = 0;
    return mockApi([
      listed([mine, shared]),
      [/GET .*\/view-favourites/, () => json(200, { items: [] })],
      [/GET .*\/view-subscriptions/, () => json(200, { items: [] })],
      [
        /POST .*\/view-(favourites|subscriptions)$/,
        (request, body) => {
          sentFollows.push(
            `${new URL(request.url).pathname.split("/").at(-1)} ${body.view_id}${body.status_changes ? " status" : ""}`,
          );
          return json(200, {
            view_id: body.view_id,
            project_id: PROJECT_ID,
            project_slug: "purchasing",
            project_name: "Purchasing",
            name: shared.name,
            target: "cases",
            object_id: null,
            object_slug: null,
            position: 0,
            status_changes: body.status_changes === true,
            folder: null,
            created_at: "2026-10-15T00:00:00.000Z",
          });
        },
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    const open = async () => {
      await userEvent.click(await canvas.findByRole("button", { name: /Actions for/ }));
      const menu = await within(document.body).findByRole("menu");
      await waitFor(() => expect(menu).toBeVisible());
      return within(menu);
    };
    // A checkbox item leaves the menu open, so both are chosen in one opening.
    const menu = await open();
    await userEvent.click(menu.getByRole("menuitemcheckbox", { name: "Favorite" }));
    await userEvent.click(menu.getByRole("menuitemcheckbox", { name: "Subscribe to new matches" }));
    await userEvent.click(
      menu.getByRole("menuitemcheckbox", { name: "Subscribe to state changes" }),
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(sentFollows).toEqual([
        `view-favourites ${shared.id}`,
        `view-subscriptions ${shared.id}`,
        `view-subscriptions ${shared.id} status`,
      ]),
    );
    await waitFor(() => expect(within(document.body).queryByRole("menu")).toBeNull());
  },
};
const sentFollows: string[] = [];

/** Saving changes sends the time the View was read, and leaves focus on its tab. */
export const SavingChanges: Story = {
  name: "Saving changes",
  globals: wide,
  parameters: { url: `/?view=${mine.id}&final_state=active&overdue=true` },
  beforeEach: () => {
    const saved = {
      ...mine,
      definition: {
        ...mine.definition,
        filter: {
          and: [
            { field: "state", op: "any_of", value: ["active"] },
            { field: "overdue", op: "is", value: true },
          ],
        },
      },
    } as ViewRow;
    return mockApi([
      listed([saved, shared]),
      [
        /PATCH .*\/views\//,
        (_request, body) =>
          body.expected_updated_at === mine.updated_at
            ? json(200, saved)
            : json(400, failure("invalid", "Sentinel the time was not sent.")),
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Save changes" }));
    const tab = tabs(canvas).getByRole("link", { name: "Sentinel my open cases" });
    await waitFor(() => expect(tab).toHaveFocus());
    await waitFor(() => expect(canvas.queryByRole("button", { name: "Save changes" })).toBeNull());
    await expect(canvas.queryByText("Sentinel the time was not sent.")).toBeNull();
  },
};

/** A View changed since it was read is refused, not overwritten, and can be read again. */
export const Conflict: Story = {
  name: "A view changed since it was opened",
  globals: wide,
  parameters: { url: `/?view=${mine.id}&final_state=active&overdue=true` },
  beforeEach: () =>
    mockApi([
      listed([{ ...mine, name: "Sentinel renamed by another" }, shared]),
      [
        /PATCH .*\/views\//,
        () => json(409, failure("conflict", "Sentinel this view changed since you opened it.")),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Save changes" }));
    await expect(
      await canvas.findByText("Sentinel this view changed since you opened it."),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Reload view" }));
    await waitFor(() =>
      expect(canvas.queryByText("Sentinel this view changed since you opened it.")).toBeNull(),
    );
    await expect(
      tabs(canvas).getByRole("link", { name: /^Sentinel renamed by another/ }),
    ).toBeVisible();
  },
};

/** A new View is named in place, appears at once, and the list is now it, its tab in focus. */
export const SavingANewView: Story = {
  name: "Saving a new view",
  globals: wide,
  parameters: { url: "/?view=active&final_state=active&overdue=true" },
  beforeEach: () => {
    // The list read again after the save holds the new View, as the server's would.
    let made: ViewRow[] = [];
    mockApi([
      [
        /POST .*\/views$/,
        (_request, body) => {
          made = [viewRow(body as Pick<ViewRow, "id" | "name">)];
          return json(201, made[0]);
        },
      ],
      [/GET .*\/views/, () => json(200, { items: [mine, shared, ...made], next_cursor: null })],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    const named = await nameView(canvas, userEvent, "Sentinel late ones");
    // Every View the bar reads as current from the press on: never All, even for a render.
    const nav = canvas.getByRole("navigation", { name: "Views" });
    const currents: (string | null | undefined)[] = [];
    const watch = new MutationObserver(() =>
      currents.push(nav.querySelector("[aria-current=page]")?.textContent),
    );
    watch.observe(nav, { subtree: true, childList: true, attributes: true });
    await userEvent.click(named.getByRole("button", { name: "Save view" }));
    const tab = await tabs(canvas).findByRole("link", { name: "Sentinel late ones" });
    await expect(tab).toHaveAttribute("aria-current", "page");
    watch.disconnect();
    await expect(currents).not.toContain("All");
    await waitFor(() => expect(tab).toHaveFocus());
    await expect(address(canvas)).toHaveTextContent(
      /view=[0-9a-f-]{36}&final_state=active&overdue=true/,
    );
  },
};

/** A save the server refuses goes: the View disappears with the next read, the list is as it was. */
export const SaveFails: Story = {
  name: "A save the server refuses",
  globals: wide,
  parameters: { url: "/?view=active&final_state=active&overdue=true" },
  beforeEach: () =>
    mockApi([
      listed([mine, shared]),
      [
        /POST .*\/views$/,
        () => json(403, failure("not_permitted", "Sentinel you may not save views here.")),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const named = await nameView(canvas, userEvent, "Sentinel late ones");
    await userEvent.click(named.getByRole("button", { name: "Save view" }));
    await expect(await canvas.findByText("Sentinel you may not save views here.")).toBeVisible();
    // A refusal is the reader's to act on, so it gives no reference to report.
    await expect(canvas.queryByText("req-1")).toBeNull();
    await waitFor(() =>
      expect(canvas.queryByRole("link", { name: "Sentinel late ones" })).toBeNull(),
    );
    await expect(address(canvas)).toHaveTextContent("?view=active&final_state=active&overdue=true");
    // The message is about the last write, so a step on from it clears it.
    await userEvent.click(canvas.getByRole("button", { name: "Reset" }));
    await expect(canvas.queryByText("Sentinel you may not save views here.")).toBeNull();
  },
};

/** Deleting is one press, said in a toast with Undo, as Linear's is: no question first. */
export const Deleting: Story = {
  name: "Deleting",
  globals: wide,
  parameters: { url: `/?view=${mine.id}&final_state=active` },
  beforeEach: () =>
    mockApi([
      listed([shared]),
      [/DELETE .*\/views\//, () => json(200, { id: mine.id, deleted: true })],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "Actions for Sentinel my open cases" }),
    );
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: "Delete view" }),
    );
    await waitFor(() =>
      expect(canvas.queryByRole("link", { name: "Sentinel my open cases" })).toBeNull(),
    );
    await expect(address(canvas)).toHaveTextContent(/^\?view=active&final_state=active$/);
    await waitFor(() => expect(tabs(canvas).getByRole("link", { name: "Active" })).toHaveFocus());
    await expect(
      await within(toasts()).findByRole("dialog", { name: "View Sentinel my open cases deleted" }),
    ).toBeVisible();
  },
};

/** Undo makes the deleted View again under its id, with what it held, and opens it. */
let views: ViewRow[] = [];
const recreated: Record<string, unknown>[] = [];
export const UndoAView: Story = {
  name: "Undo a view's delete",
  globals: wide,
  parameters: { url: `/?view=${mine.id}&final_state=active` },
  beforeEach: () => {
    views = [mine, shared];
    recreated.length = 0;
    mockApi([
      [/GET .*\/views\?/, () => json(200, { items: views, next_cursor: null })],
      [
        /DELETE .*\/views\//,
        () => {
          views = [shared];
          return json(200, { id: mine.id, deleted: true });
        },
      ],
      [
        /POST .*\/views$/,
        (_request, body) => {
          recreated.push(body);
          views = [mine, shared];
          return json(201, mine);
        },
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "Actions for Sentinel my open cases" }),
    );
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: "Delete view" }),
    );
    const toast = await within(toasts()).findByRole("dialog", {
      name: "View Sentinel my open cases deleted",
    });
    await userEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(address(canvas)).toHaveTextContent(`?view=${mine.id}&final_state=active`),
    );
    await expect(recreated).toEqual([
      expect.objectContaining({ id: mine.id, name: mine.name, is_shared: false }),
    ]);
    await waitFor(() =>
      expect(tabs(canvas).getByRole("link", { name: "Sentinel my open cases" })).toHaveFocus(),
    );
  },
};

/** A delete the server refuses puts the View and the list back as they were. */
export const DeleteFails: Story = {
  name: "A delete the server refuses",
  globals: wide,
  parameters: { url: `/?view=${mine.id}&final_state=active` },
  beforeEach: () =>
    mockApi([
      listed([mine, shared]),
      [
        /DELETE .*\/views\//,
        () => json(403, failure("not_permitted", "Sentinel you may not delete this view.")),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "Actions for Sentinel my open cases" }),
    );
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: "Delete view" }),
    );
    await expect(await canvas.findByText("Sentinel you may not delete this view.")).toBeVisible();
    await expect(
      await tabs(canvas).findByRole("link", { name: "Sentinel my open cases" }),
    ).toBeVisible();
    await expect(address(canvas)).toHaveTextContent(`?view=${mine.id}&final_state=active`);
  },
};

/**
 * Offline, Reset still works but saving waits, said once and described on each control it
 * stops; a name being typed stays.
 */
let online = () => {};
export const Offline: Story = {
  globals: wide,
  parameters: { url: `/?view=${mine.id}&final_state=active&overdue=true` },
  beforeEach: () => () => online(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Save as new view" }));
    const named = await naming();
    await userEvent.type(named.getByRole("textbox", { name: "Name" }), "Sentinel");
    online = offline();
    window.dispatchEvent(new Event("offline"));
    const reason = "You are offline. Saving a view needs a connection.";
    await expect(await canvas.findByText(reason)).toBeVisible();
    await expect(named.getByRole("textbox", { name: "Name" })).toHaveValue("Sentinel");
    // The popover's act says it in the layers' own sentence, as every layer's does.
    await expect(named.getByRole("button", { name: "Save view" })).toHaveAccessibleDescription(
      OFFLINE_REASON,
    );
    await userEvent.click(named.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Save as new view" })).toBeNull(),
    );
    for (const name of ["Save changes", "Save as new view", "Actions for Sentinel my open cases"]) {
      await expect(canvas.getByRole("button", { name })).toHaveAttribute("aria-disabled", "true");
    }
    await expect(canvas.getByRole("button", { name: "Reset" })).toBeEnabled();
    online();
    window.dispatchEvent(new Event("online"));
    const options = { name: "Actions for Sentinel my open cases" };
    await waitFor(() => expect(canvas.getByRole("button", options)).toBeEnabled());
  },
};

const many = Array.from({ length: 12 }, (_, n) =>
  viewRow({
    id: `0190a000-0000-7000-8000-00000000f0${String(n).padStart(2, "0")}`,
    name: `Sentinel view ${String(n).padStart(2, "0")} with a name long enough to need room`,
    ...(n % 3 === 0 ? { owner_actor_id: people.riley.id, is_shared: true, may_change: false } : {}),
  }),
);

/**
 * Delivery failed is a built-in View the bar shows only while the Project has a case it lists, so a
 * Project whose notices all arrived carries no tab for it, as Linear shows no control with nothing behind it.
 */
export const DeliveryFailed: Story = {
  name: "Delivery failed",
  globals: wide,
  parameters: {
    queries: [
      ...listQueries([mine, shared]),
      [
        viewShown(PROJECT_ID, DELIVERY_FAILED_VIEW).queryKey,
        { items: [{}], total: 1, next_cursor: null },
      ],
    ],
  },
  play: async ({ canvas, userEvent }) => {
    const tab = tabs(canvas).getByRole("link", { name: "Delivery failed" });
    await expect(
      tabs(canvas)
        .getAllByRole("link")
        .map((link) => link.textContent)
        .slice(0, 5),
    ).toEqual(["Active", "Waiting on me", "Overdue", "Delivery failed", "All"]);
    await userEvent.click(tab);
    await expect(address(canvas)).toHaveTextContent(
      "?view=delivery-failed&delivery_failed=true&final_state=active",
    );
  },
};

/**
 * No one can act, Started by me, and Following show while the Project holds a case they list, each
 * in its place among the built-in Views (CL-1, CMP-1).
 */
export const GatedViews: Story = {
  name: "Gated views",
  globals: wide,
  parameters: {
    queries: [
      ...listQueries([]),
      // Whoever manages assignments, who alone is offered No one can act (CL-1).
      [keys.session(), manager],
      ...gatedHolding,
    ],
  },
  play: async ({ canvas, userEvent }) => {
    await expect(
      tabs(canvas)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual([
      "Active",
      "Waiting on me",
      "Started by me",
      "Following",
      "Overdue",
      "No one can act",
      "All",
    ]);
    await userEvent.click(tabs(canvas).getByRole("link", { name: "No one can act" }));
    await expect(address(canvas)).toHaveTextContent(
      "?view=no-one&no_one_able=true&final_state=active",
    );
  },
};

/** Saved Views past the first few wait under More views, the reader's own apart from the shared. */
export const MoreViews: Story = {
  name: "More views",
  globals: wide,
  parameters: { queries: listQueries(many) },
  play: async ({ canvas, userEvent }) => {
    await expect(tabs(canvas).getAllByRole("link")).toHaveLength(7);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1280);
    await userEvent.click(canvas.getByRole("button", { name: "More views" }));
    const menu = within(await within(document.body).findByRole("menu"));
    const yours = menu.getByRole("group", { name: "Your views" });
    const others = menu.getByRole("group", { name: "Shared" });
    await expect(within(yours).getAllByRole("menuitem")).toHaveLength(6);
    await expect(within(others).getAllByRole("menuitem")).toHaveLength(3);
  },
};

/** A phone chooses its View from a select. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByRole("navigation", { name: "Views" })).toBeNull();
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "View" }), "Overdue");
    await expect(address(canvas)).toHaveTextContent(
      "?view=overdue&overdue=true&final_state=active",
    );
  },
};

/** A reader who does not manage assignments is not offered No one can act, though it holds a case. */
export const GatedViewsNotAManager: Story = {
  name: "Gated views, not a manager",
  globals: wide,
  parameters: {
    queries: [...listQueries([]), ...gatedHolding],
  },
  play: async ({ canvas }) => {
    await expect(
      tabs(canvas)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Active", "Waiting on me", "Started by me", "Following", "Overdue", "All"]);
  },
};

/** A reader with write access, who may share a View with the Project. */
const sharer = session(people.ada, {
  organization: [],
  projects: { [PROJECT_ID]: ["project.read", "project.write"] },
});
let answerSave: () => void = () => {};

/**
 * Save as new view drafts its name from the filter and asks who sees it in the same form (RL-8b).
 * Saved shared, it waits for the server: the act says so, nothing is painted, and the tab arrives
 * with the answer, marked shared, the View saved from no longer changed.
 */
export const SaveSharedWithTheProject: Story = {
  name: "Save shared with the project",
  globals: wide,
  args: { draftName: "Sentinel overdue ones", projectName: "Sentinel purchasing" },
  parameters: {
    url: "/?view=active&final_state=active&overdue=true",
    queries: [...listQueries([mine, shared]), [keys.session(), sharer]],
  },
  beforeEach: () => {
    let made: ViewRow[] = [];
    const answered = new Promise<void>((resolve) => {
      answerSave = resolve;
    });
    mockApi([
      [
        /POST .*\/views$/,
        async (_request, body) => {
          await answered;
          made = [viewRow({ ...(body as Pick<ViewRow, "id" | "name">), is_shared: true })];
          return json(201, made[0]);
        },
      ],
      [/GET .*\/views/, () => json(200, { items: [mine, shared, ...made], next_cursor: null })],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Save as new view" }));
    const form = await naming();
    const name = form.getByRole("textbox", { name: "Name" });
    await expect(name).toHaveValue("Sentinel overdue ones");
    // The draft is selected, so typing replaces it.
    await waitFor(() => expect(name).toHaveFocus());
    await expect(name).toHaveProperty("selectionEnd", "Sentinel overdue ones".length);
    await userEvent.selectOptions(
      form.getByRole("combobox", { name: "Visible to" }),
      "Everyone in Sentinel purchasing",
    );
    await userEvent.click(form.getByRole("button", { name: "Save view" }));
    // Who sees it is the server's to confirm: nothing painted, the act says so.
    await expect(await form.findByRole("button", { name: "Sending" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(tabs(canvas).queryByRole("link", { name: /Sentinel overdue ones/ })).toBeNull();
    answerSave();
    const tab = await tabs(canvas).findByRole("link", { name: /^Sentinel overdue ones/ });
    await expect(within(tab).getByRole("img", { name: "Shared" })).toBeVisible();
    await waitFor(() => expect(tab).toHaveAttribute("aria-current", "page"));
    await expect(
      await within(toasts()).findByRole("dialog", {
        name: "Saved view Sentinel overdue ones, shared with everyone in sentinel purchasing",
      }),
    ).toBeVisible();
  },
};

let answerShare: () => void = () => {};
const sentShares: unknown[] = [];

/**
 * The View's menu sits beside its tab: Rename, Copy link, Visible to, Favorite, Subscribe, and
 * Delete last (RL-8b). Visible to waits for the server: "Saving…" on the choice, the menu open,
 * the tab's shared mark only with the answer, then a toast whose Undo sends the opposite.
 */
export const VisibleTo: Story = {
  name: "Visible to, from the view's menu",
  globals: wide,
  args: { projectName: "Sentinel purchasing" },
  parameters: { url: `/?view=${mine.id}&final_state=active` },
  beforeEach: () => {
    sentShares.length = 0;
    let now = mine;
    const answered = new Promise<void>((resolve) => {
      answerShare = resolve;
    });
    mockApi([
      [/GET .*\/views\?/, () => json(200, { items: [now, shared], next_cursor: null })],
      [/GET .*\/view-favourites/, () => json(200, { items: [] })],
      [/GET .*\/view-subscriptions/, () => json(200, { items: [] })],
      [
        /PATCH .*\/views\//,
        async (_request, body) => {
          sentShares.push(body.is_shared);
          await answered;
          now = {
            ...mine,
            is_shared: body.is_shared === true,
            updated_at: "2026-09-21T09:00:00.000Z",
          };
          return json(200, now);
        },
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    const trigger = tabs(canvas).getByRole("button", {
      name: "Actions for Sentinel my open cases",
    });
    await userEvent.click(trigger);
    const menuElement = await within(document.body).findByRole("menu");
    const menu = within(menuElement);
    await waitFor(() =>
      expect(
        [...menuElement.querySelectorAll("[role^=menuitem]")].map((item) =>
          item.textContent?.replace(/\s+/g, " ").trim(),
        ),
      ).toEqual([
        "Rename…",
        "Copy link",
        "Only me",
        "Everyone in Sentinel purchasing",
        "Favorite",
        "Subscribe to new matches",
        "Subscribe to state changes",
        "Delete view",
      ]),
    );
    await userEvent.click(
      menu.getByRole("menuitemradio", { name: "Everyone in Sentinel purchasing" }),
    );
    await expect(
      await menu.findByRole("menuitemradio", { name: /Everyone in Sentinel purchasing · Saving…/ }),
    ).toHaveAttribute("aria-disabled", "true");
    const tab = tabs(canvas).getByRole("link", { name: /^Sentinel my open cases/ });
    await expect(within(tab).queryByRole("img", { name: "Shared" })).toBeNull();
    answerShare();
    await waitFor(() => expect(within(tab).getByRole("img", { name: "Shared" })).toBeVisible());
    await expect(sentShares).toEqual([true]);
    const toast = await within(toasts()).findByRole("dialog", {
      name: "Shared Sentinel my open cases with everyone in sentinel purchasing",
    });
    await userEvent.keyboard("{Escape}");
    await userEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(sentShares).toEqual([true, false]));
  },
};

/** Rename opens beside the View's menu, the name changed at once (RL-8b). */
export const Rename: Story = {
  globals: wide,
  parameters: { url: `/?view=${mine.id}&final_state=active` },
  beforeEach: () => {
    let now = mine;
    mockApi([
      [/GET .*\/views\?/, () => json(200, { items: [now, shared], next_cursor: null })],
      [
        /PATCH .*\/views\//,
        (_request, body) => {
          now = { ...mine, name: String(body.name) };
          return json(200, now);
        },
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      tabs(canvas).getByRole("button", { name: "Actions for Sentinel my open cases" }),
    );
    await userEvent.click(await within(document.body).findByRole("menuitem", { name: "Rename…" }));
    const layer = within(await screen.findByRole("dialog", { name: "Rename view" }));
    const name = layer.getByRole("textbox", { name: "Name" });
    await waitFor(() => expect(name).toHaveFocus());
    await userEvent.clear(name);
    await userEvent.type(name, "Sentinel mine{Enter}");
    await expect(await tabs(canvas).findByRole("link", { name: /^Sentinel mine$/ })).toBeVisible();
  },
};

/**
 * A link to a View the reader cannot open, someone's private one or one deleted, shows its filters
 * and says so, with Save as my view and no change marked (RL-8c).
 */
export const AnotherPrivateView: Story = {
  name: "Another's private view, by its link",
  globals: wide,
  parameters: { url: "/?view=0190a000-0000-7000-8000-00000000e0ff&overdue=true" },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("This view is private or was deleted. Showing its filters."),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Save as my view" })).toBeVisible();
    await expect(canvas.queryByRole("img", { name: "Changed" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Reset" })).toBeNull();
    await expect(tabs(canvas).queryByRole("link", { current: "page" })).toBeNull();
  },
};
