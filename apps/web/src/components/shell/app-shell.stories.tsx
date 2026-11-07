import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { favoriteViews } from "@/lib/follows";
import { setSessionEnded } from "@/lib/session";
import { objectList, type Project } from "@/lib/tables";
import { workCount } from "@/lib/work-count";
import { administrator, objectRow, partyObject, session } from "@/testing/stories";
import { NotHere } from "../empty-states";
import { AppShell } from "./app-shell";
import { PageHeader } from "./page-header";

const project = (name: string, slug: string, n: number): Project => ({
  id: `0190a000-0000-7000-8000-00000000010${n}`,
  name,
  slug,
  archived_at: null,
  created_at: "2026-09-01T09:00:00.000Z",
  updated_at: "2026-09-01T09:00:00.000Z",
});
const purchasing = project("Purchasing", "purchasing", 1);

const meta = {
  title: "Shell",
  component: AppShell,
  parameters: { layout: "fullscreen" },
  args: {
    session: session(),
    projects: [purchasing],
    project: purchasing,
    connection: "live",
    children: (
      <>
        <PageHeader crumbs={[{ label: "Purchasing" }, { label: "Cases" }]} />
        <div className="flex flex-1 p-6">
          <NotHere title="No cases yet" level={2} />
        </div>
      </>
    ),
  },
} satisfies Meta<typeof AppShell>;
export default meta;
type Story = StoryObj<typeof meta>;

