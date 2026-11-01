import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json } from "../testing/fixtures";
import { followImport } from "./import-toast";
import type { ImportJob } from "./imports";

const update = vi.fn();
vi.mock("./toasts", () => ({ sayWhile: () => ({ update }) }));

const job = (patch: Partial<ImportJob>): ImportJob => ({
  id: "0190a000-0000-7000-8000-0000000000f1",
  project_id: "p",
  object_id: "o",
  file_name: "vendors.csv",
  status: "applied",
  row_count: 3,
  columns: [],
  attributes: [],
  match_attribute: null,
  match_by: null,
  on_match: "skip",
  plan_version: 0,
  possible_duplicates: null,
  counts: { create: 3, update: 0, skip: 0, left_empty: 0 },
  rows: [],
  created_at: "2026-10-31T12:00:00Z",
  created_by_actor_id: "a",
  applied_at: "2026-10-31T12:00:00Z",
  applied_by_actor_id: "a",
  undo_until: "2026-11-01T12:00:00Z",
  undone_at: null,
  undone_by_actor_id: null,
  discarded_at: null,
  discarded_by_actor_id: null,
  applying_at: null,
  apply_error: null,
  undoing_at: "2026-10-31T12:05:00Z",
  undo_error: null,
  values: [],
  value_totals: [],
  kept: null,
  defaults_left_out: [],
  too_large: null,
  ...patch,
});

let queryClient: QueryClient;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  update.mockClear();
});
afterEach(() => {
  queryClient.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// eow-c review 8: a blip in the poll is read again; a refused read ends the toast in the server's
// words, with no Open to a page the reader may no longer read.
describe("an import followed in a toast", () => {
  it("reads again after a transient failure and says the Undo once it is done", async () => {
    const answers = [
      () => json(503, { error: { code: "unavailable", message: "Try again.", request_id: null } }),
      () =>
        json(
          200,
          job({
            status: "undone",
            undoing_at: null,
            undone_at: "2026-10-31T12:06:00Z",
            undone_by_actor_id: "a",
          }),
        ),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => (answers.shift() ?? answers.at(-1) ?? (() => json(200, job({}))))()),
    );
    followImport(queryClient, job({}), { one: "vendor", many: "vendors" }, () => {}, "undo");
    await vi.waitFor(() => expect(update).not.toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(3_100);
    await vi.advanceTimersByTimeAsync(3_100);
    await vi.waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        "Undone the import",
        expect.objectContaining({ label: "Open" }),
      ),
    );
  });

  it("ends on a refused read, saying why, offering nothing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json(404, {
          error: { code: "not_found", message: "That import was not found.", request_id: null },
        }),
      ),
    );
    followImport(queryClient, job({}), { one: "vendor", many: "vendors" }, () => {}, "undo");
    await vi.waitFor(() => expect(update).toHaveBeenCalledWith("That import was not found."));
  });
});
