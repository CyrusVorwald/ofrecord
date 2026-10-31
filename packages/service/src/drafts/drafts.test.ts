import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  untilWaiting,
} from "../testing/harness.ts";
import { ONLY_YOU, STALE } from "./send.ts";

/**
 * Drafts at the boundary and the gateway every outside agent passes (ADR 0013, sections 3 to 6
 * and 9; ADR 0017, sections 7 and 8), through the registry as an MCP client and the person's own
 * web session call it.
 */

interface Drafted {
  draft: { id: string; status: string; why: string[]; url: string; reason: string | null };
}
interface Detail {
  id: string;
  status: string;
  edited: boolean;
  base_version: number | null;
  case_version: number | null;
  stale_changes: string[] | null;
  fields: { field: string; kind: string; value: unknown; included: boolean }[];
  provenance: { field: string; spans: { start: number; end: number; by: string }[] }[];
  decision: { effect: string; rule: { layer: string; kind: string } };
}

describe.skipIf(!hasDatabase())("drafts and the gateway for outside agents", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    // The claims these tests draft need a pool of two: a pool of the approver alone offers none
    // (only-you, wave 7 core-loop).
    await h.installPurchaseRequest();
    await h.grantRole("admin", "Approver");
  });
  afterAll(() => h?.close());

  const mcp = { channel: "mcp:claude-code" as const };
  const web = { channel: "web" as const };
  const comment = (caseId: string, body: string) => ({ case_id: caseId, body });

  it("acts on a structured internal write and records the rule that let it through", async () => {
    const c = await h.purchaseToApproval();
    const answer = await h.runFull(
      "claim-assignment",
      "approver",
      { project_id: h.organization.projectId, case_id: c.case.id, requirement_id: "approval" },
      mcp,
    );
    expect(answer.status).toBe(200);
    const acted = await h.sql("admin", (tx) =>
      rows<{ detail: { operation: string; rule: { kind: string } } }>(
        tx,
        sql`SELECT detail FROM audit_events WHERE kind = 'client.acted' AND channel = 'mcp:claude-code'`,
      ),
    );
    expect(acted.map((a) => a.detail)).toContainEqual(
      expect.objectContaining({
        operation: "claim-assignment",
        rule: expect.objectContaining({ kind: "builtin" }),
      }),
    );
    const entry = await h.sql("admin", (tx) =>
      rows<{ channel: string; detail: { permission?: { rule: { layer: string } } } }>(
        tx,
        sql`SELECT channel, detail FROM case_history WHERE case_id = ${c.case.id} ORDER BY sequence DESC LIMIT 1`,
      ),
    );
    expect(entry[0]).toMatchObject({
      channel: "mcp:claude-code",
      detail: { permission: { rule: { layer: "builtin" } } },
    });
  });

  it("drafts free text, answers a retry with the same Draft, and shows it to its owner alone", async () => {
    const c = await h.purchaseToApproval();
    const first = await h.runFull<Drafted>(
      "create-comment",
      "approver",
      comment(c.case.id, "Looks right."),
      mcp,
    );
    expect(first.status).toBe(202);
    expect(first.body.draft).toMatchObject({ status: "open", why: ["text"], reason: null });
    expect(first.body.draft.url).toMatch(/\/drafts\/[0-9a-f-]{36}$/);
    const again = await h.runFull<Drafted>(
      "create-comment",
      "approver",
      comment(c.case.id, "Looks right."),
      mcp,
    );
    expect(again.body.draft.id).toBe(first.body.draft.id);
    // Nothing reached the record.
    const comments = await h.run<{ items: unknown[] }>("list-comments", "approver", {
      case_id: c.case.id,
    });
    expect(comments.items).toHaveLength(0);
    const mine = await h.run<{ items: { id: string }[] }>("list-drafts", "approver", {});
    expect(mine.items.map((d) => d.id)).toContain(first.body.draft.id);
    const theirs = await h.run<{ items: unknown[] }>("list-drafts", "reviewer", {});
    expect(theirs.items).toHaveLength(0);
    await expect(h.run("get-draft", "reviewer", { draft_id: first.body.draft.id })).rejects.toThrow(
      "That draft was not found.",
    );
    const detail = await h.run<Detail>("get-draft", "approver", { draft_id: first.body.draft.id });
    expect(detail.provenance).toEqual([
      { field: "body", spans: [{ start: 0, end: 12, by: "model" }] },
    ]);
    expect(detail.decision).toMatchObject({ effect: "draft", rule: { kind: "builtin" } });
  });

  it("sends a Draft only from its owner's own web session, as the person, naming the Draft", async () => {
    const c = await h.purchaseToApproval();
    const { body } = await h.runFull<Drafted>(
      "create-comment",
      "approver",
      comment(c.case.id, "Approved by me."),
      mcp,
    );
    const id = body.draft.id;
    const send = {
      draft_id: id,
      input: comment(c.case.id, "Approved by me."),
      base_version: null as number | null,
    };
    const detail = await h.run<Detail>("get-draft", "approver", { draft_id: id });
    send.base_version = detail.base_version;
    await expect(h.run("send-draft", "approver", send, mcp)).rejects.toThrow(ONLY_YOU);
    await expect(h.run("send-draft", "approver", send)).rejects.toThrow(ONLY_YOU);
    await expect(h.run("send-draft", "reviewer", send, web)).rejects.toThrow(
      "That draft was not found.",
    );
    await expect(
      h.run("send-draft", "approver", { ...send, input: comment(c.case.id, "Other words.") }, web),
    ).rejects.toThrow("This draft changed since the page showed it.");
    const sent = await h.run<{ draft: Detail; result: { id: string } }>(
      "send-draft",
      "approver",
      send,
      web,
    );
    expect(sent.draft.status).toBe("sent");
    const comments = await h.run<{ items: { id: string }[] }>("list-comments", "approver", {
      case_id: c.case.id,
    });
    expect(comments.items.map((x) => x.id)).toContain(sent.result.id);
    const audited = await h.auditDetails<{ id: string; drafted_via: string; edited: boolean }>(
      "draft.sent",
      id,
    );
    expect(audited[0]).toMatchObject({ id, drafted_via: "mcp:claude-code", edited: false });
    // The client's retry is answered as sent, with what sending answered.
    const retry = await h.runFull<Drafted & { draft: { result?: unknown } }>(
      "create-comment",
      "approver",
      comment(c.case.id, "Approved by me."),
      mcp,
    );
    expect(retry.body.draft).toMatchObject({ id, status: "sent" });
  });

  it("judges a Draft held from a call pinned before the email check at the newest version when it is sent (records-lists R3-N6)", async () => {
    // ADR 0015, section 2: the pin keeps its own rules for the call, not for the Draft it held.
    const input = {
      object_id: h.organization.partyObjectId,
      values: { name: "Held Co", email: ["not an address"] },
    };
    const held = await h.runFull<Drafted>("create-record", "admin", input, {
      ...mcp,
      apiVersion: "2026-10-11",
    });
    expect(held.status).toBe(202);
    const detail = await h.run<Detail>("get-draft", "admin", { draft_id: held.body.draft.id });
    const sent = await failure(
      h.run(
        "send-draft",
        "admin",
        { draft_id: held.body.draft.id, input, base_version: detail.base_version },
        web,
      ),
    );
    expect(sent.code).toBe("invalid");
    expect(sent.details.issues).toEqual([expect.objectContaining({ path: ["values", "email"] })]);
    // Discarded, so the audit read below sees only its own Draft.
    await h.run("discard-draft", "admin", { draft_id: held.body.draft.id }, web);
  });

  it("drafts a judgement, refuses a stale send until it is reviewed again, and records the Draft on the decision", async () => {
    const c = await h.purchaseToApproval();
    const decide = {
      project_id: h.organization.projectId,
      case_id: c.case.id,
      requirement_id: "approval",
      outcome: "Approve",
    };
    const { body } = await h.runFull<Drafted>("decide", "approver", decide, mcp);
    expect(body.draft.why).toEqual(["judgement"]);
    const before = await h.run<Detail>("get-draft", "approver", { draft_id: body.draft.id });
    // The Case moves on: the approver claims the Assignment in OfRecord, which adds a history entry.
    await h.run(
      "claim-assignment",
      "approver",
      { project_id: h.organization.projectId, case_id: c.case.id, requirement_id: "approval" },
      web,
    );
    const after = await h.run<Detail>("get-draft", "approver", { draft_id: body.draft.id });
    expect(after.status).toBe("stale");
    expect(after.stale_changes?.length).toBeGreaterThan(0);
    const send = { draft_id: body.draft.id, input: decide, base_version: before.base_version };
    await expect(h.run("send-draft", "approver", send, web)).rejects.toThrow(STALE);
    send.base_version = after.case_version;
    const sent = await h.run<{ draft: Detail }>("send-draft", "approver", send, web);
    expect(sent.draft.status).toBe("sent");
    const detail = await h.sql("admin", (tx) =>
      rows<{ detail: { draft?: { id: string; drafted_via: string } }; channel: string }>(
        tx,
        sql`SELECT detail, channel FROM case_history WHERE case_id = ${c.case.id} AND command = 'decide' ORDER BY sequence DESC LIMIT 1`,
      ),
    );
    expect(detail[0]).toMatchObject({
      channel: "web",
      detail: { draft: { id: body.draft.id, drafted_via: "mcp:claude-code" } },
    });
  });

  it("answers a repeated call with its Draft whatever case version it names, and a redraft after the case moved with the stale one", async () => {
    const c = await h.purchaseToApproval();
    const decide = {
      project_id: h.organization.projectId,
      case_id: c.case.id,
      requirement_id: "approval",
      outcome: "Approve",
    };
    const version = (c.case as { version: number }).version;
    const first = await h.runFull<Drafted>(
      "decide",
      "approver",
      { ...decide, expected_version: version },
      mcp,
    );
    const again = await h.runFull<Drafted>(
      "decide",
      "approver",
      { ...decide, expected_version: version },
      mcp,
    );
    expect(again.body.draft.id).toBe(first.body.draft.id);
    await h.run(
      "claim-assignment",
      "approver",
      { project_id: h.organization.projectId, case_id: c.case.id, requirement_id: "approval" },
      web,
    );
    const moved = await h.run<Detail>("get-draft", "approver", { draft_id: first.body.draft.id });
    const redrafted = await h.runFull<Drafted>(
      "decide",
      "approver",
      { ...decide, expected_version: moved.case_version },
      mcp,
    );
    expect(redrafted.body.draft).toMatchObject({ id: first.body.draft.id, status: "stale" });
  });

  it("makes a new Draft when the same act is proposed again after the first was sent and the case was returned", async () => {
    const c = await h.purchaseToApproval();
    const decide = {
      project_id: h.organization.projectId,
      case_id: c.case.id,
      requirement_id: "approval",
      outcome: "Return",
      rationale: "Fine.",
    };
    const at = (c.case as { version: number }).version;
    const first = await h.runFull<Drafted>(
      "decide",
      "approver",
      { ...decide, expected_version: at },
      mcp,
    );
    const shown = await h.run<Detail>("get-draft", "approver", { draft_id: first.body.draft.id });
    await h.run(
      "send-draft",
      "approver",
      { draft_id: first.body.draft.id, input: decide, base_version: shown.base_version },
      web,
    );
    // The requester submits again and the reviewers approve, so Approval waits once more.
    await h.decide("requester", c.case.id, "documents", "Submit");
    await h.decide("reviewer", c.case.id, "budget", "Approve");
    const later = await h.decide<{ case: { version: number } }>(
      "reviewer",
      c.case.id,
      "legal",
      "Approve",
    );
    // The same retry, at the same version, still answers the sent Draft and its fate.
    const retry = await h.runFull<Drafted>(
      "decide",
      "approver",
      { ...decide, expected_version: at },
      mcp,
    );
    expect(retry.body.draft).toMatchObject({ id: first.body.draft.id, status: "sent" });
    // Proposed again at the case's new version, it is a new Draft for the person to decide.
    const again = await h.runFull<Drafted>(
      "decide",
      "approver",
      { ...decide, expected_version: later.case.version },
      mcp,
    );
    expect(again.body.draft.id).not.toBe(first.body.draft.id);
    expect(again.body.draft.status).toBe("open");
  });

  it("makes a new Draft when the same act is proposed again after the first was discarded and the case moved", async () => {
    const c = await h.purchaseToApproval();
    const decide = {
      project_id: h.organization.projectId,
      case_id: c.case.id,
      requirement_id: "approval",
      outcome: "Approve",
    };
    const at = (c.case as { version: number }).version;
    const first = await h.runFull<Drafted>(
      "decide",
      "approver",
      { ...decide, expected_version: at },
      mcp,
    );
    await h.run("discard-draft", "approver", { draft_id: first.body.draft.id }, web);
    await h.run(
      "claim-assignment",
      "approver",
      { project_id: h.organization.projectId, case_id: c.case.id, requirement_id: "approval" },
      web,
    );
    const moved = await h.run<{ case: { version: number } }>("get-case", "approver", {
      project_id: h.organization.projectId,
      case_id: c.case.id,
    });
    const again = await h.runFull<Drafted>(
      "decide",
      "approver",
      { ...decide, expected_version: moved.case.version },
      mcp,
    );
    expect(again.body.draft.id).not.toBe(first.body.draft.id);
    expect(again.body.draft.status).toBe("open");
  });

  it("tells the owner's open pages, in the same transaction, when a Draft is sent or superseded", async () => {
    const changes = (draftId: string) =>
      h
        // The owner reads their Draft's events; row-level security shows them no one else.
        .sql("approver", (tx) =>
          rows<{ change: string }>(
            tx,
            sql`SELECT payload->>'change' AS change FROM events
                 WHERE type = 'draft.changed' AND subject_id = ${draftId} ORDER BY sequence`,
          ),
        )
        .then((found) => found.map((r) => r.change));
    // Sent from the owner's page: the event announcing it is written with the send.
    const c = await h.purchaseToApproval();
    const said = comment(c.case.id, "Sent as drafted.");
    const { body } = await h.runFull<Drafted>("create-comment", "approver", said, mcp);
    const { base_version } = await h.run<Detail>("get-draft", "approver", {
      draft_id: body.draft.id,
    });
    await h.run(
      "send-draft",
      "approver",
      { draft_id: body.draft.id, input: said, base_version },
      web,
    );
    expect(await changes(body.draft.id)).toEqual(["made", "sent"]);
    // Decided by the person directly: their open Draft of the same decision is superseded, and said so.
    const other = await h.purchaseToApproval();
    const decide = {
      project_id: h.organization.projectId,
      case_id: other.case.id,
      requirement_id: "approval",
      outcome: "Approve",
    };
    const drafted = await h.runFull<Drafted>("decide", "approver", decide, mcp);
    await h.run("decide", "approver", decide, web);
    expect(await changes(drafted.body.draft.id)).toEqual(["made", "superseded"]);
  });

  it("keeps the deployment's switch for outside clients off the assistant: an MCP judgement is refused, the assistant's is drafted", async () => {
    const c = await h.purchaseToApproval();
    const decide = {
      project_id: h.organization.projectId,
      case_id: c.case.id,
      requirement_id: "approval",
      outcome: "Approve",
    };
    h.deps.defaults.mcp_tier4_enabled = false;
    try {
      await expect(h.run("decide", "approver", decide, mcp)).rejects.toSatisfy((e: unknown) =>
        isServiceError(e, "not_permitted"),
      );
      const drafted = await h.runFull<Drafted>("decide", "approver", decide, {
        channel: "assistant",
      });
      expect(drafted.status).toBe(202);
      expect(drafted.body.draft.why).toContain("judgement");
    } finally {
      h.deps.defaults.mcp_tier4_enabled = true;
    }
  });

  it("keeps the person's edits apart from the drafter's text, from their own session only", async () => {
    const c = await h.purchaseToApproval();
    const { body } = await h.runFull<Drafted>(
      "create-comment",
      "approver",
      comment(c.case.id, "Fine."),
      mcp,
    );
    const edit = {
      draft_id: body.draft.id,
      input: comment(c.case.id, "Fine by me."),
      provenance: [
        {
          field: "body",
          spans: [
            { start: 0, end: 4, by: "model" as const },
            { start: 4, end: 11, by: "person" as const },
          ],
        },
      ],
    };
    await expect(h.run("update-draft", "approver", edit, mcp)).rejects.toThrow(
      "Only you can do this, in OfRecord.",
    );
    const edited = await h.run<
      Detail & { input: { body: string }; amended_input: { body: string } }
    >("update-draft", "approver", edit, web);
    expect(edited.edited).toBe(true);
    expect(edited.input.body).toBe("Fine.");
    expect(edited.amended_input.body).toBe("Fine by me.");
  });

  it("discards with an optional reason, which the client's retry is told", async () => {
    const c = await h.purchaseToApproval();
    const { body } = await h.runFull<Drafted>(
      "create-comment",
      "approver",
      comment(c.case.id, "Wrong vendor."),
      mcp,
    );
    await h.run(
      "discard-draft",
      "approver",
      { draft_id: body.draft.id, reason: "The vendor is wrong." },
      web,
    );
    const retry = await h.runFull<Drafted>(
      "create-comment",
      "approver",
      comment(c.case.id, "Wrong vendor."),
      mcp,
    );
    expect(retry.body.draft).toMatchObject({ status: "discarded", reason: "The vendor is wrong." });
    const events = await h.sql("approver", (tx) =>
      rows<{ kind: string }>(
        tx,
        sql`SELECT kind FROM draft_events WHERE draft_id = ${body.draft.id} ORDER BY created_at`,
      ),
    );
    expect(events.map((e) => e.kind)).toEqual(["made", "discarded"]);
  });

  it("opens any Draft for an administrator's audit, recording the opening first", async () => {
    const c = await h.purchaseToApproval();
    const { body } = await h.runFull<Drafted>(
      "create-comment",
      "approver",
      comment(c.case.id, "Audit me."),
      mcp,
    );
    await expect(
      h.run("audit-draft", "reviewer", { draft_id: body.draft.id }, web),
    ).rejects.toThrow();
    const opened = await h.run<{ owner_actor_id: string; events: unknown[] }>(
      "audit-draft",
      "admin",
      { draft_id: body.draft.id },
      web,
    );
    expect(opened.owner_actor_id).toBe(h.people.approver.id);
    expect(await h.auditDetails("draft.audit_opened", body.draft.id)).toHaveLength(1);
    // The opening names the Draft's owner as the person it was done to (owner, 22 October).
    const affected = await h.sql("system", (tx) =>
      rows<{ affected_actor_id: string | null }>(
        tx,
        sql`SELECT affected_actor_id FROM audit_events WHERE kind = 'draft.audit_opened' AND subject_id = ${body.draft.id}`,
      ),
    );
    expect(affected).toEqual([{ affected_actor_id: h.people.approver.id }]);
    // The audit read shows that one Draft and nothing more.
    expect((await h.run<{ items: unknown[] }>("list-drafts", "admin", {})).items).toHaveLength(0);
  });
});

