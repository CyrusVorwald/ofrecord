import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { type Installation, installationList, projectList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import { rowStandardStories } from "@/testing/rows";
import { layerShown } from "@/testing/stability";
import {
  directoryQuery,
  mockApi,
  PROJECT_ID,
  people,
  purchasing,
  type Route,
  recorded,
  session,
  withShell,
} from "@/testing/stories";
import { AppPage, AppsPage } from "./apps";

const at = "2026-10-12T09:00:00.000Z";
const id = (n: number) => `0190a000-0000-7000-8000-0000000a9${String(n).padStart(3, "0")}`;

/** Every sentence the server would write a sentinel. */
const app = (n: number, fields: Partial<Installation> = {}): Installation => ({
  id: id(n),
  slug: `sentinel-app-${n}`,
  name: `Sentinel app ${n}`,
  description: "Sentinel description.",
  publisher: "Sentinel publisher",
  channel: `app:sentinel-app-${n}`,
  actor_id: id(100 + n),
  client_id: `app_sentinel${n}`,
  public_key: false,
  api_version: "2026-10-11",
  version: 1,
  scopes: [
    {
      operation: "list-cases",
      group: null,
      purpose: "Sentinel purpose one.",
      sensitive: false,
      granted: true,
    },
    {
      operation: "create-webhook",
      group: null,
      purpose: "Sentinel purpose two.",
      sensitive: true,
      granted: false,
    },
  ],
  hosts: [{ host: "hooks.sentinel.example", purpose: "Sentinel host purpose." }],
  project_ids: [PROJECT_ID],
  status: "active",
  pending: null,
  installed_by_actor_id: people.ada.id,
  installed_at: at,
  approved_by_actor_id: people.ada.id,
  approved_at: at,
  uninstalled_at: null,
  last_used_at: null,
  uninstalling: {
    open_cases: 2,
    filed_cases: 0,
    webhooks: 1,
    callbacks: 0,
    confirmation: "Sentinel uninstall confirmation.",
  },
  ...fields,
});

const waiting = app(2, {
  version: 2,
  pending: {
    version: 3,
    name: "Sentinel app 2",
    added_scopes: [
      {
        operation: "create-comment",
        group: null,
        purpose: "Sentinel added purpose.",
        sensitive: true,
        granted: false,
      },
    ],
    added_hosts: [],
    requested_at: at,
  },
});
const gone = app(3, { status: "uninstalled", uninstalled_at: at, uninstalling: null });
const apps = [app(1), waiting, gone];

/** An Organization owner, who installs apps. */
const owner = session(people.ada, {
  organization: ["org.manage"],
  projects: { [PROJECT_ID]: ["project.read"] },
});

const queries = (rows: Installation[]) => [
  [installationList.queryKey, { items: rows }],
  [projectList.queryKey, { items: [purchasing()], next_cursor: null }],
  [keys.session(), owner],
  directoryQuery,
];
let sent: Record<string, unknown>[] = [];

/** Install app, which opens on the paste of a manifest, as its maker hands one over (SA-11). */
async function openPaste(
  canvas: ReturnType<typeof within>,
  userEvent: { click: (element: Element) => Promise<void> },
) {
  await userEvent.click(canvas.getByRole("button", { name: "Install app", expanded: false }));
  await waitFor(() =>
    expect(
      within(document.body).getByRole("button", { name: "Describe it by hand" }),
    ).toBeVisible(),
  );
}
/** The example manifest pasted into Install app and reviewed: its consent next. */
async function reviewManifest(
  canvas: ReturnType<typeof within>,
  userEvent: { click: (element: Element) => Promise<void>; paste: (text: string) => Promise<void> },
) {
  await openPaste(canvas, userEvent);
  await userEvent.click(within(document.body).getByLabelText("Manifest"));
  await userEvent.paste(JSON.stringify(manifest));
  await userEvent.click(within(document.body).getByRole("button", { name: "Review" }));
}
const api =
  (writes: Route[] = [], after: Installation[] = apps) =>
  () => {
    sent = [];
    mockApi([
      ...recorded(writes, sent),
      [/GET \/api\/v1\/installations/, () => json(200, { items: after })],
      [/GET \/api\/v1\/projects/, () => json(200, { items: [purchasing()], next_cursor: null })],
    ]);
  };

const meta = {
  title: "Settings/Apps",
  component: AppsPage,
  parameters: { layout: "fullscreen", queries: queries(apps) },
  beforeEach: api(),
  decorators: [withShell],
} satisfies Meta<typeof AppsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The installed apps, each with its channel, its projects, and a version waiting, the uninstalled
 * under their own heading; Apps sits in the workspace's settings.
 */
export const List: Story = {
  play: async ({ canvas }) => {
    const installed = within(canvas.getByRole("list", { name: "Installed apps" }));
    await expect(installed.getAllByRole("link").map((l) => l.textContent)).toEqual([
      "Sentinel app 1app:sentinel-app-1 · 1 project · Not used yet",
      "Sentinel app 2app:sentinel-app-2 · 1 project · Not used yet · Version 3 is waiting for approval",
    ]);
    await expect(
      within(canvas.getByRole("list", { name: "Uninstalled apps" })).getByRole("link"),
    ).toHaveTextContent("Uninstalled");
    await expect(canvas.getByRole("heading", { level: 1, name: "Apps" })).toBeVisible();
  },
};

/** With none installed the page says so, and goes on saying so under the install dialog. */
export const Empty: Story = {
  parameters: { queries: queries([]) },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("No apps installed")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Install app" }));
    await layerShown("dialog", "Install an app");
    await expect(canvas.getByText("No apps installed")).toBeInTheDocument();
  },
};

