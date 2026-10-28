import { type ChannelMode, draftReasons, recordedLayers } from "@ofrecord/schemas";
import { contracts } from "@ofrecord/schemas/contracts/index";
import { draftReasonSentences } from "@ofrecord/schemas/lists";
import { describe, expect, it } from "vitest";
import { auditKinds } from "../audit/log.ts";
import { actFromRegistry } from "../permissions/operations.ts";
import { freeTextPaths } from "./findings.ts";
import { fieldsOf } from "./gateway.ts";
import {
  type Act,
  decide,
  decisionSentence,
  effectRecord,
  layerWords,
  looseningRefusal,
  modeInForce,
  type StoredMode,
  type StoredRule,
} from "./rules.ts";

const contract = (name: string) => {
  const found = contracts.find((c) => c.name === name);
  if (!found) throw new Error(name);
  return found;
};
const act = (name: string, extra: Partial<Act> = {}): Act => ({
  ...actFromRegistry(contract(name), { channel: "mcp:claude", projectId: "p1" }),
  ...extra,
});
let n = 0;
const rule = (r: Partial<StoredRule>): StoredRule => ({
  ruleId: `r${++n}`,
  version: 1,
  layer: "organization",
  projectId: null,
  effect: "draft",
  operations: ["*"],
  channels: [],
  processes: [],
  fields: [],
  ...r,
});
const mode = (
  layer: StoredMode["layer"],
  modes: ChannelMode[],
  projectId: string | null = null,
) => ({
  id: `m-${layer}`,
  layer,
  projectId,
  modes,
});

