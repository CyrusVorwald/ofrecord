import { describe, expect, it } from "vitest";
import { channelWords } from "./channel-words.ts";

describe("channelWords", () => {
  it("says every channel's words, an MCP client by its name in words, an App by nothing", () => {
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
    expect(channelWords("mcp:claude-code")).toBe("through claude code");
    expect(channelWords("app:expense-sync")).toBe("");
  });

  it("says a channel it does not know as it is, so none is hidden", () => {
    expect(channelWords("fax")).toBe("fax");
  });
});
