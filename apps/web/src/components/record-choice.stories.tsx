import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { json } from "@/testing/fixtures";
import { settled } from "@/testing/stability";
import { mockApi, OBJECT_ID, type Route, recordRow } from "@/testing/stories";
import { ValueControl } from "./value-control";

/** The `n`th vendor, named Sentinel vendor `n`, with an id of its own for up to 9,999. */
const vendorId = (n: number) => `0190a000-0000-7000-8000-00000000${String(n).padStart(4, "0")}`;
const vendor = (n: number) => recordRow(n, { id: vendorId(n) });
const vendors = (count: number) => Array.from({ length: count }, (_, i) => vendor(i + 1));

/** Each search the choice sent, by its `q`, empty for none. */
const searched: string[] = [];
/** The names of the fields the form heard change, and the keys it heard pressed. */
const heard: string[] = [];
const pressed: string[] = [];

/**
 * `list-records` over `all`, as the server answers it: those whose title holds `q`, whatever its
 * case, at most `limit`, with a cursor when more match.
 */
const listing = (all: ReturnType<typeof vendor>[]): Route => [
  /^GET \/api\/v1\/records\?/,
  (request) => {
    const params = new URL(request.url).searchParams;
    const q = params.get("q") ?? "";
    searched.push(q);
    const matching = all.filter((r) => r.title?.toLowerCase().includes(q.toLowerCase()));
    const limit = Number(params.get("limit"));
    return json(200, {
      items: matching.slice(0, limit),
      next_cursor: matching.length > limit ? "sentinel-cursor" : null,
      total: params.get("cursor") ? null : matching.length,
    });
  },
];
const byIds = (all: ReturnType<typeof vendor>[]): Route => [
  /^POST \/api\/v1\/records\/by-ids$/,
  (_request, body) =>
    json(200, { items: all.filter((r) => (body.ids as string[]).includes(r.id)) }),
];

/** A record field in a form, as the new case page and a record's form draw one. */
function PayeeField({
  required,
  held,
  unsaved,
}: {
  required: boolean;
  held?: string;
  /** A form's field that saves to no attribute yet, so it names no object. */
  unsaved?: boolean;
}) {
  return (
    <form
      aria-label="Payment"
      className="max-w-2xl p-4"
      onChange={(event) => heard.push((event.target as { name: string }).name)}
      onKeyDown={(event) => pressed.push(event.key)}
    >
      <ValueControl
        field={{
          slug: "payee",
          label: "Payee",
          type: "record_reference",
          objectId: unsaved ? undefined : OBJECT_ID,
          required,
        }}
        id="story-payee"
        value={held ? { record_id: held } : null}
        problem={undefined}
      />
    </form>
  );
}

const serve = (count: number) => () => {
  for (const list of [searched, heard, pressed]) list.length = 0;
  const all = vendors(count);
  mockApi([listing(all), byIds(all)]);
};

const meta = {
  title: "Record choice",
  component: PayeeField,
  args: { required: true },
  beforeEach: serve(3),
} satisfies Meta<typeof PayeeField>;
export default meta;
type Story = StoryObj<typeof meta>;

const payee = (canvasElement: HTMLElement) =>
  within(canvasElement).getByRole("combobox", { name: /^Payee/ });
const carried = (canvasElement: HTMLElement) =>
  canvasElement.querySelector<HTMLSelectElement>('select[name="payee"]')?.value;
const popup = () => within(document.body);
/** Once a choice is made, the list has gone. */
const closed = () => waitFor(() => expect(popup().queryByRole("listbox")).toBeNull());
const names = () =>
  popup()
    .getAllByRole("option")
    .map((o) => o.textContent);

/** An object with no records: the list says so, and nothing is chosen. */
export const Empty: Story = {
  beforeEach: serve(0),
  play: async ({ canvasElement }) => {
    await userEvent.click(payee(canvasElement));
    await waitFor(async () => expect(await popup().findByText("No records yet.")).toBeVisible());
    await expect(popup().queryAllByRole("option")).toEqual([]);
    await expect(carried(canvasElement)).toBe("");
  },
};

