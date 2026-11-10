import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { type Delivery, deliveryList, type Webhook, webhookList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import { rowStandardStories } from "@/testing/rows";
import {
  directoryQuery,
  mockApi,
  people,
  type Route,
  recorded,
  session,
  withShell,
} from "@/testing/stories";
import { WebhookPage, WebhooksPage } from "./webhooks";

const at = "2026-10-12T09:00:00.000Z";
const id = (n: number) => `0190a000-0000-7000-8000-0000000b9${String(n).padStart(3, "0")}`;

const hook = (n: number, fields: Partial<Webhook> = {}): Webhook => ({
  id: id(n),
  url: `https://hooks.sentinel.example/${n}`,
  description: null,
  events: [],
  status: "active",
  disabled_reason: null,
  disabled_at: null,
  owner_actor_id: people.ada.id,
  installation_id: null,
  api_version: "2026-10-11",
  secret_hint: "ab12",
  previous_secret_expires_at: null,
  created_at: at,
  last_delivery: null,
  failing_since: null,
  ...fields,
});
const hooks = [
  hook(1, { description: "Sentinel description", events: ["case.ended", "case.reopened"] }),
  hook(2, { status: "disabled", disabled_reason: "failing", disabled_at: at }),
];

const attempt = (number: number, status: number | null, extra = {}) => ({
  id: id(200 + number),
  number,
  requested_by_actor_id: null,
  url: "https://hooks.sentinel.example/1",
  request_headers: { "webhook-id": id(100), "webhook-signature": "v1,sentinel…" },
  status_code: status,
  response_body: status ? "sentinel answer" : null,
  response_headers: status ? { "content-type": "text/plain" } : {},
  error: status ? null : "The receiver could not be reached.",
  duration_ms: 42,
  attempted_at: at,
  ...extra,
});
const delivery = (n: number, fields: Partial<Delivery> = {}): Delivery => ({
  id: id(100 + n),
  webhook_id: id(1),
  event_id: id(300 + n),
  event_type: "case.ended",
  status: "delivered",
  body: {
    id: id(300 + n),
    type: "case.ended",
    api_version: "2026-10-11",
    created_at: at,
    data: {},
  },
  attempts: [attempt(1, 200)],
  next_attempt_at: null,
  created_at: at,
  delivered_at: at,
  ...fields,
});
const deliveries = [
  delivery(1),
  delivery(2, {
    status: "pending",
    attempts: [attempt(1, 500), attempt(2, null)],
    next_attempt_at: at,
    delivered_at: null,
  }),
];

const reader = session(people.ada);
const queries = (rows: Webhook[], log: Delivery[] = deliveries) => [
  [webhookList.queryKey, { items: rows }],
  [deliveryList(id(1)).queryKey, { items: log, next_cursor: null }],
  [keys.session(), reader],
  directoryQuery,
];
let sent: Record<string, unknown>[] = [];
const api =
  (writes: Route[] = [], listed: Webhook[] = hooks) =>
  () => {
    sent = [];
    mockApi([
      ...recorded(writes, sent),
      [
        /GET \/api\/v1\/webhooks\/[^/]+\/deliveries/,
        () => json(200, { items: deliveries, next_cursor: null }),
      ],
      [/GET \/api\/v1\/webhooks/, () => json(200, { items: listed, next_cursor: null })],
    ]);
  };

const meta = {
  title: "Settings/Webhooks",
  component: WebhooksPage,
  parameters: { layout: "fullscreen", queries: queries(hooks) },
  beforeEach: api(),
  decorators: [withShell],
} satisfies Meta<typeof WebhooksPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Each webhook by its description or address, what it sends, and whether it is on, in words. */
export const List: Story = {
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Webhooks" }));
    await expect(list.getAllByRole("link").map((l) => l.textContent)).toEqual([
      "Sentinel descriptionhttps://hooks.sentinel.example/1 · 2 events · OnNothing sent yet",
      "https://hooks.sentinel.example/2All events · Off: its deliveries failed for three daysNothing sent yet",
    ]);
  },
};

