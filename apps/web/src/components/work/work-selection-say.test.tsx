import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SelectedRows } from "@/components/selection/selected-rows";
import { ApiError } from "@/lib/api";
import type { Each } from "@/lib/bulk";
import type { Answered } from "@/lib/command";
import type { WorkRow } from "@/lib/work";
import { failure } from "@/testing/fixtures";
import { renderHook } from "@/testing/render-hook";
import { assignmentRow } from "@/testing/stories";
import { WorkSelection } from "./work-selection";

// What My work's Take and Release say once undone (quality web-10, K-3): one Undo rule for every
// bulk act, Follow's (K-2), so an Undo some rows refuse says for how many and why, and is never
// called undone.

type Said = { title: string; undo?: () => unknown };
const said = vi.hoisted(() => [] as Said[]);
vi.mock("@/lib/toasts", () => ({
  say: (title: string, options: { undo?: () => unknown } = {}) => {
    said.push({ title, ...options });
    return `toast-${said.length}`;
  },
  unsay: () => {},
}));
const reader = "0190a000-0000-7000-8000-0000000000e1";
vi.mock("@/lib/session", async (original) => ({
  ...(await original<typeof import("@/lib/session")>()),
  useSession: () => ({ actor: { id: reader } }),
}));
vi.mock("@/lib/online", async (original) => ({
  ...(await original<typeof import("@/lib/online")>()),
  useOnline: () => true,
}));
// Each take or release answered as the test says, by the row's case number.
const refusedOf = vi.hoisted(() => ({ release: new Set<number>() }));
vi.mock("@/lib/bulk", async (original) => ({
  ...(await original<typeof import("@/lib/bulk")>()),
  settleEach: async () => {},
  sendEach: async (
    _client: unknown,
    rows: WorkRow[],
    _command: string,
    inputOf: (row: WorkRow) => { release?: boolean },
  ): Promise<Each<WorkRow, Answered>[]> =>
    rows.map((row) =>
      inputOf(row).release && refusedOf.release.has(row.case_number)
        ? {
            row,
            ok: false,
            error: new ApiError(
              403,
              failure("not_permitted", "Sentinel you may not release it.") as never,
            ),
          }
        : { row, ok: true, output: { result: {}, echoed: Promise.resolve(true) } as never },
    ),
}));

let queryClient: QueryClient;
beforeEach(() => {
  said.length = 0;
  refusedOf.release.clear();
  queryClient = new QueryClient();
});
afterEach(() => queryClient.clear());

const rows = [assignmentRow(12, { claimable: true }), assignmentRow(13, { claimable: true })];
/** Presses one of the bar's acts on both rows selected, as WorkSelection hands them to its bar. */
async function press(id: string) {
  const { result } = renderHook(
    () =>
      WorkSelection({
        rows,
        selection: { ids: new Set(rows.map((r) => r.id)) } as never,
        hrefOf: (row) => `/work/${row.id}`,
      }),
    undefined,
    (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  );
  const { actions } = (result.current as ReactElement<ComponentProps<typeof SelectedRows>>).props;
  await actions.find((a) => a.id === id)?.run();
}

describe("My work's Take and Release, undone (K-3)", () => {
  it("says an Undo that some cases refuse for the rest, never undone for all", async () => {
    await press("bulk-take");
    expect(said.at(-1)?.title).toBe("Assigned 2 cases to you.");
    refusedOf.release.add(13);
    expect(await said.at(-1)?.undo?.()).toBe(false);
    expect(said.at(-1)?.title).toBe(
      "Undone for 1 of 2 cases. 1 could not be undone: Case 13: Sentinel you may not release it.",
    );
  });

  it("answers an Undo every case refuses as not done, and says why", async () => {
    await press("bulk-take");
    refusedOf.release.add(12).add(13);
    expect(await said.at(-1)?.undo?.()).toBe(false);
    expect(said.at(-1)?.title).toMatch(/^2 could not be undone: Case 12: /);
  });

  it("answers an Undo every case takes as done, which the toast calls undone", async () => {
    await press("bulk-take");
    expect(await said.at(-1)?.undo?.()).toBe(true);
  });
});
