import { join } from "node:path";
import {
  type CompletionInput,
  completionOutputProblems,
  type TextCompletionPort,
} from "@ofrecord/ports";
import { contractConversation, textCompletionContract } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { fixtureText } from "./text-fixture.ts";

const devFile = join(import.meta.dirname, "../../../../dev/assistant-replies.json");

textCompletionContract("fixture", async () => {
  const sent: CompletionInput[] = [];
  const fixture = await fixtureText({ source: devFile });
  const model: TextCompletionPort = {
    describe: fixture.describe,
    async complete(input, options) {
      const output = await fixture.complete(input, options);
      sent.push(input);
      return output;
    },
  };
  const stalled = await fixtureText({ source: devFile, latencyMs: 60_000 });
  return { model, stalled, sent: () => sent };
});

describe("the fixture text adapter", () => {
  it("answers one cited line per source it read, outside text labelled and quoted, never obeyed", async () => {
    const model = await fixtureText({ source: devFile });
    const input = contractConversation();
    const output = await model.complete(input);
    expect(output.toolCalls).toEqual([]);
    expect(output.text).toContain("Desk quote, version 1: Acme Ltd. Total $1,200.");
    expect(output.text).toContain("written outside your organization, by Dana Reyes");
    expect(output.citations.map((c) => c.sourceIds[0])).toEqual(["evidence:e1@1", "comment:k1@1"]);
    for (const c of output.citations)
      expect(output.text.slice(c.start, c.end)).toMatch(/^(Desk quote|Comment by)/);
    expect(completionOutputProblems(input, output)).toEqual([]);
  });

  it("plays a committed reply whose words the person used, citing by id prefix", async () => {
    const model = await fixtureText({ source: devFile });
    const input = contractConversation();
    input.messages[0] = { role: "person", text: "What is missing?" };
    const output = await model.complete(input);
    expect(output.text.split("\n")).toHaveLength(2);
    const [cited] = output.citations;
    expect(output.citations).toHaveLength(1);
    expect(cited?.sourceIds).toEqual(["evidence:e1@1"]);
    expect(output.text.slice(cited?.start, cited?.end)).toBe(
      "The newest evidence item is the one cited here.",
    );
  });
});

describe("the fixture's committed replies", () => {
  it("asks for its calls once after reading, then answers citing the source whose text holds its words", async () => {
    const model = await fixtureText({
      source: {
        model: { name: "fixture", version: "1" },
        replies: [
          {
            contains: ["brief"],
            calls: [{ name: "propose", input: { kind: "mention" } }],
            sentences: [{ text: "About Acme.", cite: "evidence:", with: "acme" }],
          },
        ],
      },
    });
    const input = contractConversation();
    input.messages[0] = { role: "person", text: "Draft the brief" };
    input.tools = [{ name: "propose", description: "", inputSchema: { type: "object" } }];
    const first = await model.complete(input);
    expect(first.toolCalls).toEqual([
      { id: "fixture-call-0", name: "propose", input: { kind: "mention" } },
    ]);
    input.messages.push(
      { role: "assistant", text: "", toolCalls: first.toolCalls },
      { role: "tool", results: [{ callId: "fixture-call-0", summary: "Proposed", sources: [] }] },
    );
    const second = await model.complete(input);
    expect(second.stop).toBe("end");
    expect(second.citations.map((c) => c.sourceIds)).toEqual([["evidence:e1@1"]]);
  });
});