const failingSince = "2026-10-12T14:02:00.000Z";
const failing = hook(3, {
  description: "Sentinel finance",
  last_delivery: { status: "pending", at: failingSince, status_code: 405 },
  failing_since: failingSince,
});
/**
 * A webhook whose deliveries fail says so on the list, with the last answer, and the settings'
 * Webhooks entry counts it; its page says since when, and when it turns off (SA-7).
 */
export const FailingOnTheList: Story = {
  parameters: { queries: queries([failing, ...hooks]) },
  beforeEach: api([], [failing, ...hooks]),
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Webhooks" }));
    await expect(list.getAllByRole("link")[0]).toHaveTextContent(
      /Last delivery failed, 405, (\d{1,2} \w+ \d{4}|\d+[a-z]+ ago|just now)/,
    );
    await expect(canvas.getByRole("heading", { level: 1, name: "Webhooks" })).toBeVisible();
  },
};

/** On, but failing: the page's Status says since when, and that it turns off after three days. */
export const FailingSince: Story = {
  render: () => <WebhookPage webhookId={id(3)} />,
  parameters: { queries: queries([failing, ...hooks], []) },
  beforeEach: api([], [failing, ...hooks]),
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText(
        "On, failing since 12 October 2026, 14:02 UTC. It turns off after three days of failures.",
      ),
    ).toBeVisible();
  },
};

export const Empty: Story = {
  parameters: { queries: queries([]) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No webhooks")).toBeVisible();
  },
};

/** Opens Add webhook and types the address; answers the form. */
async function adding(
  canvas: HTMLElement,
  userEvent: {
    click: (e: Element) => Promise<void>;
    type: (e: Element, t: string) => Promise<void>;
  },
  address: string,
) {
  await userEvent.click(
    within(canvas).getByRole("button", { name: "Add webhook", expanded: false }),
  );
  const form = within(within(document.body).getByRole("form", { name: "Add a webhook" }));
  await userEvent.type(form.getByLabelText("Address"), address);
  return form;
}

/** Add webhook sends the address and the events chosen, then shows the secret once. */
export const Add: Story = {
  beforeEach: api([
    [/POST \/api\/v1\/webhooks$/, () => json(201, { ...hook(3), secret: "whsec_sentinel" })],
  ]),
  play: async ({ canvasElement, userEvent }) => {
    const form = await adding(canvasElement, userEvent, "https://hooks.example.com/x");
    // All events is the one choice at first, and no event box shows until Choose events.
    await expect(form.getByRole("radio", { name: "All events" })).toBeChecked();
    await expect(form.queryByRole("checkbox", { name: "A case ended" })).toBeNull();
    await userEvent.click(form.getByRole("radio", { name: "Choose events" }));
    await userEvent.click(form.getByRole("checkbox", { name: "A case ended" }));
    await userEvent.click(form.getByRole("button", { name: "Add webhook" }));
    await waitFor(() =>
      expect(sent).toEqual([{ url: "https://hooks.example.com/x", events: ["case.ended"] }]),
    );
    const secret = await within(document.body).findByText("whsec_sentinel");
    // Waited for: the layer fades in from transparent, which a check at once can catch.
    await waitFor(() => expect(secret).toBeVisible());
    // The secret is the one thing to act on, so its Copy has focus (KB-4).
    await expect(
      within(document.body).getByRole("button", { name: "Copy the signing secret" }),
    ).toHaveFocus();
  },
};

/**
 * Choose events with none ticked is refused at the events at once, in the contract's words, since
 * the API reads at least one event when `events` is given (slice C, S5): nothing is sent to create
 * the webhook (owner, 24 October).
 */
