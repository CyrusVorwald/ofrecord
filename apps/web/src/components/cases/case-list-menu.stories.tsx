import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { failure, json, PROJECT_ID } from "@/testing/fixtures";
import {
  caseQueries,
  generator,
  mockApi,
  nonExporter,
  offline,
  pack,
  type Route,
  withToaster,
} from "@/testing/stories";
import { CaseListMenu } from "./case-list-menu";

const body = within(document.body);
const exported = /POST .*\/projects\/[^/]+\/case-export$/;
const asked = /POST .*\/projects\/[^/]+\/audit-packages$/;
const read = /GET .*\/audit-packages\/[^/?]+$/;
const several = (fields: Parameters<typeof pack>[1] = {}) => pack(7, { case_id: null, ...fields });

let sent: Record<string, unknown> | undefined;

const meta = {
  // Also run at full motion, the layers' enter and exit with it (vitest.config.ts, "motion stories").
  tags: ["motion"],
  title: "Cases/List menu",
  component: CaseListMenu,
  args: {
    projectId: PROJECT_ID,
    input: {
      project_id: PROJECT_ID,
      overdue: "true",
      sort: "due",
      direction: "asc",
      group: "none",
      limit: 50,
    },
    listName: "Overdue",
    packageFilter: { overdue: "true" },
    asOf: undefined,
    onAsOf: fn(),
  },
  parameters: { queries: [...caseQueries(), [keys.session(), generator()]] },
  decorators: [
    (Story) => (
      <div className="flex justify-end p-4">
        <Story />
      </div>
    ),
    withToaster,
  ],
} satisfies Meta<typeof CaseListMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

const openMenu = async (userEvent: { click: (e: Element) => Promise<void> }) => {
  await userEvent.click(body.getByRole("button", { name: "Case list actions" }));
  return within(await body.findByRole("menu"));
};

/** The list's acts behind one "…": Export CSV, the audit package, and the list as of a date. */
export const Open: Story = {
  play: async ({ userEvent }) => {
    const menu = await openMenu(userEvent);
    await expect(menu.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "Export CSV",
      "Audit package for these cases",
      "See this list as of a date…",
    ]);
  },
};

/** A reader who may not generate a package is not offered one. */
export const NotPermitted: Story = {
  name: "Not permitted",
  parameters: { queries: caseQueries() },
  play: async ({ userEvent }) => {
    const menu = await openMenu(userEvent);
    await expect(menu.queryByRole("menuitem", { name: /Audit package/ })).toBeNull();
  },
};

/** A reader whose role an administrator kept from exporting is offered no Export CSV (owner, 27 October). */
export const NoExport: Story = {
  name: "No export for a role without it",
  parameters: { queries: [...caseQueries(), [keys.session(), nonExporter()]] },
  play: async ({ userEvent }) => {
    const menu = await openMenu(userEvent);
    await expect(menu.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "See this list as of a date…",
    ]);
  },
};

/**
 * Export CSV sends the list's own read, less its paging, with the View's name, then saves the file
 * the server made and says how many it held; the menu closes.
 */
export const Export: Story = {
  beforeEach: () => {
    sent = undefined;
    return mockApi([
      [
        exported,
        (_, given) => {
          sent = given as Record<string, unknown>;
          return json(200, {
            delivery: "file",
            filename: "purchasing-overdue-2026-10-27.csv",
            csv: "Case\r\n",
            count: 3,
            left_out: [],
          });
        },
      ],
    ]);
  },
  play: async ({ userEvent }) => {
    const menu = await openMenu(userEvent);
    await userEvent.click(menu.getByRole("menuitem", { name: "Export CSV" }));
    await expect(await body.findByText("Exported 3 cases")).toBeVisible();
    // The project is the address's; the body is the rest of the list's read.
    await expect(sent).toEqual({
      overdue: "true",
      sort: "due",
      direction: "asc",
      group: "none",
      list_name: "Overdue",
    });
    await waitFor(() => expect(body.queryByRole("menu")).toBeNull());
  },
};

/** A list past the ceiling: the server's sentence under the item, the menu still open on it. */
export const TooLarge: Story = {
  name: "Too large",
  beforeEach: () =>
    mockApi([
      [
        exported,
        () =>
          json(422, failure("export-too-large", "Sentinel an export holds at most 100,000 cases.")),
      ],
    ]),
  play: async ({ userEvent }) => {
    const menu = await openMenu(userEvent);
    await userEvent.click(menu.getByRole("menuitem", { name: "Export CSV" }));
    await expect(
      await menu.findByText("Sentinel an export holds at most 100,000 cases."),
    ).toBeInTheDocument();
    await expect(body.getByRole("menu")).toBeInTheDocument();
  },
};

