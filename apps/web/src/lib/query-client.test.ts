import { CancelledError, QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { keys } from "./keys";
import { createQueryClient, despiteCancel, LoaderQueryClient } from "./query-client";

/** A read that takes the request's signal, as every read of the app's does, answering its call's number. */
const counted = () => {
  let calls = 0;
  return {
    calls: () => calls,
    options: {
      queryKey: ["counted"],
      queryFn: ({ signal }: { signal: AbortSignal }) => {
        calls += 1;
        const call = calls;
        return new Promise<number>((resolve, reject) => {
          const timer = setTimeout(() => resolve(call), 5);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
          });
        });
      },
    },
  };
};

/** Waits on the read as a loader does while the only component watching it unmounts. */
function awaitWhileWatcherLeaves(
  client: QueryClient,
  options: ReturnType<typeof counted>["options"],
) {
  const unsubscribe = new QueryObserver(client, options).subscribe(() => undefined);
  const loading = client.ensureQueryData(options);
  unsubscribe();
  return loading;
}

describe("LoaderQueryClient", () => {
  it("fails a loader's read that a leaving component cancelled, without it", async () => {
    const read = counted();
    await expect(awaitWhileWatcherLeaves(new QueryClient(), read.options)).rejects.toBeInstanceOf(
      CancelledError,
    );
  });

  it("asks a cancelled read again, so the loader gets its answer", async () => {
    const read = counted();
    await expect(awaitWhileWatcherLeaves(new LoaderQueryClient(), read.options)).resolves.toBe(2);
    expect(read.calls()).toBe(2);
  });
});

describe("despiteCancel", () => {
  it("passes a refusal through at once", async () => {
    let calls = 0;
    const refused = new Error("refused");
    await expect(
      despiteCancel(() => {
        calls += 1;
        return Promise.reject(refused);
      }),
    ).rejects.toBe(refused);
    expect(calls).toBe(1);
  });

  it("gives up after its tries", async () => {
    let calls = 0;
    await expect(
      despiteCancel(() => {
        calls += 1;
        return Promise.reject(new CancelledError());
      }, 3),
    ).rejects.toBeInstanceOf(CancelledError);
    expect(calls).toBe(3);
  });
});

describe("createQueryClient", () => {
  it("a read answered two minutes ago is not read again when a component mounts", () => {
    const client = createQueryClient();
    const queryKey = keys.inboxCount();
    client.setQueryData(queryKey, 3, { updatedAt: Date.now() - 2 * 60_000 });
    let calls = 0;
    const observer = new QueryObserver(client, {
      queryKey,
      queryFn: () => {
        calls += 1;
        return 4;
      },
    });
    const unsubscribe = observer.subscribe(() => undefined);
    unsubscribe();
    expect(calls).toBe(0);
  });
});