const manifest = {
  slug: "expense-sync",
  name: "Expense sync",
  publisher: "Kettle Basin IT",
  api_version: "2026-10-11",
  scopes: [
    { operation: "start-case", purpose: "File each expense." },
    { operation: "create-webhook", purpose: "Hear when a request is decided." },
  ],
  hosts: [{ host: "expenses.example", purpose: "Tell the finance system." }],
};

/**
 * Install app: the manifest, then each Scope with its purpose, a sensitive one ticked by name, the
 * projects, and Install; the secrets show once.
 */
export const Install: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/installations$/,
      () =>
        json(201, {
          ...app(4, { name: "Expense sync" }),
          client_secret: "appsecret_sentinel",
          signing_secret: "whsec_sentinel",
        }),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    await openPaste(canvas, userEvent);
    const paste = within(within(document.body).getByRole("form", { name: "Install an app" }));
    await userEvent.click(paste.getByLabelText("Manifest"));
    await userEvent.paste(JSON.stringify(manifest));
    await userEvent.click(paste.getByRole("button", { name: "Review" }));
    const consent = within(
      await within(document.body).findByRole("form", { name: "Install Expense sync" }),
    );
    await expect(consent.getByText("File each expense.")).toBeVisible();
    await expect(consent.getByText("By Kettle Basin IT.")).toBeVisible();
    // Only the sensitive Scope asks for a tick, and none is ticked until the administrator does.
    const tick = consent.getByRole("checkbox", {
      name: "Allow Create webhook. It reaches someone outside the organization.",
    });
    await expect(tick).not.toBeChecked();
    await userEvent.click(tick);
    await expect(consent.getByRole("checkbox", { name: "Purchasing" })).toBeChecked();
    await userEvent.click(consent.getByRole("button", { name: "Install" }));
    await waitFor(() =>
      expect(sent).toEqual([
        { manifest, project_ids: [PROJECT_ID], sensitive: ["create-webhook"] },
      ]),
    );
    // The install's dialog gives way to the secrets', shown once (review M3).
    const secrets = await layerShown("dialog", "Expense sync is installed");
    await expect(secrets.getByText("appsecret_sentinel")).toBeVisible();
    await expect(secrets.getByText("Copy these now. They are not shown again.")).toBeVisible();
  },
};

/**
 * A secret not yet copied is never lost to a stray key (review M3): Escape asks first, Keep it
 * open the default, which keeps it; once copied, Escape closes it.
 */
