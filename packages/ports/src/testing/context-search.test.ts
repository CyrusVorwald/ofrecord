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