describe.skipIf(!hasDatabase())("permission rules, layers, and modes", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    // A claim on Approval needs a pool of two (only-you, wave 7 core-loop).
    await h.installPurchaseRequest();
    await h.grantRole("admin", "Approver");
  });
  afterAll(() => h?.close());

  const mcp = { channel: "mcp:claude-code" as const };
  const codex = { channel: "mcp:codex" as const };
  const example = (operation: string, expect: string, channel = "mcp") => ({
    operation,
    channel,
    expect,
  });

  it("saves a rule as a version, checks its examples, and refuses one that loosens", async () => {
    await expect(
      h.run("save-permission-rule", "admin", {
        layer: "project",
        project_id: h.organization.projectId,
        effect: "act",
        name: "Comments act",
        operations: ["create-comment"],
        examples: [example("create-comment", "act")],
      }),
    ).rejects.toThrow("The organization drafts Create comment. A project can draft or deny it.");
    await expect(
      h.run("save-permission-rule", "admin", {
        layer: "organization",
        effect: "deny",
        name: "No views",
        operations: ["delete-view"],
        examples: [example("delete-view", "draft")],
      }),
    ).rejects.toThrow("Example 1 gets a refusal, not a draft");
    const saved = await h.run<{ rule_id: string; version: number }>(
      "save-permission-rule",
      "admin",
      {
        layer: "organization",
        effect: "act",
        name: "Views may go",
        operations: ["delete-view"],
        examples: [example("delete-view", "act"), example("create-comment", "draft")],
      },
    );
    expect(saved.version).toBe(1);
    const again = await h.run<{ version: number }>("save-permission-rule", "admin", {
      rule_id: saved.rule_id,
      layer: "organization",
      effect: "act",
      name: "Views may go, renamed",
      operations: ["delete-view"],
      examples: [example("delete-view", "act")],
    });
    expect(again.version).toBe(2);
    await expect(
      h.run("save-permission-rule", "reviewer", {
        layer: "organization",
        effect: "deny",
        name: "Mine",
        operations: ["*"],
        examples: [example("delete-view", "deny")],
      }),
    ).rejects.toThrow();
    const removed = await h.run<{ version: number; removed: boolean }>(
      "remove-permission-rule",
      "admin",
      {
        rule_id: saved.rule_id,
      },
    );
    expect(removed).toMatchObject({ version: 3, removed: true });
    const listed = await h.run<{ rules: { rule_id: string }[] }>(
      "list-permission-rules",
      "reviewer",
      {},
    );
    expect(listed.rules.map((r) => r.rule_id)).not.toContain(saved.rule_id);
  });

  /** An organization rule letting `delete-view` act, saved by the admin; `name` tells versions apart. */
  const viewsRule = (name: string, more: Record<string, unknown> = {}) =>
    h.run<{ rule_id: string; version: number; name: string; removed: boolean }>(
      "save-permission-rule",
      "admin",
      {
        layer: "organization",
        effect: "act",
        name,
        operations: ["delete-view"],
        examples: [example("delete-view", "act")],
        ...more,
      },
    );
  const newestRule = async (ruleId: string) =>
    (
      await h.run<{ rules: { rule_id: string; name: string; version: number }[] }>(
        "list-permission-rules",
        "admin",
        {},
      )
    ).rules.find((r) => r.rule_id === ruleId);
  const refusalCode = (error: unknown) =>
    isServiceError(error)
      ? (error.details.refusal as { code?: string } | undefined)?.code
      : undefined;

  it("refuses a save from a version another save replaced, and keeps that save (runtime R1-6)", async () => {
    const first = await viewsRule("Views may go");
    await viewsRule("Views may go, said by one", { rule_id: first.rule_id, base_version: 1 });
    const stale = await viewsRule("Views may go, said by another", {
      rule_id: first.rule_id,
      base_version: 1,
    }).catch((error: unknown) => error);
    expect(refusalCode(stale)).toBe("permission-rule-changed");
    expect(await newestRule(first.rule_id)).toMatchObject({
      name: "Views may go, said by one",
      version: 2,
    });
  });

  it("refuses a save of a removed rule, which stays removed (runtime R1-6)", async () => {
    const first = await viewsRule("Views go, until removed");
    await h.run("remove-permission-rule", "admin", { rule_id: first.rule_id });
    const after = await viewsRule("Views go, saved after", { rule_id: first.rule_id }).catch(
      (error: unknown) => error,
    );
    expect(refusalCode(after)).toBe("permission-rule-changed");
    expect(await newestRule(first.rule_id)).toBeUndefined();
  });

  it("saves one of two saves from one version at once, and refuses the other as changed (runtime R1-6)", async () => {
    const first = await viewsRule("Views go, twice at once");
    const release = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    // The rule's lock, held so both saves start before either reads the rule.
    const holding = h.sql("admin", async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`permission_rule:${first.rule_id}`}, 0))`,
      );
      held.resolve();
      await release.promise;
    });
    await held.promise;
    const saves = Promise.allSettled(
      ["one", "the other"].map((who) =>
        viewsRule(`Views go, said by ${who}`, { rule_id: first.rule_id, base_version: 1 }),
      ),
    );
    await Promise.race([saves, untilWaiting(h, sql`wait_event_type = 'Lock'`, 2)]);
    release.resolve();
    await holding;
    const settled = await saves;
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    expect(
      settled.flatMap((s) => (s.status === "rejected" ? [refusalCode(s.reason)] : [])),
    ).toEqual(["permission-rule-changed"]);
  });

  it("saves two saves of one rule at once, one after the other, when neither names a base (runtime R1-6)", async () => {
    const first = await viewsRule("Views go, twice with no base");
    const release = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    // The rule's lock, held so both saves start before either reads the rule.
    const holding = h.sql("admin", async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`permission_rule:${first.rule_id}`}, 0))`,
      );
      held.resolve();
      await release.promise;
    });
    await held.promise;
    const saves = Promise.allSettled(
      ["one", "the other"].map((who) =>
        viewsRule(`Views go, said with no base by ${who}`, { rule_id: first.rule_id }),
      ),
    );
    await Promise.race([saves, untilWaiting(h, sql`wait_event_type = 'Lock'`, 2)]);
    release.resolve();
    await holding;
    const settled = await saves;
    // Without the lock the two collide on the version's key and one answers 409 conflict.
    expect(settled.map((s) => s.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(
      settled.flatMap((s) => (s.status === "fulfilled" ? [s.value.version] : [])).sort(),
    ).toEqual([2, 3]);
    expect(await newestRule(first.rule_id)).toMatchObject({ version: 3 });
  });

  it("refuses an outside client's call a rule denies, records it, and explains it by the same code", async () => {
    const c = await h.purchaseToApproval();
    await h.run("save-permission-rule", "approver", {
      layer: "person",
      effect: "deny",
      name: "My client never claims",
      operations: ["claim-assignment"],
      channels: ["mcp:claude-code"],
      examples: [
        example("claim-assignment", "deny", "mcp:claude-code"),
        example("claim-assignment", "act", "mcp:other"),
      ],
    });
    const explained = await h.run<{
      effect: string;
      rule: { layer: string };
      sentence: string;
      chain: { layer: string }[];
    }>("explain-permission", "approver", {
      operation: "claim-assignment",
      channel: "mcp:claude-code",
    });
    expect(explained).toMatchObject({ effect: "deny", rule: { layer: "person" } });
    expect(explained.sentence).toBe("Claim assignment is refused, under your own rule.");
    expect(explained.chain.map((l) => l.layer)).toEqual([
      "builtin",
      "organization",
      "project",
      "person",
    ]);
    await expect(
      h.run(
        "claim-assignment",
        "approver",
        {
          project_id: h.organization.projectId,
          case_id: c.case.id,
          requirement_id: "approval",
        },
        mcp,
      ),
    ).rejects.toThrow("This client cannot do that here, under your own rule.");
    const refused = await h.sql("admin", (tx) =>
      rows<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM audit_events WHERE kind = 'client.refused'`,
      ),
    );
    expect(refused[0]?.n).toBeGreaterThan(0);
    // Another person's rule does not reach the reviewer.
    const theirs = await h.run<{ effect: string }>("explain-permission", "reviewer", {
      operation: "claim-assignment",
      channel: "mcp:claude-code",
    });
    expect(theirs.effect).toBe("act");
  });

  it("answers another person's own rule not found to remove or change, an administrator too, and keeps a rule of another layer at its layer", async () => {
    const mine = await h.run<{ rule_id: string; version: number }>(
      "save-permission-rule",
      "approver",
      {
        layer: "person",
        effect: "deny",
        name: "My client never deletes views",
        operations: ["delete-view"],
        examples: [example("delete-view", "deny")],
      },
    );
    for (const person of ["admin", "reviewer"] as const) {
      await expect(
        h.run("remove-permission-rule", person, { rule_id: mine.rule_id }),
      ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
      await expect(
        h.run("save-permission-rule", person, {
          rule_id: mine.rule_id,
          layer: "person",
          effect: "act",
          name: "Theirs now",
          operations: ["delete-view"],
          examples: [example("delete-view", "act")],
        }),
      ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
    }
    const organizational = await h.run<{ rule_id: string }>("save-permission-rule", "admin", {
      layer: "organization",
      effect: "deny",
      name: "No view deletes",
      operations: ["delete-view"],
      examples: [example("delete-view", "deny")],
    });
    await expect(
      h.run("save-permission-rule", "approver", {
        rule_id: organizational.rule_id,
        layer: "person",
        effect: "deny",
        name: "Mine now",
        operations: ["delete-view"],
        examples: [example("delete-view", "deny")],
      }),
    ).rejects.toThrow("A rule stays at its layer. Save a new one instead.");
    await h.run("remove-permission-rule", "admin", { rule_id: organizational.rule_id });
    const listed = await h.run<{ rules: { rule_id: string; version: number; removed: boolean }[] }>(
      "list-permission-rules",
      "approver",
      {},
    );
    expect(listed.rules.find((r) => r.rule_id === mine.rule_id)).toMatchObject({
      version: 1,
      removed: false,
    });
  });

  it("offers the organization's modes to lower layers, the strictest winning, and an approval never changes one", async () => {
    await h.run("set-permission-mode", "admin", {
      layer: "organization",
      channel_kind: "mcp",
      modes: ["draft_all", "read_only"],
    });
    await expect(
      h.run("set-permission-mode", "approver", {
        layer: "person",
        channel_kind: "mcp",
        modes: ["default"],
      }),
    ).rejects.toMatchObject({
      message:
        "The organization does not offer the default. Choose draft every write or read only.",
    });
    const c = await h.purchaseToApproval();
    const claim = {
      project_id: h.organization.projectId,
      case_id: c.case.id,
      requirement_id: "approval",
    };
    const drafted = await h.runFull<Drafted>("claim-assignment", "approver", claim, codex);
    expect(drafted.status).toBe(202);
    expect(drafted.body.draft.why).toEqual(["permission"]);
    const before = await h.sql("admin", (tx) =>
      rows(tx, sql`SELECT id, modes, updated_at FROM permission_modes ORDER BY id`),
    );
    const detail = await h.run<Detail>("get-draft", "approver", {
      draft_id: drafted.body.draft.id,
    });
    await h
      .run(
        "send-draft",
        "approver",
        { draft_id: drafted.body.draft.id, input: claim, base_version: detail.base_version },
        { channel: "web" },
      )
      .catch(() => undefined);
    const after = await h.sql("admin", (tx) =>
      rows(tx, sql`SELECT id, modes, updated_at FROM permission_modes ORDER BY id`),
    );
    expect(after).toEqual(before);
    await h.run("set-permission-mode", "approver", {
      layer: "person",
      channel_kind: "mcp",
      modes: ["read_only"],
    });
    await expect(h.run("claim-assignment", "approver", claim, codex)).rejects.toThrow(
      "This client may only read.",
    );
    // The reviewer's own mode is unset, so the organization's loosest offer holds for them.
    const reviewer = await h.run<{ effect: string }>("explain-permission", "reviewer", {
      operation: "claim-assignment",
      channel: "mcp:claude-code",
    });
    expect(reviewer.effect).toBe("draft");
  });
});
