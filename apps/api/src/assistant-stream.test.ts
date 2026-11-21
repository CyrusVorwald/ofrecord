import { createHarness, reserveTurn, sql } from "@ofrecord/service/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "./caller.ts";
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
  afterAll(() => t?.close());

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
    const response = await ask("approver", {
      scope: { kind: "case", ...at },
      text: "What is missing?",
    });
    expect(response.headers.get("content-type")).toMatch(/^text\/event-stream/);
    const got = events(await response.text());
    const names = got.map((e) => e.name);
    expect(names[0]).toBe("turn");
    expect(names[1]).toBe("work");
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

  it("streams the case brief as it is written, then the stored brief", async () => {
    const response = await t.app.request(
      `/api/v1/projects/${at.project_id}/cases/${at.case_id}/briefs/stream`,
      { method: "POST", headers: await t.headersFor("approver"), body: "{}" },
    );
    const got = events(await response.text());
    const names = got.map((e) => e.name);
    expect(names[0]).toBe("turn");
    expect(names).toContain("text");
    expect(names.at(-1)).toBe("done");
    expect((got.at(-1)?.data as { draft?: { kind: string } } | undefined)?.draft?.kind).toBe(
      "analysis",
    );
  });

  it("answers an error event in the API's shape where the assistant is off, and 401 signed out", async () => {
    await t.harness.run("update-organization-settings", "admin", { assistant_enabled: false });
    const got = events(
      await (await ask("approver", { scope: { kind: "case", ...at }, text: "Hi" })).text(),
    ).slice(1);
    expect(got).toEqual([
      {
        name: "error",
        data: {
          status: 403,
          error: {
            code: "not_permitted",
            message:
              "The assistant is off for your organization. An administrator can turn it on in Settings.",
            request_id: null,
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
    // A body that is not JSON is refused as every route refuses it, not read as no input.
    const malformed = await t.app.request("/api/v1/conversations/ask/stream", {
      method: "POST",
      headers: await t.headersFor("approver"),
      body: "{not json",
    });
    expect(malformed.status).toBe(400);
  });

  /** The turn's id its first event names. */
  const turnIdOf = (first: { data: unknown } | undefined) =>
    String((first?.data as { turn_id?: string } | undefined)?.turn_id);

  /** Reads a response's events until `enough` holds of them, then drops the connection. */
  async function readThenDrop(
    response: Response,
    enough: (got: { name: string; data: unknown }[]) => boolean,
  ) {
    const reader = (response.body as ReadableStream<Uint8Array>)
      .pipeThrough(new TextDecoderStream())
      .getReader();
    let text = "";
    let got: { name: string; data: unknown }[] = [];
    while (!enough(got)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += value;
      got = events(text.slice(0, text.lastIndexOf("\n\n") + 2));
    }
    await reader.cancel();
    return { got, lastId: Number(/id: (\d+)\n(?![\s\S]*id: )/.exec(text)?.[1] ?? 0) };
  }
  const reattach = async (turnId: string, lastId: number) =>
    t.app.request(`/api/v1/conversations/turns/${turnId}/stream`, {
      headers: { ...(await t.headersFor("approver")), "last-event-id": String(lastId) },
    });
  /** Read through the app, whose deployment serves the assistant, as the person's page reads it. */
  const read = async (path: string) =>
    (await t.app.request(`/api/v1${path}`, { headers: await t.headersFor("approver") })).json();
  const turnsOf = async (conversationId: string) =>
    ((await read(`/conversations/${conversationId}`)) as { turns: unknown[] }).turns.length;

  it("finishes a turn whose connection dropped, and a client coming back hears what it missed, then the answer, kept once", async () => {
    const first = await ask("approver", {
      scope: { kind: "case", ...at },
      text: "Dropped question?",
    });
    const { got, lastId } = await readThenDrop(first, (e) => e.some((x) => x.name === "work"));
    const turnId = turnIdOf(got[0]);
    const back = events(await (await reattach(turnId, lastId)).text());
    expect(back.at(-1)?.name).toBe("done");
    const done = back.at(-1)?.data as { conversation: { id: string }; turns: { text: string }[] };
    // What came after the last event heard, then the end: never a reread of what was heard.
    expect(back.filter((e) => e.name === "turn")).toEqual([]);
    expect(await turnsOf(done.conversation.id)).toBe(2);
    // Coming back again after the end hears the end alone, and nothing is stored twice.
    const again = events(await (await reattach(turnId, 0)).text());
    expect(again.at(-1)?.name).toBe("done");
    expect(await turnsOf(done.conversation.id)).toBe(2);
  });

  it("ends a turn stopped on purpose with the turn it kept", async () => {
    const listed = async () =>
      ((await read(`/conversations?case_id=${at.case_id}`)) as { items: unknown[] }).items.length;
    const before = await listed();
    const first = await ask("approver", { scope: { kind: "case", ...at }, text: "Stop me." });
    const { got } = await readThenDrop(first, (e) => e.length >= 1);
    const turnId = turnIdOf(got[0]);
    const stopped = await t.app.request(`/api/v1/conversations/turns/${turnId}/stop`, {
      method: "POST",
      headers: await t.headersFor("approver"),
      body: "{}",
    });
    expect(stopped.status).toBe(202);
    const back = events(await (await reattach(turnId, 0)).text());
    expect(back.at(-1)?.name).toBe("stopped");
    // Kept as Claude keeps a stopped answer: the person's words, then what it did so far.
    const kept = back.at(-1)?.data as { turns: { role: string; text: string }[] };
    expect(kept.turns.map((x) => [x.role, x.text.length > 0])).toEqual([
      ["person", true],
      ["assistant", true],
    ]);
    expect(kept.turns[0]?.text).toBe("Stop me.");
    expect(await listed()).toBe(before + 1);
  });

  it("serves one turn to two tabs at once, each hearing it whole and the answer stored once", async () => {
    const first = await ask("approver", { scope: { kind: "case", ...at }, text: "Two tabs?" });
    const reader = (first.body as ReadableStream<Uint8Array>)
      .pipeThrough(new TextDecoderStream())
      .getReader();
    let rest = "";
    while (!events(rest.slice(0, rest.lastIndexOf("\n\n") + 2)).length)
      rest += (await reader.read()).value ?? "";
    const turnId = turnIdOf(events(rest.slice(0, rest.indexOf("\n\n") + 2))[0]);
    const second = reattach(turnId, 0);
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      rest += value;
    }
    const one = events(rest);
    const two = events(await (await second).text());
    const text = (got: typeof one) =>
      got
        .filter((e) => e.name === "text")
        .map((e) => (e.data as { delta: string }).delta)
        .join("");
    const doneOne = one.at(-1)?.data as { conversation: { id: string }; turns: { text: string }[] };
    const doneTwo = two.at(-1)?.data as typeof doneOne;
    expect(doneTwo.turns[1]?.text).toBe(doneOne.turns[1]?.text);
    expect(text(one)).toBe(doneOne.turns[1]?.text);
    expect(await turnsOf(doneOne.conversation.id)).toBe(2);
  });

  it("lets no one else follow or stop a turn, in the Organization or outside it, and the turn still ends (A-8)", async () => {
    const first = await ask("approver", { scope: { kind: "case", ...at }, text: "Mine alone?" });
    const { got } = await readThenDrop(first, (e) => e.length >= 1);
    const turnId = turnIdOf(got[0]);
    const other = await createHarness({ publicUrl: t.profile.publicUrl });
    try {
      const signedIn = await t.service.signIn({
        organizationSlug: other.slug,
        claims: { issuer: "https://idp.test", subject: "approver" },
      });
      const session = await t.service.sessions.create({ signedIn, channel: "web" });
      const outsider = {
        cookie: `${SESSION_COOKIE}=${session.token}`,
        "content-type": "application/json",
      };
      for (const headers of [await t.headersFor("reviewer"), outsider]) {
        const follow = await t.app.request(`/api/v1/conversations/turns/${turnId}/stream`, {
          headers,
        });
        expect(follow.status).toBe(404);
        const stop = await t.app.request(`/api/v1/conversations/turns/${turnId}/stop`, {
          method: "POST",
          headers,
          body: "{}",
        });
        expect(stop.status).toBe(404);
      }
    } finally {
      await other.close();
    }
    const back = events(await (await reattach(turnId, 0)).text());
    expect(back.at(-1)?.name).toBe("done");
  });

  it("ends a fourth turn while three are worked with a 429 error event, as any refusal of the operation (A-7)", async () => {
    const places = [1, 2, 3].map(() => reserveTurn(t.harness.people.approver.id));
    try {
      const response = await ask("approver", { scope: { kind: "case", ...at }, text: "A fourth?" });
      const got = events(await response.text());
      expect(got.map((e) => e.name)).toEqual(["turn", "error"]);
      expect(got[1]?.data).toMatchObject({
        status: 429,
        error: {
          code: "too_many_requests",
          message: "Three answers are already being worked for you. Wait for one to finish.",
        },
      });
      // The case brief takes a place the same way, in its own prepare.
      const brief = await t.app.request(
        `/api/v1/projects/${at.project_id}/cases/${at.case_id}/briefs/stream`,
        { method: "POST", headers: await t.headersFor("approver"), body: "{}" },
      );
      expect(events(await brief.text()).at(-1)?.data).toMatchObject({
        status: 429,
        error: { code: "too_many_requests" },
      });
    } finally {
      for (const release of places) release();
    }
  });

  /** Asks with an idempotency key, as the page asks so a dropped request is retried safely. */
  const askKeyed = async (key: string, body: Record<string, unknown>) =>
    t.app.request("/api/v1/conversations/ask/stream", {
      method: "POST",
      headers: { ...(await t.headersFor("approver")), "idempotency-key": key },
      body: JSON.stringify(body),
    });

  it("stores the turn the stream names, and a retry with its key answers that turn without working it again (F-1)", async () => {
    const body = { scope: { kind: "case", ...at }, text: "Keyed question?" };
    const key = crypto.randomUUID();
    const first = events(await (await askKeyed(key, body)).text());
    const done = first.at(-1)?.data as {
      conversation: { id: string };
      turns: { id: string; role: string; status: string; text: string }[];
    };
    expect(first.at(-1)?.name).toBe("done");
    // The turn the first event names is the answer stored.
    expect(turnIdOf(first[0])).toBe(done.turns[1]?.id);
    expect(done.turns[1]?.status).toBe("completed");
    const again = events(await (await askKeyed(key, body)).text());
    expect(again.at(-1)?.name).toBe("done");
    expect(again.filter((e) => e.name === "work")).toEqual([]);
    expect((again.at(-1)?.data as typeof done | undefined)?.turns).toEqual(done.turns);
    expect(await turnsOf(done.conversation.id)).toBe(2);
  });

  it("answers a retry with its key in_flight while the turn it stored still runs (F-1)", async () => {
    const body = { scope: { kind: "case", ...at }, text: "Still running?" };
    const ended = events(await (await askKeyed(crypto.randomUUID(), body)).text());
    const conversationId = (ended.at(-1)?.data as { conversation: { id: string } } | undefined)
      ?.conversation.id;
    // A turn of the same request still running under another key, as one whose stream dropped.
    const key = crypto.randomUUID();
    await t.harness.sql("approver", async (tx) => {
      const hashed = await tx.execute(
        sql`SELECT request_hash FROM conversation_turns
             WHERE conversation_id = ${conversationId} AND request_hash IS NOT NULL`,
      );
      const hash = (hashed.rows[0] as { request_hash: string }).request_hash;
      await tx.execute(
        sql`INSERT INTO conversation_turns (id, organization_id, conversation_id, role, status, text,
              request_key, request_hash, started_at, created_by_actor_id)
            SELECT ${crypto.randomUUID()}, organization_id, id, 'assistant', 'running', '', ${key},
              ${hash}, now(), owner_actor_id
              FROM conversations WHERE id = ${conversationId}`,
      );
    });
    const got = events(await (await askKeyed(key, body)).text());
    expect(got.map((e) => e.name)).toEqual(["turn", "error"]);
    expect(got[1]?.data).toMatchObject({ status: 409, error: { code: "in_flight" } });
  });

  it("refuses a stream asked with a token that no longer works 401 with the bearer challenge (A-25)", async () => {
    for (const [path, method] of [
      ["/api/v1/conversations/ask/stream", "POST"],
      ["/api/v1/conversations/turns/01a13f9e-0000-7000-8000-000000000000/stream", "GET"],
    ] as const) {
      const response = await t.app.request(path, {
        method,
        headers: { authorization: "Bearer no-longer-works", "content-type": "application/json" },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe('Bearer error="invalid_token"');
      expect(await response.json()).toMatchObject({
        error: { code: "not_signed_in", message: "This token no longer works. Ask for a new one." },
      });
    }
  });

  it("answers a turn it does not know, or another person's, as not found", async () => {
    const response = await reattach("01a13f9e-0000-7000-8000-000000000000", 0);
    expect(response.status).toBe(404);
  });
});

/** Quality api A-4: a shutdown ended every other long response, and left the assistant's open. */
describe.skipIf(!hasDatabase())("the assistant's turn when the process stops", () => {
  it("ends a stream open when the app closes with the restarting error", async () => {
    const t = await testApp();
    try {
      await t.harness.installPurchaseRequest();
      const started = await t.harness.purchaseToApproval({ vendor: "Restarted vendor" });
      const c = started.case as { id: string; project_id: string };
      const response = await t.app.request("/api/v1/conversations/ask/stream", {
        method: "POST",
        headers: await t.headersFor("approver"),
        body: JSON.stringify({
          scope: { kind: "case", project_id: c.project_id, case_id: c.id },
          text: "Still there?",
        }),
      });
      const reader = (response.body as ReadableStream<Uint8Array>)
        .pipeThrough(new TextDecoderStream())
        .getReader();
      let text = "";
      while (!text.includes("event: turn")) text += (await reader.read()).value ?? "";
      const closing = t.close();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += value;
      }
      await closing;
      const last = text.trim().split("\n\n").at(-1) ?? "";
      expect(/^event: (.*)$/m.exec(last)?.[1]).toBe("error");
      expect(JSON.parse(/^data: (.*)$/m.exec(last)?.[1] ?? "null")).toMatchObject({
        status: 503,
        error: { code: "unavailable", message: "OfRecord is restarting. Ask again." },
      });
    } finally {
      await t.close();
    }
  });
});