export const SecretKeptUntilCopied: Story = {
  render: () => <AppPage installationId={id(1)} />,
  beforeEach: () => {
    const writeText = navigator.clipboard.writeText;
    navigator.clipboard.writeText = () => Promise.resolve();
    api([
      [
        /PATCH \/api\/v1\/installations\/[^/]+$/,
        () => json(200, { ...app(1), signing_secret: "appsecret_signing" }),
      ],
    ])();
    return () => {
      navigator.clipboard.writeText = writeText;
    };
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Rotate signing secret" }));
    const secret = await layerShown("dialog", "The new secret");
    await userEvent.keyboard("{Escape}");
    const asking = await layerShown("alertdialog", "Close without copying?");
    await expect(asking.getByText("You won't be able to see this secret again.")).toBeVisible();
    await waitFor(() => expect(asking.getByRole("button", { name: "Keep it open" })).toHaveFocus());
    await userEvent.click(asking.getByRole("button", { name: "Keep it open" }));
    await waitFor(() => expect(within(document.body).queryByRole("alertdialog")).toBeNull());
    await expect(secret.getByText("appsecret_signing")).toBeVisible();
    await userEvent.click(secret.getByRole("button", { name: "Copy the signing secret" }));
    await expect(await secret.findByText("Copied")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("dialog")).toBeNull());
  },
};

/** What was pasted that is not JSON is said at the field, and nothing is sent. */
export const NotJson: Story = {
  play: async ({ canvas, userEvent }) => {
    await openPaste(canvas, userEvent);
    const paste = within(within(document.body).getByRole("form", { name: "Install an app" }));
    await userEvent.type(paste.getByLabelText("Manifest"), "not a manifest");
    await userEvent.click(paste.getByRole("button", { name: "Review" }));
    await expect(paste.getByText("Paste the app's manifest as JSON.")).toBeVisible();
    await expect(sent).toEqual([]);
  },
};

/** The server's refusal of a manifest shows under the consent. */
export const Refused: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/installations$/,
      () =>
        json(
          400,
          failure(
            "invalid",
            "Expense sync asks for grant-role, but no app changes access, settings, or installations.",
          ),
        ),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    await reviewManifest(canvas, userEvent);
    await userEvent.click(await within(document.body).findByRole("button", { name: "Install" }));
    await expect(
      await within(document.body).findByText(
        "Expense sync asks for grant-role, but no app changes access, settings, or installations.",
      ),
    ).toBeVisible();
  },
};

/** One app: its scopes with their purposes, whether a sensitive one was allowed, and where it sends. */
export const Detail: Story = {
  render: () => <AppPage installationId={id(1)} />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Sentinel app 1", level: 1 })).toBeVisible();
    await expect(canvas.getByText("Sentinel purpose two.")).toBeVisible();
    // Each scope leads with its plain title, the name muted after it, and says which risk applies.
    await expect(
      canvas.getByText("Not allowed. It reaches someone outside the organization."),
    ).toBeVisible();
    await expect(canvas.getAllByText(/^Create webhook/).length).toBeGreaterThan(0);
    await expect(
      canvas.queryByText(/reaches outside the organization or cannot be taken back/),
    ).toBeNull();
    await expect(canvas.getByText("hooks.sentinel.example")).toBeVisible();
  },
};

/** A version that asks for more shows what it adds, with Approve. */
export const WaitingVersion: Story = {
  render: () => <AppPage installationId={id(2)} />,
  beforeEach: api([[/PATCH \/api\/v1\/installations\/[^/]+$/, () => json(200, waiting)]]),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("Sentinel added purpose.")).toBeVisible();
    await userEvent.click(
      canvas.getByRole("checkbox", {
        name: "Allow Create comment. It writes words on a case that people read.",
      }),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Approve version 3" }));
    await waitFor(() =>
      expect(sent).toEqual([{ approve_pending: true, sensitive: ["create-comment"] }]),
    );
  },
};

/** Uninstall says first, in the server's sentence, what it stops. */
export const Uninstall: Story = {
  render: () => <AppPage installationId={id(1)} />,
  beforeEach: api([[/POST \/api\/v1\/installations\/[^/]+\/uninstall$/, () => json(200, gone)]]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Uninstall" }));
    const confirm = await layerShown("alertdialog");
    await expect(confirm.getByText("Sentinel uninstall confirmation.")).toBeVisible();
    await userEvent.click(confirm.getByRole("button", { name: "Uninstall" }));
    await waitFor(() => expect(sent).toEqual([{}]));
  },
};

