import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { packageList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  CASE_ID,
  caseQueries,
  mockApi,
  offline,
  PROJECT_ID,
  people,
  session,
  storyCase,
} from "@/testing/stories";
import { AuditPackages } from "./audit-packages";

type Row = Output<"list-audit-packages">["items"][number];

const HASH = "9f2c4e1a7b3d5f60812a4c6e8b0d2f4a6c8e0b2d4f6a8c0e2b4d6f8a0c2e4b6d";

const pack = (n: number, fields: Partial<Row> = {}): Row => ({
  id: `0190a000-0000-7000-8000-0000000a000${n}`,
  project_id: PROJECT_ID,
  case_id: CASE_ID,
  as_of: `2026-09-2${n}T14:05:0${n}.000Z`,
  formats: ["json", "pdf", "csv"],
  status: "ready",
  failure_reason: null,
  file_id: `0190a000-0000-7000-8000-0000000af00${n}`,
  package_hash: HASH,
  manifest_hash: HASH,
  generator_version: "1",
  generated_at: `2026-09-2${n}T14:05:30.000Z`,
  generated_by_actor_id: people.ada.id,
  created_at: `2026-09-2${n}T14:05:00.000Z`,
  updated_at: `2026-09-2${n}T14:05:30.000Z`,
  ...fields,
});
const queued = (n: number) =>
  pack(n, { status: "queued", file_id: null, package_hash: null, generated_at: null });
const failed = (n: number) =>
  pack(n, {
    status: "failed",
    file_id: null,
    package_hash: null,
    generated_at: null,
    failure_reason: "Sentinel the package could not be generated.",
  });

const listKey = packageList(PROJECT_ID, CASE_ID).queryKey;
const page = (items: Row[], next_cursor: string | null = null) => ({ items, next_cursor });

/** The reads the section needs, with a reader who may generate a package unless `may` is false. */
const seeded = (items: Row[] | null, may = true, next: string | null = null) => {
  const reader = session();
  return [
    ...caseQueries(),
    [
      keys.session(),
      may
        ? {
            ...reader,
            permissions: {
              organization: [],
              projects: { [PROJECT_ID]: ["project.read", "project.audit_package.generate"] },
            },
          }
        : reader,
    ],
    ...(items ? [[listKey, page(items, next)] as const] : []),
  ] as const;
};

const meta = {
  title: "Case/Audit package",
  component: AuditPackages,
  parameters: { queries: seeded([]) },
  args: { detail: storyCase() },
  decorators: [
    (Story) => (
      <div className="max-w-3xl p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AuditPackages>;
export default meta;
type Story = StoryObj<typeof meta>;

/** None yet: what a package is, and the one way to ask for it. */
export const NoneYet: Story = {
  name: "None yet",
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 3, name: "Audit package" })).toBeVisible();
    await expect(
      canvas.getByText(
        "A PDF of the case for an auditor, with JSON and CSV files. Each package shows the case as of when it was generated.",
      ),
    ).toBeVisible();
    await expect(
      canvas.getByText("No audit package has been generated for this case."),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Generate audit package" })).toBeEnabled();
  },
};

