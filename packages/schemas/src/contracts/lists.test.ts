import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { contracts } from "./index.ts";

/**
 * A list pages unless something enforces a cap on its length (docs/api-surface.md, REST
 * conventions; quality schemas A-16). Each read that answers `items` with no `next_cursor` is here,
 * with what holds it. A new one fails until it pages or names its cap.
 */
const unpaged: Record<string, string> = {
  // Closed lists.
  "list-templates": "the templates OfRecord ships",
  "list-calendar-connections": "one per calendar provider",
  "list-context-accounts": "one per context provider the deployment configures",
  // The caller's own, one per thing a unique constraint names.
  "list-view-preferences": "one per list, view_preferences_reader_list_unique",
  "list-favorite-views": "one per View, view_favorites_reader_view_unique",
  "list-view-subscriptions": "one per View, view_subscriptions_reader_view_unique",
  "list-unsent-texts": "one per place on one subject, unsent_texts_place_unique",
  "list-chat-identities": "one live per chat account, chat_identities_account_unique",
  "list-version-drafts": "one per other member, unsent_texts_place_unique",
  // One page's or one meeting's, one per thing a unique constraint names.
  "list-view-tabs": "one per shared View on the page, view_tabs_view_*_unique",
  "list-platform-summaries": "one per source and content, platform_summaries_*_unique",
  // A cap the server holds and the contract names.
  "list-inbox-reminders": "the newest 50, one per assignment",
  "list-calendar-events": "the next 14 days of each connected calendar",
  // A search's best, a lookup by ids, a count: no list to page.
  "list-reference-targets": "a search's best 50",
  "search-records": "a search's best, up to its limit",
  "search-cases": "a search's best, up to its limit",
  "get-records-by-ids": "the ids asked for, at most 200",
  "find-unlinked-mentions": "the blocks sent, each at most once",
  "count-record-values": "one per value counted",
  "count-case-values": "one per value counted",
};

const answersItems = (output: z.ZodType) => {
  const shape = (output as { shape?: Record<string, unknown> }).shape;
  return shape !== undefined && "items" in shape ? Object.keys(shape) : null;
};

describe("a list's answer", () => {
  it("pages, or is a list whose length something holds, named", () => {
    const found = contracts.flatMap((c) => {
      const keys = answersItems(c.output);
      return c.kind === "read" && keys && !keys.includes("next_cursor") ? [c.name] : [];
    });
    expect(found.sort()).toEqual(Object.keys(unpaged).sort());
  });
});