/**
 * From the list, a row's menu Uninstalls too (SET-X1), asking first in the same dialog with what it
 * stops; sent only once confirmed, the row stays where it was until the server answers, and focus
 * comes back to it under Uninstalled. An uninstalled app's menu has no Uninstall.
 */
export const UninstallFromTheList: Story = {
  name: "Uninstall from the list",
  beforeEach: api(
    [[/POST \/api\/v1\/installations\/[^/]+\/uninstall$/, () => json(200, gone)]],
    [app(1, { status: "uninstalled", uninstalled_at: at, uninstalling: null }), waiting, gone],
  ),
  play: async ({ canvas, userEvent }) => {
    const body = within(document.body);
    const row = within(canvas.getByRole("list", { name: "Installed apps" })).getAllByRole(
      "link",
    )[0] as HTMLElement;
    row.focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await userEvent.click(await body.findByRole("menuitem", { name: "Uninstall…" }));
    const confirm = await layerShown("alertdialog");
    await expect(confirm.getByText("Sentinel uninstall confirmation.")).toBeVisible();
    await expect(sent).toEqual([]);
    await userEvent.click(confirm.getByRole("button", { name: "Uninstall" }));
    await waitFor(() => expect(sent).toEqual([{}]));
    await waitFor(() => expect(body.queryByRole("alertdialog")).toBeNull());
    const uninstalled = within(canvas.getByRole("list", { name: "Uninstalled apps" }));
    const moved = uninstalled.getAllByRole("link")[0] as HTMLElement;
    await expect(moved).toHaveTextContent("Sentinel app 1");
    await waitFor(() => expect(moved).toHaveFocus());
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    // The menu opened on the uninstalled row, not the first one closing as it opens.
    await waitFor(() => expect(body.getAllByRole("menu")).toHaveLength(1));
    const menu = within(body.getByRole("menu"));
    await waitFor(() => expect(menu.getByRole("menuitem", { name: "Open" })).toBeVisible());
    await expect(menu.queryByRole("menuitem", { name: "Uninstall…" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("menu")).toBeNull());
  },
};

/**
 * Rotating the client secret asks first, since the old one stops at once; the new one shows once,
 * in a dialog over the page, which moves nothing on it (final review S9); Done gives focus back.
 */
export const RotateClientSecret: Story = {
  render: () => <AppPage installationId={id(1)} />,
  beforeEach: api([
    [
      /PATCH \/api\/v1\/installations\/[^/]+$/,
      () => json(200, { ...app(1), client_secret: "appsecret_rotated" }),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("Not used yet")).toBeVisible();
    const page = canvas.getByRole("button", { name: "Rotate signing secret" });
    const was = page.getBoundingClientRect();
    await userEvent.click(canvas.getByRole("button", { name: "Rotate client secret" }));
    const confirm = await layerShown("alertdialog");
    await expect(
      confirm.getByText("Issue a new client secret for Sentinel app 1. The old one stops at once."),
    ).toBeVisible();
    await userEvent.click(confirm.getByRole("button", { name: "Rotate" }));
    await waitFor(() => expect(sent).toEqual([{ rotate_client_secret: true }]));
    const secret = await layerShown("dialog", "The new secret");
    await expect(secret.getByText("appsecret_rotated")).toBeVisible();
    await expect(page.getBoundingClientRect()).toEqual(was);
    await userEvent.click(secret.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Rotate client secret" })).toHaveFocus(),
    );
  },
};

/** An app described by the form, as Linear creates one: Review shows the same consent. */
export const InstallByForm: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Install app", expanded: false }));
    await userEvent.click(
      within(document.body).getByRole("button", { name: "Describe it by hand" }),
    );
    const form = within(within(document.body).getByRole("form", { name: "Describe an app" }));
    await userEvent.type(form.getByLabelText("Name"), "Expense sync");
    await expect(form.getByLabelText("Slug")).toHaveValue("expense-sync");
    await userEvent.type(form.getByLabelText("Purpose 1"), "Find the requests it filed.");
    await userEvent.click(form.getByRole("button", { name: "Add a host" }));
    await userEvent.type(form.getByLabelText("Host"), "expenses.example");
    await userEvent.type(
      form.getByLabelText("Purpose 1", { selector: "[id*=hosts]" }),
      "Its receiver.",
    );
    await userEvent.click(form.getByRole("button", { name: "Review" }));
    const consent = within(
      await within(document.body).findByRole("form", { name: "Install Expense sync" }),
    );
    await expect(consent.getByText("Find the requests it filed.")).toBeVisible();
    await expect(consent.getByText("expenses.example")).toBeVisible();
  },
};

