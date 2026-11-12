import { describe, expect, it } from "vitest";
import { channelName, channelWords } from "./channel-words.ts";

describe("channelWords", () => {
  it("says every channel's words and column name, a client by the name given or its slug in words, an App by nothing after the verb and App in a column", () => {
    expect(channelWords("web")).toBe("");
    expect(channelWords("system")).toBe("");
    expect(channelWords("check")).toBe("");
    expect(channelWords("email")).toBe("by email");
    expect(channelWords("api")).toBe("through the API");
    expect(channelWords("assistant")).toBe("through the assistant");
    expect(channelWords("import")).toBe("by import");
    expect(channelWords("fac")).toBe("from the FAC");
    expect(channelWords("teams")).toBe("in Teams");
    expect(channelWords("slack")).toBe("in Slack");
    expect(channelWords("mcp:claude-code", "Claude Code")).toBe("through Claude Code");
    expect(channelWords("mcp:claude-code")).toBe("through claude code");
    expect(channelWords("api:zapier")).toBe("through zapier");
    expect(channelWords("api:zapier", "Zapier")).toBe("through Zapier");
    expect(channelWords("app:expense-sync")).toBe("");

    expect(channelName("web")).toBe("Web");
    expect(channelName("system")).toBe("OfRecord");
    expect(channelName("check")).toBe("Check");
    expect(channelName("email")).toBe("Email");
    expect(channelName("api")).toBe("API");
    expect(channelName("assistant")).toBe("Assistant");
    expect(channelName("import")).toBe("Import");
    expect(channelName("fac")).toBe("FAC");
    expect(channelName("teams")).toBe("Teams");
    expect(channelName("slack")).toBe("Slack");
    expect(channelName("mcp:claude-code")).toBe("claude code");
    expect(channelName("api:zapier")).toBe("zapier");
    expect(channelName("app:expense-sync")).toBe("App");
    expect(channelName("mcp:claude-code", "Claude Code")).toBe("Claude Code");
    expect(channelName("api:zapier", "Zapier")).toBe("Zapier");
    // A listed channel and an App ignore a client's name.
    expect(channelName("web", "Claude Code")).toBe("Web");
    expect(channelName("app:expense-sync", "X")).toBe("App");
  });

  it("says a channel the list does not hold as it is, so none is hidden", () => {
    // @ts-expect-error a channel the list does not hold is refused by the type
    expect(channelWords("fax")).toBe("fax");
    // @ts-expect-error the same for a column
    expect(channelName("fax")).toBe("fax");
  });
});
