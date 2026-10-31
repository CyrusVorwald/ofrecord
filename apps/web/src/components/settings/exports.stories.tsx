import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { type ExportRow, exportList } from "@/lib/tables";
import { json } from "@/testing/fixtures";
import { rowStandardStories } from "@/testing/rows";
import {
  administrator,
  directoryQuery,
  mockApi,
  page,
  people,
  withShell,
  withToaster,
} from "@/testing/stories";
import { ExportsPage } from "./exports";

const exported = (n: number, over: Partial<ExportRow> = {}): ExportRow => ({
  id: `0190a000-0000-7000-8000-00000000050${n}`,
  kind: "organization",
  filters: { include_file_content: true },
  status: "ready",
  failure_reason: null,
  as_of: "2026-10-21T12:00:00.000Z",
  counts: { cases: 42, packages: 2, members: 9, audit_events: 1204 },
  left_out: [],
  size_bytes: 4_404_019,
  sha256: "9f2c4e1ab3d7".padEnd(64, "0"),
  ready_at: "2026-10-21T12:03:00.000Z",
  expires_at: "2026-10-28T12:03:00.000Z",
  requested_by_actor_id: people.ada.id,
  filename: null,
  created_at: "2026-10-21T12:00:00.000Z",
  ...over,
});
const auditor = () => {
  const s = administrator();
  return {
    ...s,
    permissions: {
      ...s.permissions,
      organization: [...s.permissions.organization, "org.audit.read"],
    },
  };
};
let asked: Record<string, unknown>[] = [];
let downloads = 0;

const meta = {
  title: "Settings/Exports",
  component: ExportsPage,
  parameters: {
    layout: "fullscreen",
    queries: [
      [
        exportList.queryKey,
        page([
          exported(3, {
            kind: "audit_log",
            filters: { kind: "role.granted" },
            status: "building",
            sha256: null,
            size_bytes: null,
            ready_at: null,
            expires_at: null,
            counts: { events: 31 },
          }),
          exported(2, {
            requested_by_actor_id: people.rowan.id,
            filename: null,
            left_out: [
              {
                what: "The cases of Finance office",
                why: "You may not read every case of this project, generate its audit packages, or export from it.",
              },
            ],
          }),
          exported(1),
        ]),
      ],
      directoryQuery,
      [keys.session(), auditor()],
    ],
  },
  beforeEach: () => {
    asked = [];
    downloads = 0;
    mockApi([
      [
        /POST \/api\/v1\/exports\/organization/,
        (_r, body) => {
          asked.push(body as Record<string, unknown>);
          return json(202, exported(4, { status: "building" }));
        },
      ],
      [
        /POST \/api\/v1\/exports\/[^/]+\/download/,
        () => {
          downloads += 1;
          return json(200, {
            download_url: "#downloaded",
            download_url_expires_at: "2026-10-21T12:08:00.000Z",
          });
        },
      ],
      [/GET \/api\/v1\/exports/, () => json(200, page([exported(1)]))],
    ]);
  },
  decorators: [withShell, withToaster],
} satisfies Meta<typeof ExportsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Each export: what it holds, who asked and when, where it stands, its SHA-256, and what it left
 * out; Download only on the reader's own ready one.
 */
export const List: Story = {
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Exports" }));
    await expect(list.getByText("Audit log: Roles granted")).toBeVisible();
    await expect(
      list.getAllByText(/Being built\. You are emailed when it is ready\./),
    ).toHaveLength(1);
    await expect(
      list.getAllByText(/Ready, 4\.2 MB\. Available until 28 October 2026\./),
    ).toHaveLength(2);
    await expect(list.getByText(/The cases of Finance office left out\./)).toBeVisible();
    await expect(list.getAllByRole("button", { name: "Download" })).toHaveLength(1);
    await expect(list.getAllByText(/42 cases in 2 audit packages/)).toHaveLength(2);
  },
};

/**
 * Export organization asks first in a dialog saying what goes in, with the files cited as
 * evidence, then sends it once.
 */
export const ExportOrganization: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Export organization" }));
    const dialog = within(
      await within(document.body).findByRole("dialog", { name: "Export the organization" }),
    );
    await expect(
      dialog.getByText(/^Each project whose every case you can read goes in/),
    ).toBeInTheDocument();
    await userEvent.click(
      dialog.getByRole("checkbox", { name: /Include the files cited as evidence/ }),
    );
    await userEvent.click(dialog.getByRole("button", { name: "Export" }));
    await waitFor(() => expect(asked).toEqual([{ include_file_content: false }]));
    await waitFor(() =>
      expect(
        within(document.body).getByText(
          "Exporting the organization. You are emailed when it is ready.",
        ),
      ).toBeVisible(),
    );
  },
};

/** Download asks the server, which records it, for a link valid five minutes. */
export const Download: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Download" }));
    await waitFor(() => expect(downloads).toBe(1));
  },
};

/**
 * A list's export reads as its list and its rows in its own noun, never as an audit log (second
 * review S2): an administrator sees what left the organization by name.
 */
export const AListsExport: Story = {
  name: "A list's export",
  parameters: {
    queries: [
      [
        exportList.queryKey,
        page([
          exported(6, {
            kind: "record_list",
            filters: {
              list_name: "Active vendors",
              object_plural: "Parties",
              noun: { one: "party", many: "parties" },
            },
            counts: { records: 8_000 },
            filename: "purchasing-active-vendors-2026-10-21.csv",
          }),
          exported(5, {
            kind: "case_list",
            requested_by_actor_id: people.rowan.id,
            filters: { list_name: "Overdue", noun: { one: "case", many: "cases" } },
            counts: { cases: 12_340 },
            filename: "purchasing-overdue-2026-10-21.csv",
          }),
        ]),
      ],
      directoryQuery,
      [keys.session(), auditor()],
    ],
  },
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Exports" }));
    await expect(list.getByText("Case list: Overdue")).toBeVisible();
    await expect(list.getByText(/12,340 cases/)).toBeVisible();
    await expect(list.getByText("Parties: Active vendors")).toBeVisible();
    await expect(list.getByText(/8,000 parties/)).toBeVisible();
    await expect(list.queryByText(/Audit log/)).toBeNull();
  },
};

/** Each row keeps the row standard at 1440 and 390 (VS-1, VS-2). */
const rowStandard = rowStandardStories("Exports", { lines: "two" });
export const RowStandardWide: Story = rowStandard.wide;
export const RowStandardPhone: Story = rowStandard.phone;