/** Install app, then Describe it by hand: the form to describe an app. */
async function describing(
  canvas: ReturnType<typeof within>,
  userEvent: { click: (element: Element) => Promise<void> },
) {
  await openPaste(canvas, userEvent);
  await userEvent.click(within(document.body).getByRole("button", { name: "Describe it by hand" }));
  return within(within(document.body).getByRole("form", { name: "Describe an app" }));
}

/** A key that is not JSON is said at the key on Review, and clears as the key is edited (W7). */
export const AKeyProblemClearsWhenEdited: Story = {
  play: async ({ canvas, userEvent }) => {
    const form = await describing(canvas, userEvent);
    await userEvent.type(form.getByLabelText("Name"), "Expense sync");
    const key = form.getByLabelText("Public key");
    await userEvent.type(key, "not a key");
    await userEvent.click(form.getByRole("button", { name: "Review" }));
    await waitFor(() => expect(key).toHaveAttribute("aria-invalid", "true"));
    await userEvent.type(key, "!");
    await waitFor(() => expect(key).not.toHaveAttribute("aria-invalid"));
    await expect(sent).toEqual([]);
  },
};

/**
 * A described app the install refuses at its manifest goes back to its fields, what was typed
 * kept: "There is a problem" takes focus, and each problem is at its field and in the summary,
 * a link to it (IN-5, FM-1).
 */
export const ADescribedAppRefusedReturnsToItsFields: Story = {
  play: async ({ canvas, userEvent }) => {
    const form = await describing(canvas, userEvent);
    await userEvent.type(form.getByLabelText("Purpose 1"), "Find the requests it filed.");
    await userEvent.click(form.getByRole("button", { name: "Review" }));
    await userEvent.click(await within(document.body).findByRole("button", { name: "Install" }));
    const again = within(
      await within(document.body).findByRole("form", { name: "Describe an app" }),
    );
    const alert = await again.findByRole("alert");
    await expect(within(alert).getByRole("heading", { name: "There is a problem" })).toBeVisible();
    await waitFor(() => expect(alert.parentElement).toHaveFocus());
    const name = again.getByLabelText("Name");
    await expect(name).toHaveAccessibleDescription("Enter the app's name.");
    await expect(within(alert).getByRole("link", { name: "Enter the app's name." })).toBeVisible();
    await expect(again.getByLabelText("Purpose 1")).toHaveValue("Find the requests it filed.");
    await userEvent.click(within(alert).getByRole("link", { name: "Enter the app's name." }));
    await expect(name).toHaveFocus();
    await expect(sent).toEqual([]);
  },
};

/** Install answering 400 with `issues`, each at a part of the manifest. */
const installRefused = (issues: { path: string[]; message: string }[]) =>
  api([
    [
      /POST \/api\/v1\/installations$/,
      () => json(400, failure("invalid", "The request is not valid.", { issues })),
    ],
  ]);

/** An app described by hand, reviewed and installed: the alert its refusal opens. */
async function installDescribed(
  canvas: ReturnType<typeof within>,
  userEvent: {
    click: (element: Element) => Promise<void>;
    type: (element: Element, text: string) => Promise<void>;
  },
) {
  const form = await describing(canvas, userEvent);
  await userEvent.type(form.getByLabelText("Name"), "Expense sync");
  await userEvent.type(form.getByLabelText("Purpose 1"), "Find the requests it filed.");
  await userEvent.click(form.getByRole("button", { name: "Review" }));
  await userEvent.click(await within(document.body).findByRole("button", { name: "Install" }));
  return within(document.body).findByRole("alert");
}