/** Opens the menu and presses Export CSV. */
const exportFromMenu = async (userEvent: { click: (e: Element) => Promise<void> }) => {
  const menu = await openMenu(userEvent);
  await userEvent.click(menu.getByRole("menuitem", { name: "Export CSV" }));
};

const building = {
  id: "0190a000-0000-7000-8000-0000000e0001",
  kind: "case_list",
  filters: { list_name: "Overdue", noun: { one: "case", many: "cases" } },
  status: "building",
  failure_reason: null,
  as_of: "2026-10-27T12:00:00.000Z",
  counts: { cases: 12340 },
  left_out: [],
  size_bytes: null,
  sha256: null,
  ready_at: null,
  expires_at: null,
  requested_by_actor_id: "0190a000-0000-7000-8000-000000000001",
  created_at: "2026-10-27T12:00:00.000Z",
  filename: "purchasing-overdue-2026-10-27.csv",
};
const readExport = /GET .*\/exports\/[^/?]+$/;
/** The export's answer for a list too long to answer at once. */
const backgroundAnswer: Route = [
  exported,
  () => json(200, { delivery: "background", export: building, count: 12340 }),
];

/**
 * A list longer than the server answers at once: an export built in the background, followed in a
 * toast, "Exporting 12,340 cases…", then "Export ready" with Download, never saved by itself.
 */
export const Background: Story = {
  beforeEach: () =>
    mockApi([
      backgroundAnswer,
      [
        readExport,
        () =>
          json(200, {
            ...building,
            status: "ready",
            ready_at: "2026-10-27T12:05:00.000Z",
            expires_at: "2026-11-03T12:05:00.000Z",
            sha256: "a".repeat(64),
            size_bytes: 1024,
          }),
      ],
    ]),
  play: async ({ userEvent }) => {
    await exportFromMenu(userEvent);
    // The list as it stood when it was built, the instant it was made ready (re-check R3-S2).
    await expect(
      await body.findByText(/^Export ready · Overdue, 12,340 cases · as it stood at \d\d:\d\d$/),
    ).toBeVisible();
    await expect(body.getByRole("button", { name: "Download" })).toBeVisible();
  },
};

/** While building: the toast says how many it is exporting. */
export const Building: Story = {
  beforeEach: () => mockApi([backgroundAnswer, [readExport, () => json(200, building)]]),
  play: async ({ userEvent }) => {
    await exportFromMenu(userEvent);
    await expect(await body.findByText("Exporting 12,340 cases…")).toBeVisible();
  },
};

/**
 * The toast ends with the server's sentence when the export is no longer the reader's, never
 * "Exporting…" for half an hour (second review N2).
 */
/** `n` cases picked, by id. */
const pickedIds = (n: number) =>
  Array.from({ length: n }, (_, i) => `0190a000-0000-7000-8000-${String(i).padStart(12, "0")}`);

export const NoLongerTheirs: Story = {
  name: "No longer theirs",
  beforeEach: () =>
    mockApi([
      backgroundAnswer,
      [
        readExport,
        () =>
          json(
            404,
            failure(
              "not_found",
              "You no longer read or may export everything this export holds, so it is no longer yours to download.",
            ),
          ),
      ],
    ]),
  play: async ({ userEvent }) => {
    await exportFromMenu(userEvent);
    await expect(
      await body.findByText(
        "You no longer read or may export everything this export holds, so it is no longer yours to download.",
      ),
    ).toBeVisible();
    await expect(body.queryByText("Exporting 12,340 cases…")).toBeNull();
  },
};

/** A selection past the threshold says, under its item, that it is built in the background. */
export const PickedPastThreshold: Story = {
  name: "Picked past the threshold",
  args: {
    picked: pickedIds(2001),
  },
  play: async ({ userEvent }) => {
    const menu = await openMenu(userEvent);
    const item = menu.getByRole("menuitem", { name: /Export 2,001 cases as CSV/ });
    await expect(item).toHaveTextContent(
      "More than 2,000 cases are built in the background; you are told when the file is ready.",
    );
  },
};

/** Past 50,000 picked, the item says the contract's own sentence before any press (re-check R3-N2). */
export const PickedPastLimit: Story = {
  name: "Picked past the limit",
  args: {
    picked: pickedIds(50_001),
  },
  play: async ({ userEvent }) => {
    const menu = await openMenu(userEvent);
    const item = menu.getByRole("menuitem", { name: /Export 50,001 cases as CSV/ });
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toHaveTextContent(
      "Pick at most 50,000 cases to export, or export the whole list.",
    );
  },
};