/** My work has no count, as Linear's My issues; the Inbox's is the only one, quiet at none. */
export const OneProject: Story = {
  name: "One project",
  play: async ({ canvas }) => {
    const nav = within(await canvas.findByRole("navigation", { name: "Main" }));
    await expect(nav.getByRole("link", { name: "My work" })).toHaveAttribute("href", "/work");
    await expect(nav.queryByText("unread")).toBeNull();
    // One Projects group, open on the Project shown.
    await expect(nav.getByRole("button", { name: "Purchasing" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    // Search beside the Organization's menu opens the palette; a reader who cannot start a case
    // has no New case.
    await expect(canvas.getByRole("button", { name: "Search or go to" })).toBeVisible();
    await expect(canvas.queryByRole("link", { name: /^New case/ })).toBeNull();
    // The sidebar holds the palette's control, so the page header does not repeat it.
    await expect(canvas.getAllByRole("button", { name: "Search or go to" })).toHaveLength(1);
    // The list opens on its first View, Active.
    await expect(nav.getByRole("link", { name: "Cases" })).toHaveAttribute(
      "href",
      "/projects/purchasing/cases?view=active&final_state=active",
    );
    for (const status of canvas.getAllByRole("status")) await expect(status).toBeEmptyDOMElement();
  },
};

/** The tip open now that names `label`, else none. */
const openTip = (label: string) =>
  [...document.querySelectorAll('[data-slot="tooltip-content"][data-open]')].find((tip) =>
    tip.textContent?.startsWith(label),
  );

/**
 * A tip waits a moment under the pointer, then, once one is open, the next control's opens at
 * once, as Linear's do: one provider at the root groups them (quality sweep ui A-5).
 */
export const TipsOpenTogether: Story = {
  name: "Tips open together once one is open",
  play: async ({ canvas, userEvent }) => {
    await userEvent.hover(canvas.getByRole("button", { name: "Search or go to" }));
    await waitFor(() => expect(openTip("Search or go to")).toBeDefined(), { timeout: 2000 });
    const from = performance.now();
    await userEvent.hover(canvas.getByRole("button", { name: "Keyboard shortcuts" }));
    await waitFor(() => expect(openTip("Keyboard shortcuts")).toBeDefined(), { timeout: 2000 });
    await expect(performance.now() - from).toBeLessThan(200);
  },
};

/**
 * The project's objects follow its cases, by plural name, each its records' page; an archived one
 * is left out.
 */
export const WithObjects: Story = {
  name: "With objects",
  parameters: {
    queries: [
      [
        objectList(purchasing.id).queryKey,
        {
          items: [
            objectRow({ project_id: purchasing.id }),
            partyObject,
            objectRow({
              id: "old",
              slug: "old",
              plural_name: "Olds",
              archived_at: "2026-09-02T09:00:00.000Z",
            }),
          ],
          next_cursor: null,
        },
      ],
    ],
  },
  play: async ({ canvas }) => {
    const nav = within(await canvas.findByRole("navigation", { name: "Main" }));
    const links = nav.getAllByRole("link").map((l) => l.textContent);
    await expect(links).toEqual(["Inbox", "My work", "Cases", "Parties", "Purchase requests"]);
    await expect(nav.getByRole("link", { name: "Parties" })).toHaveAttribute(
      "href",
      "/projects/purchasing/objects/party",
    );
  },
};

/**
 * The reader's favorite Views follow My work, as Linear's Favorites section does, each opening its
 * list: a View of Cases its case list, a View of Records its Object's page; one filed in a folder
 * under it, as Linear's favorite folders.
 */
export const WithFavorites: Story = {
  name: "With favorites",
  parameters: {
    queries: [
      [
        favoriteViews.queryKey,
        {
          items: [
            {
              view_id: "0190a000-0000-7000-8000-00000000e002",
              project_id: purchasing.id,
              project_slug: "purchasing",
              project_name: "Purchasing",
              name: "Sentinel large purchases",
              target: "cases",
              object_id: null,
              object_slug: null,
              position: 0,
              folder: null,
            },
            {
              view_id: "0190a000-0000-7000-8000-00000000e003",
              project_id: purchasing.id,
              project_slug: "purchasing",
              project_name: "Purchasing",
              name: "Sentinel big vendors",
              target: "records",
              object_id: partyObject.id,
              object_slug: "party",
              position: 1,
              folder: "Sentinel vendors",
            },
          ],
        },
      ],
    ],
  },
  play: async ({ canvas }) => {
    const favorites = within(await canvas.findByRole("list", { name: "Favorites" }));
    await expect(favorites.getByRole("link", { name: "Sentinel large purchases" })).toHaveAttribute(
      "href",
      "/projects/purchasing/cases?view=0190a000-0000-7000-8000-00000000e002",
    );
    await expect(favorites.getByRole("link", { name: "Sentinel big vendors" })).toHaveAttribute(
      "href",
      "/projects/purchasing/objects/party?view=0190a000-0000-7000-8000-00000000e003",
    );
    // Filed in its folder, which folds.
    await expect(favorites.getByRole("button", { name: "Sentinel vendors" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  },
};

/** The Inbox leads the sidebar with how many of its groups are unread; My work shows none. */
export const WithUnread: Story = {
  name: "With unread notices",
  args: { unread: 3 },
  play: async ({ canvas }) => {
    const nav = within(await canvas.findByRole("navigation", { name: "Main" }));
    await expect(nav.getByText("3")).toHaveTextContent("3 unread");
    await expect(nav.getByRole("link", { name: "My work" })).toHaveTextContent(/^My work$/);
  },
};

/** On a phone the count sits level with the Inbox. */
export const WithUnreadOnAPhone: Story = {
  name: "With unread notices, phone",
  globals: { viewport: { value: "phone" } },
  args: { unread: 3 },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Toggle sidebar" }));
    const link = await within(document.body).findByRole("link", { name: /^Inbox/ });
    const count = within(document.body).getByText("3");
    const middle = (el: Element) => {
      const box = el.getBoundingClientRect();
      return box.top + box.height / 2;
    };
    await waitFor(() => expect(Math.abs(middle(count) - middle(link))).toBeLessThanOrEqual(2));
  },
};

const projectsOf = (n: number) => [
  purchasing,
  ...[
    "Grants",
    "Subcontracts",
    "Finance office",
    "Fleet",
    "Facilities",
    "Legal",
    "Travel",
    "Training",
  ]
    .slice(0, n - 1)
    .map((name, i) => project(name, name.toLowerCase().replace(" ", "-"), i + 2)),
];

/**
 * Every open Project is a group in the sidebar, as Linear lists the reader's teams: the one shown
 * open, the rest folded until opened, and each stays as the reader leaves it.
 */
export const SeveralProjects: Story = {
  name: "Several projects",
  args: { projects: projectsOf(3) },
  parameters: {
    queries: projectsOf(3).map((p) => [
      objectList(p.id).queryKey,
      { items: [], next_cursor: null },
    ]),
  },
  beforeEach: () => () => localStorage.clear(),
  play: async ({ canvas, userEvent }) => {
    const nav = within(await canvas.findByRole("list", { name: "Projects" }));
    const groups = nav.getAllByRole("button");
    await expect(groups.map((g) => g.textContent)).toEqual([
      "Purchasing",
      "Grants",
      "Subcontracts",
    ]);
    await expect(groups.map((g) => g.getAttribute("aria-expanded"))).toEqual([
      "true",
      "false",
      "false",
    ]);
    await expect(nav.getAllByRole("link", { name: "Cases" })).toHaveLength(1);
    await userEvent.click(nav.getByRole("button", { name: "Grants" }));
    await waitFor(() => expect(nav.getAllByRole("link", { name: "Cases" })).toHaveLength(2));
    await expect(nav.getAllByRole("link", { name: "Cases" })[1]).toHaveAttribute(
      "href",
      "/projects/grants/cases?view=active&final_state=active",
    );
  },
};

/** Nine Projects fit as nine folded groups, with no switcher. */
export const NineProjects: Story = {
  name: "Nine projects",
  args: { projects: projectsOf(9) },
  parameters: {
    queries: projectsOf(9).map((p) => [
      objectList(p.id).queryKey,
      { items: [], next_cursor: null },
    ]),
  },
  play: async ({ canvas }) => {
    const nav = within(await canvas.findByRole("list", { name: "Projects" }));
    await expect(nav.getAllByRole("button")).toHaveLength(9);
    await expect(nav.getAllByRole("link", { name: "Cases" })).toHaveLength(1);
  },
};

/**
 * The Organization's name is its menu, as Linear's workspace menu: Settings with G then S, Invite
 * people for whoever may invite, and Keyboard shortcuts; beside it, New case in the Project shown.
 */
export const OrganizationMenu: Story = {
  name: "Organization menu",
  args: { session: administrator() },
  play: async ({ canvas, userEvent }) => {
    // Off a project's page, New case goes across the projects (CMP-8).
    await expect(canvas.getByRole("link", { name: "New case" })).toHaveAttribute("href", "/new");
    await userEvent.click(canvas.getByRole("button", { name: "Example" }));
    const items = await within(document.body).findAllByRole("menuitem");
    await expect(items).toHaveLength(3);
    // Each names its key beside it, which a screen reader leaves out of its name.
    await expect(items[0]).toHaveAccessibleName("Settings");
    await expect(items[0]).toHaveTextContent(/Settings\s*G\s*then\s*S/);
    await expect(items[1]).toHaveAccessibleName("Invite people");
    await expect(items[2]).toHaveAccessibleName("Keyboard shortcuts");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(document.querySelector("[role=menu]")).toBeNull());
  },
};

/**
 * Offline, one pill beside the Organization's name says so, as Linear's does, with its sentence on
 * hover, and nothing moves the page; signing out, which needs the connection, is held with the reason.
 */
export const Offline: Story = {
  args: { connection: "offline" },
  play: async ({ canvas, userEvent }) => {
    const sentence = "You are offline. What you see is what was loaded.";
    const pill = canvas.getByRole("button", { name: sentence });
    await expect(pill).toHaveTextContent("Offline");
    await expect(canvas.getByText(sentence)).toHaveClass("sr-only");
    await userEvent.hover(pill);
    await expect(await within(document.body).findByRole("dialog")).toHaveTextContent(sentence);
    await userEvent.unhover(pill);
    await userEvent.click(
      canvas.getByRole("button", { name: new RegExp(`^${session().actor.display_name}`) }),
    );
    const signOut = await within(document.body).findByRole("menuitem", { name: "Sign out" });
    await expect(signOut).toHaveAttribute("aria-disabled", "true");
    await expect(signOut).toHaveAccessibleDescription(
      "You are offline. Changes need a connection.",
    );
    // Held, so the drafts it would clear stay: the form is never sent.
    let sent = false;
    const hold = (event: Event) => {
      sent = true;
      event.preventDefault();
    };
    window.addEventListener("submit", hold);
    try {
      // A pointer cannot press it; Enter is tried.
      signOut.focus();
      await userEvent.keyboard("{Enter}");
      await expect(sent).toBe(false);
    } finally {
      window.removeEventListener("submit", hold);
    }
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(document.querySelector("[role=menu]")).toBeNull());
  },
};

/** On a phone, where the sidebar is a sheet, the pill floats at the corner with the sheet closed. */
export const OfflineOnAPhone: Story = {
  name: "Offline, phone",
  globals: { viewport: { value: "phone" } },
  args: { connection: "offline" },
  play: async ({ canvas }) => {
    const sentence = "You are offline. What you see is what was loaded.";
    const pills = await canvas.findAllByRole("button", { name: sentence });
    await expect(pills).toHaveLength(1);
    await expect(pills[0]).toBeVisible();
    await expect(canvas.getAllByText(sentence)).toHaveLength(1);
  },
};

/** The browser is online but the server does not answer: the sentence says so, not "offline". */
export const Unreachable: Story = {
  args: { connection: "unreachable" },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole("button", {
        name: "OfRecord can't be reached. What you see is what was loaded.",
      }),
    ).toHaveTextContent("Offline");
  },
};

/** On a phone the sheet's menus take the touch size: the Organization's, and Sign out. */
export const MenusOnAPhone: Story = {
  tags: ["touch"],
  name: "Menus, phone",
  globals: { viewport: { value: "phone" } },
  args: { projects: [purchasing, project("Grants", "grants", 2)] },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Toggle sidebar" }));
    const sheet = within(
      await waitFor(() => {
        const found = document.querySelector<HTMLElement>("[data-mobile=true]");
        if (!found) throw new Error("The sheet is not open.");
        return found;
      }),
    );
    const tall = (items: HTMLElement[]) =>
      waitFor(() => {
        expect(items.length).toBeGreaterThan(0);
        for (const item of items)
          expect(item.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
      });
    await userEvent.click(sheet.getByRole("button", { name: "Example" }));
    await tall(await within(document.body).findAllByRole("menuitem"));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(document.querySelector("[role=menu]")).toBeNull());
    await userEvent.click(
      sheet.getByRole("button", { name: new RegExp(`^${session().actor.display_name}`) }),
    );
    await tall([await within(document.body).findByRole("menuitem", { name: "Sign out" })]);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(document.querySelector("[role=menu]")).toBeNull());
  },
};