describe("permission rules", () => {
  it("drafts what reaches outside as reaching outside, what ends access as access, and what removes as removing", () => {
    for (const name of [
      "send-notice-again",
      "create-webhook",
      "update-webhook",
      "redeliver-webhook",
    ])
      expect([name, act(name).tierReasons]).toEqual([name, ["outside"]]);
    for (const name of ["remove-chat-workspace", "uninstall-app", "disconnect-connection"])
      expect([name, act(name).tierReasons]).toEqual([name, ["access"]]);
    for (const name of ["delete-view", "archive-document"])
      expect([name, act(name).tierReasons]).toEqual([name, ["removes"]]);
    // A plain structured write gives no reason of its own.
    expect(act("create-record").tierReasons).toEqual([]);
  });

  it("never lets an organization rule loosen a write that ends someone's access (static review A2)", () => {
    for (const name of [
      "remove-member",
      "revoke-role",
      "revoke-delegation",
      "disable-external-participant",
    ]) {
      const loosen = rule({ effect: "act", operations: [name], channels: ["mcp"] });
      expect([name, decide(act(name), [loosen], []).effect]).toEqual([name, "draft"]);
      expect(looseningRefusal(loosen, [act(name)]), name).toMatch(/^Nothing loosens/);
    }
  });

  it("lets a structured internal write act, and names the built-in rule that decided it", () => {
    const d = decide(act("claim-assignment"), [], []);
    expect(d).toMatchObject({
      effect: "act",
      why: [],
      rule: { kind: "builtin", layer: "builtin" },
    });
    expect(d.matched).toHaveLength(1);
  });

  it("drafts a tier 2b write, a command, and a judgement, each with its reason", () => {
    expect(decide(act("create-comment"), [], [])).toMatchObject({ effect: "draft", why: ["text"] });
    expect(decide(act("close-case"), [], [])).toMatchObject({ effect: "draft", why: ["command"] });
    expect(decide(act("decide"), [], [])).toMatchObject({ effect: "draft", why: ["judgement"] });
  });

  it("drafts a 2a write a finding makes sensitive", () => {
    expect(decide(act("update-record", { findings: ["text"] }), [], [])).toMatchObject({
      effect: "draft",
      why: ["text"],
    });
  });

  it("lets deny win over draft and act, wherever it is set, and keeps every matching rule", () => {
    const rules = [
      rule({ effect: "act", operations: ["claim-assignment"] }),
      rule({
        layer: "project",
        projectId: "p1",
        effect: "draft",
        operations: [`group:${contract("claim-assignment").group}`],
      }),
      rule({ layer: "person", effect: "deny", operations: ["claim-assignment"] }),
    ];
    const d = decide(act("claim-assignment"), rules, []);
    expect(d.effect).toBe("deny");
    expect(d.rule).toMatchObject({ layer: "person", kind: "rule" });
    // The built-in, and all three rules, in layer order.
    expect(d.matched.map((m) => m.layer)).toEqual(["builtin", "organization", "project", "person"]);
  });

  it("reads a project's rule only in that project, and a rule's channels, processes, and fields", () => {
    const scoped = rule({ layer: "project", projectId: "p2", effect: "deny" });
    expect(decide(act("claim-assignment"), [scoped], []).effect).toBe("act");
    const codex = rule({ effect: "deny", channels: ["mcp:codex"] });
    expect(decide(act("claim-assignment"), [codex], []).effect).toBe("act");
    expect(decide(act("claim-assignment", { channel: "mcp:codex" }), [codex], []).effect).toBe(
      "deny",
    );
    const process = rule({ effect: "deny", processes: ["purchase"] });
    expect(decide(act("claim-assignment"), [process], []).effect).toBe("act");
    expect(decide(act("claim-assignment", { process: "purchase" }), [process], []).effect).toBe(
      "deny",
    );
    const field = rule({ effect: "draft", fields: ["values"], operations: ["update-record"] });
    expect(decide(act("update-record", { fields: ["record_id"] }), [field], []).effect).toBe("act");
    expect(decide(act("update-record", { fields: ["values"] }), [field], []).effect).toBe("draft");
    // A rule may name one value of the record, which a change to another does not reach (N3).
    const amount = rule({
      effect: "deny",
      fields: ["values.amount"],
      operations: ["update-record"],
    });
    const setting = (input: Record<string, unknown>) =>
      act("update-record", { fields: fieldsOf(input) });
    expect(
      decide(setting({ record_id: "r", values: { item: 1, vendor: 1 } }), [amount], []).effect,
    ).toBe("act");
    expect(decide(setting({ record_id: "r", values: { amount: 1 } }), [amount], []).effect).toBe(
      "deny",
    );
  });

  it("lets only the organization loosen, and only a removal or a write that cannot be undone", () => {
    const loosen = rule({ effect: "act", operations: ["delete-view"] });
    expect(decide(act("delete-view"), [loosen], [])).toMatchObject({
      effect: "act",
      rule: { layer: "organization" },
    });
    const below = rule({ layer: "person", effect: "act", operations: ["delete-view"] });
    expect(decide(act("delete-view"), [below], []).effect).toBe("draft");
    for (const name of ["create-comment", "invite-member", "close-case", "decide"]) {
      const wide = rule({ effect: "act", operations: [name] });
      expect(decide(act(name), [wide], []).effect, name).toBe("draft");
    }
  });

  it("keeps a judgement a person's act under every combination of layers, rules, and modes", () => {
    const acts = [rule({ effect: "act" }), rule({ layer: "person", effect: "act" })];
    for (const modes of [[], [mode("organization", ["default"])], [mode("person", ["default"])]])
      for (const rules of [[], acts, [acts[0] as StoredRule]])
        expect(["draft", "deny"]).toContain(decide(act("decide"), rules, modes).effect);
  });

  it("refuses a loosening rule when saved, naming what the layer above set", () => {
    expect(looseningRefusal({ layer: "project", effect: "act" }, [act("create-comment")])).toBe(
      "The organization drafts Create comment. A project can draft or deny it.",
    );
    expect(looseningRefusal({ layer: "organization", effect: "act" }, [act("invite-member")])).toBe(
      "Nothing loosens Invite member: it changes who can do what.",
    );
    expect(looseningRefusal({ layer: "organization", effect: "act" }, [act("decide")])).toBe(
      "Nothing loosens Decide: only a person decides a review or an approval.",
    );
    expect(looseningRefusal({ layer: "organization", effect: "act" }, [act("delete-view")])).toBe(
      null,
    );
    expect(looseningRefusal({ layer: "project", effect: "deny" }, [act("decide")])).toBe(null);
  });

  it("fails closed: an unreadable rule binds when it drafts or denies and matches nothing when it acts", () => {
    const deny = rule({ effect: "deny", operations: ["nothing"], unreadable: true });
    expect(decide(act("claim-assignment"), [deny], []).effect).toBe("deny");
    const allow = rule({ effect: "act", operations: ["delete-view"], unreadable: true });
    expect(decide(act("delete-view"), [allow], []).effect).toBe("draft");
  });
});