let release = () => {};
/** Pressed: the button is busy and cannot be pressed again while the request is out, then the queued row shows. */
export const Generating: Story = {
  beforeEach: () => {
    let asked = false;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return mockApi([
      [
        /POST .*\/cases\/.*\/audit-packages$/,
        async (request) => {
          asked = true;
          await gate;
          return request.headers.get("idempotency-key")
            ? json(202, queued(9))
            : json(400, failure("invalid", "Sentinel no key."));
        },
      ],
      [/GET .*\/audit-packages\?/, () => json(200, page(asked ? [queued(9)] : []))],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Generate audit package" }));
    const button = await canvas.findByRole("button", { name: "Sending" });
    await expect(button).toHaveAttribute("aria-busy", "true");
    await expect(button).toHaveAttribute("aria-disabled", "true");
    release();
    await expect(await canvas.findByText("Generating")).toBeVisible();
    await expect(canvas.getByRole("status")).toHaveTextContent("Generating the audit package.");
    await expect(canvas.getByRole("button", { name: "Generate audit package" })).toBeEnabled();
  },
};

/** A package asked for here that fails is announced with the server's reason. */
export const GenerationFailed: Story = {
  name: "Generation failed",
  beforeEach: () => {
    let asked = false;
    return mockApi([
      [
        /POST .*\/cases\/.*\/audit-packages$/,
        () => {
          asked = true;
          return json(202, queued(9));
        },
      ],
      [/GET .*\/audit-packages\?/, () => json(200, page(asked ? [failed(9)] : []))],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Generate audit package" }));
    await waitFor(() =>
      expect(canvas.getByRole("status")).toHaveTextContent(
        "Sentinel the package could not be generated.",
      ),
    );
  },
};

/** The idempotency keys the retried story's generate requests carried. */
const sent: (string | null)[] = [];

/** A press whose answer is lost is sent once more with the same key, so the server makes one package. */
export const GenerateRetried: Story = {
  name: "Generate retried",
  beforeEach: () => {
    sent.length = 0;
    return mockApi([
      [
        /POST .*\/cases\/.*\/audit-packages$/,
        (request) => {
          sent.push(request.headers.get("idempotency-key"));
          return sent.length === 1
            ? json(503, failure("unavailable", "Sentinel the server is busy."))
            : json(202, queued(9));
        },
      ],
      [/GET .*\/audit-packages\?/, () => json(200, page(sent.length > 1 ? [queued(9)] : []))],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Generate audit package" }));
    await expect(await canvas.findByText("Generating", {}, { timeout: 4000 })).toBeVisible();
    await expect(sent).toHaveLength(2);
    await expect(sent[0]).toBeTruthy();
    await expect(sent[1]).toBe(sent[0]);
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/** Queued: a spinner and the word, who started it, the as-of time, and that the reader may leave. */
export const Queued: Story = {
  parameters: { queries: seeded([queued(8)]) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Generating")).toBeVisible();
    await expect(canvas.getByText("28 September 2026, 14:05:08 UTC")).toBeVisible();
    await expect(canvas.getByText("Started by Ada Approver")).toBeVisible();
    await expect(
      canvas.getByText("You can leave this page. The package will be here when it is ready."),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /Download/ })).toBeNull();
    // Nothing this reader asked for here, so nothing is announced.
    await expect(canvas.getByRole("status")).toBeEmptyDOMElement();
  },
};

/** Ready: Download, named by its as-of time, and the package hash on one line to compare with the PDF. */
export const Ready: Story = {
  parameters: { queries: seeded([pack(8)]) },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", {
        name: "Download the package as of 28 September 2026, 14:05:08 UTC",
      }),
    ).toBeEnabled();
    await expect(canvas.queryByText(/You can leave this page/)).toBeNull();
    await expect(canvas.getByText("Package hash", { exact: true })).toBeVisible();
    const hash = canvas.getByText(HASH);
    await expect(getComputedStyle(hash).userSelect).toBe("all");
    await expect(getComputedStyle(hash).whiteSpace).toBe("nowrap");
    await expect(getComputedStyle(hash).textOverflow).toBe("ellipsis");
  },
};

/** Failed: the server's reason, in place. */
export const Failed: Story = {
  parameters: { queries: seeded([failed(8)]) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Failed")).toBeVisible();
    await expect(canvas.getByText("Sentinel the package could not be generated.")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /Download/ })).toBeNull();
  },
};

/**
 * Several: the latest shows, and the earlier ones fold behind one control that counts them; opened,
 * they follow in the server's order, each in its own state and each Download named by its time.
 */