export const Reconnecting: Story = {
  args: { connection: "reconnecting" },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText("Reconnecting. Changes by others may not show yet."),
    ).toBeVisible();
  },
};

/**
 * A read found the session over: said once, above the page header, with a sign-in in a new tab
 * that comes back to the page as it is when pressed.
 */
export const SessionEnded: Story = {
  name: "Session ended",
  args: { connection: "signed-out" },
  beforeEach: () => {
    setSessionEnded(true);
    return () => setSessionEnded(false);
  },
  play: async ({ canvas, userEvent }) => {
    const notice = await canvas.findByText(/^Your session ended\./);
    await expect(notice).toHaveTextContent("Your session ended. Sign in again.");
    await expect(canvas.getAllByText(/Your session ended/)).toHaveLength(1);
    const header = canvas.getByRole("button", { name: "Toggle sidebar" });
    await expect(notice.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      header.getBoundingClientRect().top,
    );
    const link = canvas.getByRole("link", { name: "Sign in again" });
    await expect(link).toHaveAttribute("target", "_blank");

    // The page's address changed after the notice was drawn.
    const before = window.location.href;
    window.history.replaceState(null, "", `${window.location.pathname}?moved=1`);
    const hold = (event: MouseEvent) => event.preventDefault();
    window.addEventListener("click", hold);
    try {
      await userEvent.click(link);
      const returnTo = new URL(link.getAttribute("href") ?? "", before).searchParams.get(
        "return_to",
      );
      await expect(returnTo).toBe(`${window.location.pathname}?moved=1`);
    } finally {
      window.removeEventListener("click", hold);
      window.history.replaceState(null, "", before);
    }
  },
};