/** A form's record field that saves nowhere yet has no object to read, and says it has no records. */
export const NoObject: Story = {
  name: "No object",
  args: { unsaved: true },
  play: async ({ canvasElement }) => {
    await userEvent.click(payee(canvasElement));
    await waitFor(async () => expect(await popup().findByText("No records yet.")).toBeVisible());
    await expect(searched).toEqual([]);
  },
};

/**
 * A few records, each by its name, and None first for a field that may be empty; the arrows and
 * Enter choose one, which fills the field and the value it sends, and the form hears the change.
 */
export const Many: Story = {
  args: { required: false },
  play: async ({ canvasElement }) => {
    const input = payee(canvasElement);
    await expect(input).toHaveAttribute("placeholder", "None");
    await userEvent.click(input);
    await popup().findByRole("option", { name: "Sentinel vendor 3" });
    await expect(names()).toEqual([
      "None",
      "Sentinel vendor 1",
      "Sentinel vendor 2",
      "Sentinel vendor 3",
    ]);
    await expect(popup().getByRole("status")).toBeEmptyDOMElement();
    await userEvent.type(input, "2");
    await waitFor(() => expect(names()).toEqual(["Sentinel vendor 2"]));
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await closed();
    await expect(input).toHaveValue("Sentinel vendor 2");
    await expect(carried(canvasElement)).toBe(vendorId(2));
    await expect(heard).toEqual(["payee"]);
    await expect(searched).toEqual(["", "2"]);
  },
};

/**
 * More records than the list shows: the first 50, and a line that says so, before anything is
 * typed and once a search matches more than it shows.
 */
export const Cut: Story = {
  beforeEach: serve(205),
  play: async ({ canvasElement }) => {
    const input = payee(canvasElement);
    await userEvent.click(input);
    await settled(await popup().findByText("Not every record is shown. Type a name to find one."));
    await expect(names()).toHaveLength(50);
    // The field stays in reach of a screen reader while its list is open.
    await expect(input.closest("[aria-hidden=true]")).toBeNull();
    await userEvent.type(input, "sentinel");
    await settled(
      await popup().findByText("More records match than are shown. Type more of the name."),
    );
    await expect(names()).toHaveLength(50);
  },
};

/** A search nothing matches says so, and leaves the value as it was. */
export const NoMatch: Story = {
  name: "No match",
  beforeEach: serve(205),
  play: async ({ canvasElement }) => {
    await userEvent.type(payee(canvasElement), "zzz");
    await waitFor(async () => expect(await popup().findByText("No record matches.")).toBeVisible());
    await expect(popup().queryAllByRole("option")).toEqual([]);
    await expect(carried(canvasElement)).toBe("");
  },
};

/** The 201st of 205, past the first 50, is found by typing its name and chosen from the keys. */
export const Past200: Story = {
  name: "The 201st of 205",
  beforeEach: serve(205),
  play: async ({ canvasElement }) => {
    const input = payee(canvasElement);
    await userEvent.click(input);
    await popup().findByRole("option", { name: "Sentinel vendor 50" });
    await expect(popup().queryByRole("option", { name: "Sentinel vendor 201" })).toBeNull();
    await userEvent.type(input, "201");
    await popup().findByRole("option", { name: "Sentinel vendor 201" });
    await expect(names()).toEqual(["Sentinel vendor 201"]);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await closed();
    await expect(input).toHaveValue("Sentinel vendor 201");
    await expect(carried(canvasElement)).toBe(vendorId(201));
    await expect(heard).toEqual(["payee"]);
    await expect(searched.at(-1)).toBe("201");
  },
};

/**
 * A value held beyond the first page shows by its name, read by its id, and leads the list while
 * nothing is typed; typing over it searches and keeps it until a choice; None empties the field.
 */
