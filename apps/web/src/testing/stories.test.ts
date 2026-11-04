import { describe, expect, it } from "vitest";
import { ASK_MS } from "@/components/case/case-facts";
import { SETTLE_MS } from "@/components/case/decision-panel";
import { REPLAN_MS } from "@/components/imports/import-job";
import { REASON_REST_MS } from "@/components/selection/bulk-decide";
import { DWELL_MS } from "@/hooks/use-dwell-read";
import { SEARCH_MS } from "@/lib/case-list";
import { LIVE_CHECKS_DELAY_MS } from "@/lib/live-checks";
import { CHECK_MS } from "@/lib/process-check";
import { QUIET_MS } from "./stories";

describe("settled", () => {
  // A story's "nothing more was sent" holds only if a send the client delays lands inside the
  // quiet it waits for, so the quiet outlasts every delay before a send (quality C-16).
  it.each([
    ["live checks", LIVE_CHECKS_DELAY_MS],
    ["a process draft's check", CHECK_MS],
    ["bulk decide's reason", REASON_REST_MS],
    ["the decision's dry run", SETTLE_MS],
    ["a case fact's dry run", ASK_MS],
    ["an import's plan", REPLAN_MS],
    ["the inbox's read on dwell", DWELL_MS],
    ["the case list's search", SEARCH_MS],
  ])("waits longer than %s rest before sending (%i ms)", (_, delay) => {
    expect(QUIET_MS).toBeGreaterThan(delay);
  });
});