/** A problem at the manifest's API version, which no field shows. */
const apiVersionOld = {
  path: ["manifest", "api_version"],
  message: "Sentinel the API version is old.",
};

/**
 * A refusal at a part of the manifest no field shows, its API version, is said in the summary
 * beside the problems at fields, unlinked, never dropped (D-7).
 */
export const AProblemNoFieldShowsIsInTheSummary: Story = {
  beforeEach: installRefused([
    { path: ["manifest", "slug"], message: "Sentinel the slug is taken." },
    apiVersionOld,
  ]),
  play: async ({ canvas, userEvent }) => {
    const alert = await installDescribed(canvas, userEvent);
    await expect(
      await within(alert).findByRole("link", { name: "Sentinel the slug is taken." }),
    ).toBeVisible();
    await expect(within(alert).getByText("Sentinel the API version is old.")).toBeVisible();
    await expect(within(alert).queryByRole("link", { name: /API version/ })).toBeNull();
  },
};

/**
 * A refusal only at parts no field shows says those parts alone, never the general sentence
 * beside them (D-7).
 */
export const OnlyAProblemNoFieldShowsIsSaidAlone: Story = {
  beforeEach: installRefused([apiVersionOld]),
  play: async ({ canvas, userEvent }) => {
    const alert = await installDescribed(canvas, userEvent);
    await expect(await within(alert).findByText("Sentinel the API version is old.")).toBeVisible();
    await expect(within(alert).queryByText("The request is not valid.")).toBeNull();
  },
};

/**
 * A refusal shown at Describe goes when the person turns to Paste: describing again starts
 * afresh, with no problem shown and nothing focused for one.
 */
export const ARefusalGoesWithPaste: Story = {
  play: async ({ canvas, userEvent }) => {
    const form = await describing(canvas, userEvent);
    await userEvent.click(form.getByRole("button", { name: "Review" }));
    await userEvent.click(await within(document.body).findByRole("button", { name: "Install" }));
    const body = within(document.body);
    await body.findByRole("heading", { name: "There is a problem" });
    await userEvent.click(body.getByRole("button", { name: "Paste a manifest instead" }));
    await userEvent.click(body.getByRole("button", { name: "Describe it by hand" }));
    const again = within(body.getByRole("form", { name: "Describe an app" }));
    await expect(again.queryByRole("heading", { name: "There is a problem" })).toBeNull();
    await expect(again.getByLabelText("Name")).not.toHaveAttribute("aria-invalid");
    await expect(sent).toEqual([]);
  },
};

/** A project problem at Consent clears as a project is ticked (D-7). */
export const AProjectProblemClearsAsOneIsTicked: Story = {
  parameters: {
    queries: [
      ...queries(apps).slice(0, 1),
      [
        projectList.queryKey,
        {
          items: [
            purchasing(),
            { ...purchasing(), id: id(900), name: "Facilities", slug: "facilities" },
          ],
          next_cursor: null,
        },
      ],
      ...queries(apps).slice(2),
    ],
  },
  play: async ({ canvas, userEvent }) => {
    await reviewManifest(canvas, userEvent);
    const consent = within(
      await within(document.body).findByRole("form", { name: "Install Expense sync" }),
    );
    await userEvent.click(consent.getByRole("button", { name: "Install" }));
    const projects = consent.getByRole("group", { name: "In these projects" });
    await waitFor(() => expect(projects).toHaveAccessibleDescription(/./));
    await userEvent.click(consent.getByRole("checkbox", { name: "Facilities" }));
    await waitFor(() => expect(projects).toHaveAccessibleDescription(""));
  },
};

/** Each row keeps the row standard at 1440 and 390 (VS-1, VS-2). */
const rowStandard = rowStandardStories("Installed apps", { lines: "two" });
export const RowStandardWide: Story = rowStandard.wide;
export const RowStandardPhone: Story = rowStandard.phone;