export const Held: Story = {
  args: { required: false, held: vendorId(201) },
  beforeEach: serve(205),
  play: async ({ canvasElement }) => {
    const input = payee(canvasElement);
    await waitFor(() => expect(input).toHaveValue("Sentinel vendor 201"));
    await expect(carried(canvasElement)).toBe(vendorId(201));
    // What is typed over the name searches and leaves the value held; Escape puts the name back.
    await userEvent.tripleClick(input);
    await userEvent.keyboard("vendor 20");
    await waitFor(() => expect(names()).toContain("Sentinel vendor 205"));
    await expect(input).toHaveValue("vendor 20");
    await expect(carried(canvasElement)).toBe(vendorId(201));
    await userEvent.keyboard("{Escape}");
    await closed();
    await expect(input).toHaveValue("Sentinel vendor 201");
    await expect(heard).toEqual([]);
    // With nothing typed the record held comes first after None, ticked, though past page 1.
    await userEvent.click(input);
    await waitFor(() =>
      expect(names().slice(0, 3)).toEqual(["None", "Sentinel vendor 201", "Sentinel vendor 1"]),
    );
    await expect(popup().getByRole("option", { name: "Sentinel vendor 201" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(names().filter((n) => n === "Sentinel vendor 201")).toHaveLength(1);
    await userEvent.click(popup().getByRole("option", { name: "None" }));
    await closed();
    await expect(input).toHaveValue("");
    await expect(carried(canvasElement)).toBe("");
    await expect(heard).toEqual(["payee"]);
  },
};

/**
 * While the next search is read, the last one's records stay in place, not choosable, with
 * "Searching" under them, so the list does not collapse on each pause.
 */
export const KeepsResults: Story = {
  name: "Keeps results while searching",
  beforeEach: () => {
    for (const list of [searched, heard, pressed]) list.length = 0;
    const all = vendors(3);
    const [route, answer] = listing(all);
    let release = () => {};
    searchHeld = false;
    mockApi([
      [
        route,
        async (request, body) => {
          // A search waits until the story lets it answer; the first read does not.
          if (new URL(request.url).searchParams.has("q"))
            await new Promise<void>((resolve) => {
              release = resolve;
              searchHeld = true;
            });
          return answer(request, body);
        },
      ],
      byIds(all),
    ]);
    releaseSearch = () => release();
  },
  play: async ({ canvasElement }) => {
    const input = payee(canvasElement);
    await userEvent.click(input);
    await popup().findByRole("option", { name: "Sentinel vendor 3" });
    await userEvent.type(input, "2");
    await waitFor(() => expect(popup().getByRole("status")).toHaveTextContent("Searching"));
    await expect(names()).toEqual(["Sentinel vendor 1", "Sentinel vendor 2", "Sentinel vendor 3"]);
    await expect(popup().getByRole("option", { name: "Sentinel vendor 1" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await waitFor(() => expect(searchHeld).toBe(true));
    releaseSearch();
    await waitFor(() => expect(names()).toEqual(["Sentinel vendor 2"]));
    await expect(popup().getByRole("option", { name: "Sentinel vendor 2" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};
let releaseSearch = () => {};
/** Whether the search is waiting on the story. */
let searchHeld = false;

/** Escape closes the list and goes no further; with the list closed, the form hears it. */
export const Escape: Story = {
  args: { required: false, held: vendorId(2) },
  play: async ({ canvasElement }) => {
    const input = payee(canvasElement);
    await waitFor(() => expect(input).toHaveValue("Sentinel vendor 2"));
    await userEvent.click(input);
    await popup().findByRole("listbox");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(input).toHaveAttribute("aria-expanded", "false"));
    await expect(pressed.filter((key) => key === "Escape")).toEqual([]);
    await userEvent.keyboard("{Escape}");
    await expect(pressed.filter((key) => key === "Escape")).toEqual(["Escape"]);
    await expect(input).toHaveValue("Sentinel vendor 2");
    await expect(carried(canvasElement)).toBe(vendorId(2));
  },
};