/** On a phone the notice is on the page, not in the sidebar's sheet. */
export const SessionEndedOnAPhone: Story = {
  ...SessionEnded,
  name: "Session ended, phone",
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/^Your session ended\./)).toBeVisible();
  },
};

/** At 390 px the sidebar is a sheet the header opens and its own control closes. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByRole("navigation", { name: "Main" })).toBeNull();
    await userEvent.click(await canvas.findByRole("button", { name: "Toggle sidebar" }));
    const sheet = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-mobile=true]");
      if (!found) throw new Error("The sheet is not open.");
      return found;
    });
    await userEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.querySelector("[data-mobile=true]")).toBeNull());
  },
};

/**
 * Signing out through the shell's form forgets all this browser keeps, in both storages: the
 * shell's layout, the pane's width and open state, New case's last process, a followed turn, and
 * the theme (sweep web A-1). Editor drafts are kept on the server for their writer, so none is here
 * to clear (AU-11).
 */
export const SignOutClearsLayout: Story = {
  play: async () => {
    // Under the story's own session, so the sweep a loaded session makes keeps them and only the
    // sign-out can clear them.
    const me = `${session().organization.id}:${session().actor.id}`;
    const kept = [
      [localStorage, `ofrecord.shell.folded:${me}`],
      [localStorage, `ofrecord.assistant.width:${me}`],
      [localStorage, `ofrecord.newCase.last:${me}`],
      [localStorage, "ofrecord.theme"],
      [sessionStorage, `ofrecord.assistant.open:${me}`],
      [sessionStorage, `ofrecord.assistant.turn:${me}:case`],
      [sessionStorage, `ofrecord.brief.turn:${me}:case::`],
    ] as const;
    for (const [storage, key] of kept) storage.setItem(key, "1");
    // The form would leave the page; the story stops it once the shell has heard the submit.
    const stay = (event: Event) => event.preventDefault();
    window.addEventListener("submit", stay);
    try {
      document.querySelector<HTMLFormElement>("form#sign-out")?.requestSubmit();
      for (const [storage, key] of kept) await expect(storage.getItem(key)).toBeNull();
    } finally {
      window.removeEventListener("submit", stay);
    }
  },
};

