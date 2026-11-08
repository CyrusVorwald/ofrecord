import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import { ApiError, apiFetch } from "./api";
import { outboxPlaces } from "./outbox";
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
    .map(([, input]) => {
      const { client_at: _at, ...rest } = input as { client_at: string };
      return rest;
    });
const stamps = () =>
  vi
    .mocked(apiFetch)
    .mock.calls.filter(([name]) => name === "save-unsent-text")
    .map(([, input]) => Date.parse((input as { client_at: string }).client_at));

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
  onlineManager.setOnline(true);
  vi.useRealTimers();
});

/** A save the test answers when it chooses. */
const held = () => {
  const answers: { resolve: () => void; reject: (error: Error) => void }[] = [];
  vi.mocked(apiFetch).mockImplementation((name) =>
    name === "list-unsent-texts"
      ? Promise.resolve({ items: [] } as never)
      : new Promise((resolve, reject) =>
          answers.push({ resolve: () => resolve({} as never), reject }),
        ),
  );
  return answers;
};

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

  it("sends a clear only after the save before it is answered, stamped later, so it cannot be overtaken", async () => {
    const answers = held();
    const { result } = render("reply:0190a000-0000-7000-8000-0000000000b1");
    act(() => result.current.keep("Looks right"));
    await act(async () => vi.advanceTimersByTime(UNSENT_DELAY_MS));
    act(() => result.current.clear());
    // The save is in flight: the clear waits for it.
    expect(saves().map((s) => (s as { body: string }).body)).toEqual(["Looks right"]);
    await act(async () => answers[0]?.resolve());
    expect(saves().map((s) => (s as { body: string }).body)).toEqual(["Looks right", ""]);
    const [typed, cleared] = stamps();
    expect(cleared).toBeGreaterThan(typed ?? Number.POSITIVE_INFINITY);
  });

  it("sends only the newest words once the one in flight is answered", async () => {
    const answers = held();
    const { result } = render("reason:late");
    act(() => result.current.keep("One"));
    await act(async () => vi.advanceTimersByTime(UNSENT_DELAY_MS));
    act(() => result.current.keep("One two"));
    await act(async () => vi.advanceTimersByTime(UNSENT_DELAY_MS));
    act(() => result.current.keep("One two three"));
    await act(async () => vi.advanceTimersByTime(UNSENT_DELAY_MS));
    await act(async () => answers[0]?.resolve());
    expect(saves().map((s) => (s as { body: string }).body)).toEqual(["One", "One two three"]);
  });

  it("sends a save that never reached the server again once the connection is back", async () => {
    const answers = held();
    const { result } = render("reason:offline");
    act(() => result.current.keep("Typed on a train"));
    await act(async () => vi.advanceTimersByTime(UNSENT_DELAY_MS));
    await act(async () =>
      answers[0]?.reject(
        new ApiError(0, { error: { code: "network", message: "x", request_id: null } } as never),
      ),
    );
    act(() => onlineManager.setOnline(false));
    act(() => onlineManager.setOnline(true));
    expect(saves().map((s) => (s as { body: string }).body)).toEqual([
      "Typed on a train",
      "Typed on a train",
    ]);
    const keys = vi
      .mocked(apiFetch)
      .mock.calls.filter(([name]) => name === "save-unsent-text")
      .map(([, , options]) => options?.idempotencyKey);
    expect(keys[1]).toBe(keys[0]);
  });

  it("sends words again on a backoff after a server failure while online, and stops once they land", async () => {
    const answers = held();
    const { result } = render("reason:backoff");
    act(() => result.current.keep("Kept through a bad second"));
    await act(async () => vi.advanceTimersByTime(UNSENT_DELAY_MS));
    await act(async () =>
      answers[0]?.reject(
        new ApiError(500, {
          error: { code: "internal", message: "x", request_id: "req-1" },
        } as never),
      ),
    );
    const bodies = () =>
      saves()
        .filter((s) => (s as { place: string }).place === "reason:backoff")
        .map((s) => (s as { body: string }).body);
    expect(bodies()).toHaveLength(1);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(bodies()).toEqual(["Kept through a bad second", "Kept through a bad second"]);
    await act(async () => answers[1]?.resolve());
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(bodies()).toHaveLength(2);
  });

  it("holds words typed offline until the connection is back", async () => {
    act(() => onlineManager.setOnline(false));
    const { result } = render("asks:offline");
    act(() => result.current.keep("A newer quote"));
    await act(async () => vi.advanceTimersByTime(UNSENT_DELAY_MS));
    expect(saves()).toEqual([]);
    act(() => onlineManager.setOnline(true));
    expect(saves()).toEqual([{ ...subject, place: "asks:offline", body: "A newer quote" }]);
  });

  it("sends what is waiting as the page unloads, with keepalive", () => {
    const { result } = render("reason:unload");
    act(() => result.current.keep("Closing the tab"));
    window.dispatchEvent(new Event("pagehide"));
    // The outbox is the module's, so earlier tests' unanswered saves go too: read this place's.
    const call = vi
      .mocked(apiFetch)
      .mock.calls.find(
        ([name, input]) =>
          name === "save-unsent-text" && (input as { place: string }).place === "reason:unload",
      );
    expect(call?.[1]).toMatchObject({ body: "Closing the tab" });
    expect(call?.[2]).toMatchObject({ keepalive: true });
  });

  it("sends words still on their way again as the page unloads, with keepalive and the same key", async () => {
    held();
    const { result } = render("reason:in-flight");
    act(() => result.current.keep("Sent, not yet answered"));
    await act(async () => vi.advanceTimersByTime(UNSENT_DELAY_MS));
    // The browser drops an ordinary request the page has not finished as it unloads.
    window.dispatchEvent(new Event("pagehide"));
    const calls = vi
      .mocked(apiFetch)
      .mock.calls.filter(
        ([name, input]) =>
          name === "save-unsent-text" && (input as { place: string }).place === "reason:in-flight",
      );
    expect(calls.map(([, input]) => (input as { body: string }).body)).toEqual([
      "Sent, not yet answered",
      "Sent, not yet answered",
    ]);
    expect(calls[1]?.[2]).toMatchObject({ keepalive: true });
    expect(calls[1]?.[2]?.idempotencyKey).toBe(calls[0]?.[2]?.idempotencyKey);
  });

  it("sends only the newest words as the page unloads, not those still on their way too", async () => {
    held();
    const { result } = render("reason:newest-away");
    act(() => result.current.keep("Sent, not yet answered"));
    await act(async () => vi.advanceTimersByTime(UNSENT_DELAY_MS));
    act(() => result.current.keep("Typed after"));
    window.dispatchEvent(new Event("pagehide"));
    const away = vi
      .mocked(apiFetch)
      .mock.calls.filter(
        ([name, input, options]) =>
          name === "save-unsent-text" &&
          (input as { place: string }).place === "reason:newest-away" &&
          options?.keepalive,
      );
    expect(away.map(([, input]) => (input as { body: string }).body)).toEqual(["Typed after"]);
  });

  it("fills an idle field with another device's newer words, and empties it when they were sent there", async () => {
    let kept: string | undefined = "Started on my phone";
    vi.mocked(apiFetch).mockImplementation(async (name) =>
      name === "list-unsent-texts"
        ? ({
            items: kept
              ? [{ ...subject, record_id: null, place: "reason:live", body: kept, updated_at: "x" }]
              : [],
          } as never)
        : ({} as never),
    );
    const arrived: string[] = [];
    const { result } = render("reason:live", (body) => arrived.push(body));
    await act(async () => vi.runAllTimersAsync());
    expect(result.current.text).toBe("Started on my phone");
    kept = "Started on my phone, finished on my laptop";
    await act(async () => {
      await client.invalidateQueries({ queryKey: unsentList(subject).queryKey });
      await vi.runAllTimersAsync();
    });
    expect(result.current.text).toBe("Started on my phone, finished on my laptop");
    kept = undefined;
    await act(async () => {
      await client.invalidateQueries({ queryKey: unsentList(subject).queryKey });
      await vi.runAllTimersAsync();
    });
    expect(result.current.text).toBe("");
    expect(arrived).toEqual([
      "Started on my phone",
      "Started on my phone, finished on my laptop",
      "",
    ]);
  });

  it("never hears this tab's own saves echoed back as another's, typing on through each (IN-3)", async () => {
    // The server keeps each save, and every read answers what it keeps, as each save's event
    // reads the place again in this tab.
    let kept = "";
    vi.mocked(apiFetch).mockImplementation(async (name, input) => {
      if (name === "save-unsent-text") kept = (input as { body: string }).body;
      return name === "list-unsent-texts"
        ? ({
            items: kept
              ? [{ ...subject, record_id: null, place: "version", body: kept, updated_at: "x" }]
              : [],
          } as never)
        : ({} as never);
    });
    const arrived: string[] = [];
    const { result } = render("version", (body) => arrived.push(body));
    await act(async () => vi.runAllTimersAsync());
    const echo = () => client.invalidateQueries({ queryKey: unsentList(subject).queryKey });
    let typed = "";
    for (const word of ["one", " two", " three", " four"]) {
      typed += word;
      act(() => result.current.keep(typed));
      // Saved a second later, and its echo read while the next word is typed.
      await act(async () => vi.advanceTimersByTimeAsync(UNSENT_DELAY_MS));
      const read = echo();
      act(() => result.current.keep(`${typed}.`));
      act(() => result.current.keep(typed));
      await act(async () => {
        await read;
        await vi.advanceTimersByTimeAsync(10);
      });
    }
    await act(async () => {
      await vi.runAllTimersAsync();
      await echo();
      await vi.runAllTimersAsync();
    });
    expect(kept).toBe("one two three four");
    expect(result.current.text).toBe("one two three four");
    expect(arrived).toEqual([]);
  });

  it("keeps what is being typed here over a read that arrives meanwhile", async () => {
    vi.mocked(apiFetch).mockImplementation(async (name) =>
      name === "list-unsent-texts"
        ? ({
            items: [
              { ...subject, record_id: null, place: "asks:mine", body: "Older", updated_at: "x" },
            ],
          } as never)
        : ({} as never),
    );
    const { result } = render("asks:mine");
    act(() => result.current.keep("Typed here"));
    await act(async () => {
      await client.invalidateQueries({ queryKey: unsentList(subject).queryKey });
      await vi.runAllTimersAsync();
    });
    expect(result.current.text).toBe("Typed here");
  });

  it("a place nobody shows and nothing sends leaves the outbox", async () => {
    const before = outboxPlaces();
    const { result, unmount } = render("comment:left");
    expect(outboxPlaces()).toBe(before + 1);
    act(() => result.current.keep("Said and saved"));
    await act(async () => vi.advanceTimersByTimeAsync(UNSENT_DELAY_MS));
    unmount();
    expect(outboxPlaces()).toBe(before);
  });

  it("keeps a place whose words are still on their way after its last field closes, until they are answered", async () => {
    const answers = held();
    const before = outboxPlaces();
    const { result, unmount } = render("comment:sending");
    act(() => result.current.keep("On its way"));
    await act(async () => vi.advanceTimersByTimeAsync(UNSENT_DELAY_MS));
    unmount();
    expect(outboxPlaces()).toBe(before + 1);
    await act(async () => answers[0]?.resolve());
    expect(outboxPlaces()).toBe(before);
  });

  it("keeps a place while a read of its words is in flight, so a read older than its last save is never taken as newer", async () => {
    let answer: (() => void) | undefined;
    vi.mocked(apiFetch).mockImplementation((name) =>
      name === "list-unsent-texts"
        ? new Promise((resolve) => {
            answer = () => resolve({ items: [] } as never);
          })
        : Promise.resolve({} as never),
    );
    const before = outboxPlaces();
    const { result, unmount } = render("comment:reading");
    act(() => result.current.keep("Saved while a read is out"));
    await act(async () => vi.advanceTimersByTimeAsync(UNSENT_DELAY_MS));
    unmount();
    expect(outboxPlaces()).toBe(before + 1);
    await act(async () => answer?.());
    expect(outboxPlaces()).toBe(before);
  });

  it("lets a place go when the read it waits on is removed, as signing out clears every read", async () => {
    vi.mocked(apiFetch).mockImplementation((name) =>
      name === "list-unsent-texts" ? new Promise(() => {}) : Promise.resolve({} as never),
    );
    const before = outboxPlaces();
    const { result, unmount } = render("comment:cleared");
    act(() => result.current.keep("Saved while a read is out"));
    await act(async () => vi.advanceTimersByTimeAsync(UNSENT_DELAY_MS));
    unmount();
    expect(outboxPlaces()).toBe(before + 1);
    act(() => client.clear());
    expect(outboxPlaces()).toBe(before);
  });

  it("keeps a field's place in the outbox when React shows it twice, as StrictMode does", () => {
    const strict = (children: ReactNode) => (
      <StrictMode>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </StrictMode>
    );
    const hook = renderHook(() => useUnsentText(subject, "reason:strict"), undefined, strict);
    mounted.push(hook.unmount);
    act(() => hook.result.current.keep("Typed under StrictMode"));
    window.dispatchEvent(new Event("pagehide"));
    const call = vi
      .mocked(apiFetch)
      .mock.calls.find(
        ([name, input]) =>
          name === "save-unsent-text" && (input as { place: string }).place === "reason:strict",
      );
    expect(call?.[2]).toMatchObject({ keepalive: true });
  });
});