/** Cases picked in the list are what Export CSV exports, named in its label, as Linear's is. */
export const Picked: Story = {
  args: {
    picked: ["0190a000-0000-7000-8000-0000000c0001", "0190a000-0000-7000-8000-0000000c0002"],
  },
  beforeEach: () => {
    sent = undefined;
    return mockApi([
      [
        exported,
        (_, given) => {
          sent = given as Record<string, unknown>;
          return json(200, {
            delivery: "file",
            filename: "x.csv",
            csv: "Case\r\n",
            count: 2,
            left_out: [],
          });
        },
      ],
    ]);
  },
  play: async ({ userEvent }) => {
    const menu = await openMenu(userEvent);
    await userEvent.click(menu.getByRole("menuitem", { name: "Export 2 cases as CSV" }));
    await expect(await body.findByText("Exported 2 cases")).toBeVisible();
    await expect(sent).toMatchObject({
      case_ids: ["0190a000-0000-7000-8000-0000000c0001", "0190a000-0000-7000-8000-0000000c0002"],
    });
  },
};

/** Past 100 cases the audit package is disabled, still focusable, with the limit (review N5). */
export const PackageTooLarge: Story = {
  name: "Package past its limit",
  args: { total: 140 },
  play: async ({ userEvent }) => {
    const menu = await openMenu(userEvent);
    const item = menu.getByRole("menuitem", { name: /^Audit package for these cases/ });
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toHaveTextContent("A package covers at most 100 cases.");
  },
};

/** Escape closes the menu while an export is out; its answer then comes as a toast (review N2). */
export const EscapeWhileExporting: Story = {
  name: "Escape while exporting",
  beforeEach: () =>
    mockApi([
      [
        exported,
        async () => {
          await new Promise((done) => setTimeout(done, 300));
          return json(422, failure("export-too-large", "Sentinel too many cases."));
        },
      ],
    ]),
  play: async ({ userEvent }) => {
    const menu = await openMenu(userEvent);
    await userEvent.click(menu.getByRole("menuitem", { name: "Export CSV" }));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("menu")).toBeNull());
    await expect(await body.findByText("Sentinel too many cases.")).toBeVisible();
    await expect(body.getByRole("button", { name: "Case list actions" })).toHaveFocus();
  },
};

/** Offline, the acts that send are disabled with why; the list as of a date still opens. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ userEvent }) => {
    const menu = await openMenu(userEvent);
    const item = menu.getByRole("menuitem", { name: /^Export CSV/ });
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toHaveTextContent("You are offline. Changes need a connection.");
    await expect(menu.getByRole("menuitem", { name: /as of a date/ })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};

/**
 * The audit package is asked for from the menu and followed in a toast, never a block above the
 * list: building, then ready with Download.
 */
export const AuditPackage: Story = {
  name: "Audit package",
  beforeEach: () =>
    mockApi([
      [asked, () => json(202, several({ status: "queued", file_id: null, package_hash: null }))],
      [
        read,
        () =>
          json(200, {
            ...several(),
            file: null,
            download_url: null,
            download_url_expires_at: null,
            archive: null,
          }),
      ],
    ]),
  play: async ({ userEvent }) => {
    const menu = await openMenu(userEvent);
    await userEvent.click(menu.getByRole("menuitem", { name: "Audit package for these cases" }));
    await expect(await body.findByText("Audit package ready")).toBeVisible();
    await expect(body.getByRole("button", { name: "Download" })).toBeVisible();
  },
};

/** The list as of a date: a field beside the menu, which sets the instant and closes. */
export const AsOf: Story = {
  name: "As of a date",
  play: async ({ args, userEvent }) => {
    const menu = await openMenu(userEvent);
    await userEvent.click(menu.getByRole("menuitem", { name: "See this list as of a date…" }));
    const field = await body.findByLabelText("Date and time");
    await expect(field).toHaveFocus();
    await userEvent.type(field, "2026-05-03T14:05");
    await userEvent.click(body.getByRole("button", { name: "Show" }));
    // In the zone times are shown in, UTC for a story (review R2-S5).
    await expect(args.onAsOf).toHaveBeenCalledWith("2026-05-03T14:05:00.000Z");
    await waitFor(() =>
      expect(body.getByRole("button", { name: "Case list actions" })).toHaveFocus(),
    );
  },
};