/** Offline with changes waiting, it counts them, as Linear's badge does ("Offline 1"). */
export const OfflineWithChangesWaiting: Story = {
  name: "Offline with changes waiting",
  args: { connection: "offline", waiting: 2 },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole("button", {
        name: "You are offline. What you see is what was loaded. 2 changes will be sent when you reconnect, if this tab stays open.",
      }),
    ).toHaveTextContent("Offline2");
  },
};

/**
 * On a phone the places a person goes to and from have a tab bar at the screen's foot (wave 7, D-9,
 * D-11), as Linear Mobile's: Inbox with its unread count, My work with how many wait, and Search;
 * the page header leaves its own Search to the bar, so the Inbox's name keeps its room (SHE-X4).
 */
export const TabBarOnAPhone: Story = {
  name: "Tab bar on a phone",
  globals: { viewport: { value: "phone" } },
  args: {
    unread: 3,
    children: <PageHeader crumbs={[{ label: "Inbox" }]} />,
  },
  parameters: { url: "/inbox", queries: [[workCount().queryKey, 18]] },
  play: async ({ canvas }) => {
    const bar = within(await canvas.findByRole("navigation", { name: "Places" }));
    await expect(bar.getByRole("link", { name: /^Inbox/ })).toHaveTextContent("Inbox3 unread");
    await expect(bar.getByRole("link", { name: /^Inbox/ })).toHaveAttribute("aria-current", "page");
    await expect(bar.getByRole("link", { name: /^My work/ })).toHaveTextContent(
      "My work18 waiting on you",
    );
    await expect(bar.getByRole("button", { name: "Search or go to" })).toHaveTextContent("Search");
    for (const target of bar.getAllByRole("link"))
      await expect(target.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    // One Search on the screen: the bar's.
    await expect(canvas.getAllByRole("button", { name: "Search or go to" })).toHaveLength(1);
  },
};

/** The tab bar is a phone's, and only where a person goes to and from: not from 768 px. */
export const NoTabBarFromATablet: Story = {
  name: "No tab bar from 768 px",
  args: { children: <PageHeader crumbs={[{ label: "Inbox" }]} /> },
  parameters: { url: "/inbox" },
  play: async ({ canvas }) => {
    await canvas.findByRole("navigation", { name: "Main" });
    await expect(canvas.queryByRole("navigation", { name: "Places" })).toBeNull();
  },
};