export const Several: Story = {
  parameters: { queries: seeded([queued(8), pack(7), failed(6), pack(5)]) },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getAllByRole("listitem")).toHaveLength(1);
    const earlier = canvas.getByRole("button", { name: "3 earlier packages" });
    await expect(earlier).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(earlier);
    const rows = canvas.getAllByRole("listitem");
    await expect(rows.map((row) => row.querySelector("time")?.textContent)).toEqual([
      "28 September 2026, 14:05:08 UTC",
      "27 September 2026, 14:05:07 UTC",
      "26 September 2026, 14:05:06 UTC",
      "25 September 2026, 14:05:05 UTC",
    ]);
    await expect(
      canvas.getAllByRole("button", { name: /^Download/ }).map((b) => b.getAttribute("aria-label")),
    ).toEqual([
      "Download the package as of 27 September 2026, 14:05:07 UTC",
      "Download the package as of 25 September 2026, 14:05:05 UTC",
    ]);
  },
};

/** A reader who may not generate one sees the packages and downloads them, with no Generate. */
export const WithoutThePermission: Story = {
  name: "Without the permission",
  parameters: { queries: seeded([pack(8)], false) },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button", { name: /Generate/ })).toBeNull();
    await expect(canvas.getByRole("button", { name: /^Download/ })).toBeEnabled();
  },
};

/** A reader who may not generate one, on a case with none, is shown nothing once the list answers. */
export const NoneWithoutThePermission: Story = {
  name: "None, without the permission",
  parameters: { queries: seeded([], false) },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("section")).toBeNull();
  },
};

/** While the list is read, the section and its heading show to a reader who may not generate one. */
export const LoadingWithoutThePermission: Story = {
  name: "Loading, without the permission",
  parameters: { queries: seeded(null, false) },
  beforeEach: () => mockApi([[/GET .*\/audit-packages\?/, () => new Promise<Response>(() => {})]]),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 3, name: "Audit package" })).toBeVisible();
    await expect(canvas.getByText("Loading")).toBeVisible();
  },
};

/** A case with more than 200 packages says the list shows the latest 200; one earlier is one. */
export const MoreThanTheList: Story = {
  name: "More than the list shows",
  parameters: { queries: seeded([pack(8), pack(7)], true, "cursor") },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Showing the latest 200 packages.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "1 earlier package" })).toBeVisible();
  },
};

/** A download reads a fresh link at each press; one that fails says so in its row. */
export const DownloadFails: Story = {
  name: "Download fails",
  parameters: { queries: seeded([pack(8), pack(7)]) },
  beforeEach: () =>
    mockApi([
      [
        /GET .*\/audit-packages\/0190a000-0000-7000-8000-0000000a0008$/,
        () => json(404, failure("not_found", "Sentinel that audit package was not found.")),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const [newest] = canvas.getAllByRole("button", { name: /^Download/ });
    await userEvent.click(newest as HTMLElement);
    const alert = await canvas.findByRole("alert");
    await waitFor(() =>
      expect(within(alert).getByText("Sentinel that audit package was not found.")).toBeVisible(),
    );
    await expect(canvas.getAllByRole("listitem")[0]).toContainElement(alert);
  },
};

/** A generate the server refuses says so under the button. */
export const GenerateFails: Story = {
  name: "Generate fails",
  beforeEach: () =>
    mockApi([
      [
        /POST .*\/audit-packages$/,
        () => json(403, failure("not_permitted", "Sentinel you may not generate a package.")),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Generate audit package" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Sentinel you may not generate a package.",
    );
  },
};

/** Offline, Generate is disabled and says why; the list stays. */
export const Offline: Story = {
  parameters: { queries: seeded([pack(8)]) },
  beforeEach: offline,
  play: async ({ canvas }) => {
    const button = canvas.getByRole("button", { name: "Generate audit package" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAccessibleDescription(
      "You are offline. Generating a package needs a connection.",
    );
    await expect(canvas.getByRole("button", { name: /^Download/ })).toBeVisible();
  },
};
