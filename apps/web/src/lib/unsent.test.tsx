import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import { apiFetch } from "./api";
import { UNSENT_DELAY_MS, unsentList, useUnsentText } from "./unsent";

vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  apiFetch: vi.fn(),
}));

const subject = { case_id: "0190a000-0000-7000-8000-0000000000aa" };
const saves = () =>
  vi
    .mocked(apiFetch)
    .mock.calls.filter(([name]) => name === "save-unsent-text")
    .map(([, input]) => input);

let client: QueryClient;
const wrap = (children: ReactNode) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
const mounted: (() => void)[] = [];
const render = (place: string, onArrive?: (body: string) => void) => {
  const hook = renderHook(() => useUnsentText(subject, place, onArrive), undefined, wrap);
  mounted.push(hook.unmount);
  return hook;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(apiFetch).mockReset();
  vi.mocked(apiFetch).mockImplementation(async (name) =>
    name === "list-unsent-texts" ? ({ items: [] } as never) : ({} as never),
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
  vi.useRealTimers();
});

describe("unsent words", () => {
  it("saves a second after typing stops, once, with the last words", async () => {
    const { result } = render("comment");
    act(() => result.current.keep("Half"));
    act(() => result.current.keep("Half a thought"));
    expect(saves()).toEqual([]);
    await act(async () => vi.advanceTimersByTime(UNSENT_DELAY_MS));
    expect(saves()).toEqual([{ ...subject, place: "comment", body: "Half a thought" }]);
    expect(result.current.text).toBe("Half a thought");
  });

  it("clears at once on a send, and nothing waiting is sent after", async () => {
    const { result } = render("reason:budget");
    act(() => result.current.keep("Over budget"));
    act(() => result.current.clear());
    await act(async () => vi.advanceTimersByTime(UNSENT_DELAY_MS * 2));
    expect(saves()).toEqual([{ ...subject, place: "reason:budget", body: "" }]);
    expect(result.current.text).toBe("");
  });

  it("sends what a closing field held before its second was up", () => {
    const { result, unmount } = render("comment");
    act(() => result.current.keep("Leaving now"));
    unmount();
    expect(saves()).toEqual([{ ...subject, place: "comment", body: "Leaving now" }]);
  });

  it("takes what the server kept when it arrives, and opens a field shown again with what was typed", async () => {
    const arrived: string[] = [];
    vi.mocked(apiFetch).mockImplementation(async (name) =>
      name === "list-unsent-texts"
        ? ({
            items: [
              {
                ...subject,
                record_id: null,
                place: "comment",
                body: "From my phone",
                updated_at: "x",
              },
            ],
          } as never)
        : ({} as never),
    );
    const { result } = render("comment", (body) => arrived.push(body));
    await act(async () => vi.runAllTimersAsync());
    expect(result.current.text).toBe("From my phone");
    expect(arrived).toEqual(["From my phone"]);
    act(() => result.current.keep("From my phone, edited"));
    const items = client.getQueryData<{ items: { body: string }[] }>(
      unsentList(subject).queryKey,
    )?.items;
    expect(items?.map((u) => u.body)).toEqual(["From my phone, edited"]);
    const again = render("comment");
    expect(again.result.current.text).toBe("From my phone, edited");
  });
});