export const ChooseNone: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/webhooks$/,
      () =>
        json(
          400,
          failure("invalid", "Choose at least one event, or All events.", {
            issues: [{ path: ["events"], message: "Choose at least one event, or All events." }],
          }),
        ),
    ],
  ]),
  play: async ({ canvasElement, userEvent }) => {
    const form = await adding(canvasElement, userEvent, "https://hooks.example.com/x");
    await userEvent.click(form.getByRole("radio", { name: "Choose events" }));
    await userEvent.click(form.getByRole("button", { name: "Add webhook" }));
    await expect(await form.findByText("Choose at least one event, or All events.")).toBeVisible();
    await expect(sent).toEqual([]);
  },
};

/** Events come in plain-named groups, each with an All checkbox that chooses its events. */
export const AddByGroup: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const form = await adding(canvasElement, userEvent, "https://hooks.example.com/x");
    await userEvent.click(form.getByRole("radio", { name: "Choose events" }));
    await userEvent.click(form.getByRole("checkbox", { name: "All assignments" }));
    await expect(form.getByRole("checkbox", { name: "An assignment is overdue" })).toBeChecked();
    await expect(form.getByRole("checkbox", { name: "A case ended" })).not.toBeChecked();
    await userEvent.click(form.getByRole("checkbox", { name: "An assignment closed" }));
    await expect(form.getByRole("checkbox", { name: "All assignments" })).not.toBeChecked();
  },
};

/** An address the deployment may not send to is said at the field. */
export const Refused: Story = {
  beforeEach: api([
    [
      /POST \/api\/v1\/webhooks$/,
      () =>
        json(
          400,
          failure("invalid", "The address must start with https://.", {
            issues: [{ path: ["url"], message: "The address must start with https://." }],
          }),
        ),
    ],
  ]),
  play: async ({ canvasElement, userEvent }) => {
    const form = await adding(canvasElement, userEvent, "http://hooks.example.com/x");
    await userEvent.click(form.getByRole("button", { name: "Add webhook" }));
    await expect(await form.findByText("The address must start with https://.")).toBeVisible();
  },
};

/** One webhook with its delivery log; a delivery opens to every try, what was sent and answered. */
export const Detail: Story = {
  render: () => <WebhookPage webhookId={id(1)} />,
  beforeEach: api([
    [
      /POST \/api\/v1\/webhooks\/[^/]+\/deliveries\/[^/]+\/redeliver$/,
      () => json(202, deliveries[1]),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.getByRole("heading", { name: "Sentinel description", level: 1 }),
    ).toBeVisible();
    const log = within(canvas.getByRole("list", { name: "Recent deliveries" }));
    const rows = log.getAllByRole("button", { expanded: false });
    await expect(rows.map((r) => r.textContent?.replace(/\d+[a-z]+ ago|just now/, ""))).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Delivered"),
        expect.stringContaining("Trying again"),
      ]),
    );
    await userEvent.click(rows[1] as HTMLElement);
    await expect(
      log.getByText("The receiver could not be reached.", { selector: "span" }),
    ).toBeVisible();
    await userEvent.click(log.getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(sent).toEqual([{}]));
  },
};

/** Send a test pings the webhook, as GitHub's ping and Stripe's test event do (parity P-B1). */
export const SendTest: Story = {
  render: () => <WebhookPage webhookId={id(1)} />,
  beforeEach: api([[/POST \/api\/v1\/webhooks\/[^/]+\/pings$/, () => json(202, deliveries[0])]]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Send a test" }));
    await waitFor(() => expect(sent).toEqual([{}]));
  },
};

/** Turned off after three days of failures, it says so in words. */
export const Failing: Story = {
  render: () => <WebhookPage webhookId={id(2)} />,
  parameters: { queries: queries(hooks, []) },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText("Off: its deliveries failed for three days"),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Turn on" })).toBeVisible();
  },
};

/** Each row keeps the row standard at 1440 and 390 (VS-1, VS-2). */
const rowStandard = rowStandardStories("Webhooks", { lines: "two" });
export const RowStandardWide: Story = rowStandard.wide;
export const RowStandardPhone: Story = rowStandard.phone;
