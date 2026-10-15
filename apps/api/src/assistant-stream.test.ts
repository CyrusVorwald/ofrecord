import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

/**
 * The assistant's turn followed as server-sent events (docs/api-surface.md, The assistant): the
 * rounds, the reads, and the text as it is written, then the stored turn with its citations once
 * the server has kept it, served here by the committed replies.
 */
describe.skipIf(!hasDatabase())("following the assistant's turn", () => {
  let t: TestApp;
  let at: { project_id: string; case_id: string };
  beforeAll(async () => {
    t = await testApp();
    await t.harness.installPurchaseRequest();
    const started = await t.harness.purchaseToApproval({ vendor: "Streamed vendor" });
    const c = started.case as { id: string; project_id: string };
    at = { project_id: c.project_id, case_id: c.id };
  });
  afterAll(() => t.close());

  /** The events of one stream, each its name and data. */
  const events = (text: string) =>
    text
      .split("\n\n")
      .filter((chunk) => chunk.trim())
      .map((chunk) => {
        const name = /^event: (.*)$/m.exec(chunk)?.[1] ?? "";
        const data = /^data: (.*)$/m.exec(chunk)?.[1] ?? "null";
        return { name, data: JSON.parse(data) };
      });
  const ask = async (person: "approver", body: Record<string, unknown>) =>
    t.app.request("/api/v1/conversations/ask/stream", {
      method: "POST",
      headers: await t.headersFor(person),
      body: JSON.stringify(body),
    });

  it("streams each read, the rounds, and the text, then the stored turn with its citations", async () => {
    const response = await ask("approver", { scope_kind: "case", ...at, text: "What is missing?" });
    expect(response.headers.get("content-type")).toMatch(/^text\/event-stream/);
    const got = events(await response.text());
    const names = got.map((e) => e.name);
    expect(names[0]).toBe("work");
    expect(names).toContain("round");
    expect(names.at(-1)).toBe("done");
    const text = got
      .filter((e) => e.name === "text")
      .map((e) => e.data.delta)
      .join("");
    const done = got.at(-1)?.data as {
      turns: { role: string; text: string; citations: unknown[] }[];
    };
    expect(done.turns[1]?.text).toBe(text);
    expect(done.turns[1]?.citations.length).toBeGreaterThan(0);
  });

  it("answers an error event in the API's shape where the assistant is off, and 401 signed out", async () => {
    await t.harness.run("update-organization-settings", "admin", { assistant_enabled: false });
    const got = events(
      await (await ask("approver", { scope_kind: "case", ...at, text: "Hi" })).text(),
    );
    expect(got).toEqual([
      {
        name: "error",
        data: {
          error: {
            code: "not_permitted",
            message:
              "The assistant is off for your organization. An administrator can turn it on in Settings.",
            request_id: expect.any(String),
          },
        },
      },
    ]);
    await t.harness.run("update-organization-settings", "admin", { assistant_enabled: null });
    const anonymous = await t.app.request("/api/v1/conversations/ask/stream", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(anonymous.status).toBe(401);
  });
});