describe("modes", () => {
  it("refuses every write in read only, and drafts every write above tier 1 in draft every write", () => {
    expect(
      decide(act("claim-assignment"), [], [mode("organization", ["read_only"])]),
    ).toMatchObject({
      effect: "deny",
      rule: { kind: "mode" },
    });
    const all = [mode("project", ["draft_all"], "p1")];
    expect(decide(act("claim-assignment"), [], all)).toMatchObject({
      effect: "draft",
      why: ["permission"],
    });
    expect(decide(act("mark-inbox-read"), [], all).effect).toBe("act");
  });

  it("chooses from the organization's set, the strictest choice winning and none looser than the set allows", () => {
    expect(modeInForce([], null).mode).toBe("default");
    const offered = mode("organization", ["draft_all", "read_only"]);
    expect(modeInForce([offered], "p1").mode).toBe("draft_all");
    expect(modeInForce([offered, mode("project", ["read_only"], "p1")], "p1").mode).toBe(
      "read_only",
    );
    // A person's looser choice is read as the strictest it could mean.
    expect(modeInForce([offered, mode("person", ["default"])], "p1").mode).toBe("draft_all");
    expect(
      modeInForce([mode("project", ["read_only"], "p1"), mode("person", ["default"])], "p1").mode,
    ).toBe("read_only");
    expect(modeInForce([mode("project", ["read_only"], "p2")], "p1").mode).toBe("default");
  });
});

describe("what decided each act is recorded", () => {
  // Each record is keyed by its full list by its type (a Record), so only what a type cannot hold
  // is checked here: no two share a record, sentence, or word, and each record is an audit kind.
  it("maps every effect to its own record, each an audit kind or the Draft's own", () => {
    const records = Object.values(effectRecord);
    expect(new Set(records).size).toBe(records.length);
    for (const r of records) expect(auditKinds as readonly string[]).toContain(r);
  });

  it("gives every reason its own sentence and every layer its own word", () => {
    expect(new Set(Object.values(draftReasonSentences)).size).toBe(draftReasons.length);
    expect(new Set(Object.values(layerWords)).size).toBe(recordedLayers.length);
  });

  it("says a decision in a sentence naming what decided it", () => {
    expect(decisionSentence(decide(act("create-comment"), [], []), "create-comment")).toBe(
      "Create comment is drafted for you to send, under OfRecord's tiers.",
    );
    const deny = rule({ layer: "project", projectId: "p1", effect: "deny" });
    expect(decisionSentence(decide(act("claim-assignment"), [deny], []), "claim-assignment")).toBe(
      "Claim assignment is refused, under a rule of the project.",
    );
  });
});

describe("free text", () => {
  it("finds the words a model may have written, and no id, figure, or pattern", () => {
    const record = contract("update-record");
    expect(
      freeTextPaths(record.input, {
        record_id: "0190a0a0-0000-7000-8000-000000000000",
        values: {
          vendor: "Ferncliff Housing Alliance",
          amount: "1200.00",
          due: "2026-10-14",
          currency: "USD",
        },
      }),
    ).toEqual(["values.vendor"]);
    expect(freeTextPaths(contract("create-comment").input, { body: "Looks right." })).toEqual([
      "body",
    ]);
    expect(freeTextPaths(contract("claim-assignment").input, {})).toEqual([]);
  });
});
