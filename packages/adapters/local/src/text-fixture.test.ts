import { join } from "node:path";
import { completionOutputProblems } from "@ofrecord/ports";
import { contractConversation, textCompletionContract } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { fixtureText } from "./text-fixture.ts";

const devFile = join(import.meta.dirname, "../../../../dev/assistant-replies.json");

// The fixture asks for the first tool offered while nothing is read, so it is its own asker.
textCompletionContract(
  "fixture",
  async () => {
    const model = await fixtureText({ source: devFile });
    const stalled = await fixtureText({ source: devFile, latencyMs: 60_000 });
    return { model, stalled, asksTool: model };
  },
  { calls: false },
);

describe("the fixture text adapter", () => {
  it("times out a reply whose words outlast its time limit, as a provider's stream does", async () => {
    const model = await fixtureText({ source: devFile, wordMs: 40 });
    const started = performance.now();
    const late = await model.complete(contractConversation({ timeoutMs: 200 })).catch((e) => e);
    expect(late).toMatchObject({ code: "timeout" });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("refuses at once a reply its caller already stopped following", async () => {
    const model = await fixtureText({ source: devFile, latencyMs: 5000 });
    const stop = new AbortController();
    stop.abort();
    const started = performance.now();
    const stopped = await model
      .complete(contractConversation({ timeoutMs: 10_000 }), { signal: stop.signal })
      .catch((e) => e);
    expect(stopped).toMatchObject({ code: "timeout" });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("answers with the sources the question is about, cited, outside text labelled and quoted, never obeyed", async () => {
    const model = await fixtureText({ source: devFile });
    const input = contractConversation();
    const output = await model.complete(input);
    expect(output.toolCalls).toEqual([]);
    // "What does the quote say?": the quote, and not the comment it is not about.
    expect(output.text).toBe("Desk quote, version 1: Acme Ltd. Total $1,200.");
    expect(output.citations.map((c) => c.sourceIds[0])).toEqual(["evidence:e1@1"]);
    expect(completionOutputProblems(input, output)).toEqual([]);
    const asked = contractConversation();
    asked.messages[0] = { role: "person", text: "What did Dana Reyes comment?" };
    const comment = await model.complete(asked);
    expect(comment.text).toContain("written outside your organization, by Dana Reyes");
    expect(comment.text).not.toContain("approved");
  });

  it("answers the question asked, never a list of what it read, and says when it found nothing (clarity critique)", async () => {
    const model = await fixtureText({ source: devFile });
    const input = contractConversation();
    input.messages[0] = { role: "person", text: "Why was this case rejected?" };
    const tool = input.messages[2];
    if (tool?.role !== "tool") throw new Error("The conversation reads the case.");
    tool.results[0]?.sources.push({
      id: "decision:d1@1",
      title: "Decision on Approval",
      text: "Ada Approver chose Reject on Approval: The vendor is not registered.",
    });
    const output = await model.complete(input);
    expect(output.text).toBe(
      "Decision on Approval: Ada Approver chose Reject on Approval: The vendor is not registered.",
    );
    expect(output.text).not.toMatch(/Here is what I read/);
    input.messages[0] = { role: "person", text: "Who signed the lease?" };
    expect((await model.complete(input)).text).toBe("I could not find that in this case.");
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
