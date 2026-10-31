import { describe, expect, it } from "vitest";
import { mergeParts, threadParts, threadText } from "../context-source.ts";
import { contextSearchContract, memoryContextSearch } from "./context-search.ts";

const item = (source: string, id: string, title: string) => ({
  source,
  kind: source === "outlook" ? ("mail_thread" as const) : ("chat_thread" as const),
  externalId: id,
  url: `https://${source}.example/${id}`,
  title,
  text: `${title}, about the retention review.`,
  author: { name: "Dana Pike", address: "dana@cedarpike.example" },
  occurredAt: new Date("2026-10-02T14:05:00Z"),
  outside: true,
});

contextSearchContract("memory context search", async () => {
  const port = memoryContextSearch([
    item("outlook", "a", "Certificate of insurance"),
    item("teams", "b", "Second quote"),
  ]);
  return {
    port,
    grant: { refreshToken: "refresh-search" },
    query: "retention",
    source: "outlook",
    ended: { refreshToken: "ended" },
    remove: async () => {
      port.items.splice(0, port.items.length, ...port.items.filter((i) => i.source !== "outlook"));
    },
  };
});

describe("a thread's messages", () => {
  const m = (id: string, at: string, text: string) => ({ id, at, text });

  it("writes them oldest first, each by its id, and reads them back", () => {
    const parts = [
      m("<b@x>", "2026-10-02T16:30:00Z", "From: B\n\nSecond."),
      m("<a@x>", "2026-10-02T14:05:00Z", "From: A\n\nFirst.\n\n---\n\nquoted"),
    ];
    const text = threadText(parts);
    expect(text.indexOf("First.")).toBeLessThan(text.indexOf("Second."));
    expect(threadParts(text)).toEqual([parts[1], parts[0]]);
    expect(threadParts("Plain text, no messages.")).toEqual([]);
  });

  it("orders messages sent at one instant by their ids' code units, never by locale", () => {
    const at = "2026-10-02T14:05:00Z";
    const parts = [m("<a@x>", at, "Lower."), m("<B@x>", at, "Upper.")];
    expect(threadParts(threadText(parts)).map((p) => p.id)).toEqual(["<B@x>", "<a@x>"]);
  });

  it("merges two reads so neither loses a message, the newer read's words for one both hold", () => {
    const stored = [m("<a@x>", "1", "A"), m("<b@x>", "2", "B old")];
    const merged = mergeParts(stored, [m("<b@x>", "2", "B new"), m("<c@x>", "3", "C")]);
    expect(merged.map((p) => `${p.id}:${p.text}`)).toEqual(["<a@x>:A", "<b@x>:B new", "<c@x>:C"]);
    expect(mergeParts(stored, [m("<b@x>", "2", "B old")])).toHaveLength(2);
  });
});
