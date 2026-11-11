import { operationTitle } from "@ofrecord/schemas/operation-text";
import { describe, expect, it } from "vitest";
import type { Output } from "./api";
import {
  channelOptions,
  channelWordsOf,
  examplesOf,
  explainSentence,
  loosestOffered,
  offeredSentence,
  offeredUpTo,
  ruleDraft,
  ruleInput,
  ruleLayerWords,
  ruleOperationWords,
  ruleSentence,
  writeOperations,
} from "./permissions";

type Rule = Output<"list-permission-rules">["rules"][number];
const rule = (fields: Partial<Rule> = {}): Rule => ({
  rule_id: "r1",
  version: 1,
  layer: "organization",
  project_id: null,
  owner_actor_id: null,
  effect: "deny",
  name: "No client follows cases",
  operations: ["follow-case"],
  channels: [],
  processes: [],
  fields: [],
  judge_required: false,
  examples: [],
  removed: false,
  installation_id: null,
  created_at: "2026-10-14T09:00:00.000Z",
  created_by_actor_id: "a",
  ...fields,
});
const clients = [
  { name: "Claude Code", channel: "mcp:claude-code", revoked_at: null },
  { name: "Old client", channel: "mcp:old-client", revoked_at: "2026-10-01T00:00:00.000Z" },
];

describe("ruleSentence", () => {
  it("reads a rule as a sentence, naming a client by its name", () => {
    expect(ruleSentence(rule({ channels: ["mcp:claude-code"] }), clients)).toBe(
      "Refuses Follow case through Claude Code",
    );
  });
  it("names kinds in words, and any client when it names no channel", () => {
    expect(ruleSentence(rule({ effect: "draft", channels: ["mcp", "api"] }), clients)).toBe(
      "Drafts Follow case through any MCP client or any API client",
    );
    expect(ruleSentence(rule({ effect: "act" }), clients)).toBe(
      "Allows Follow case through any client",
    );
  });
  it("names a client no list holds by its slug in words, and the processes and fields", () => {
    expect(
      ruleSentence(
        rule({
          operations: ["update-record", "create-comment"],
          channels: ["mcp:qa-revoked-2"],
          processes: ["purchase-request"],
          fields: ["unit_price"],
        }),
        [],
      ),
    ).toBe(
      "Refuses Update record and Create comment through qa revoked 2 in purchase request when it sets unit price",
    );
  });
});

describe("ruleOperationWords", () => {
  it("words a registry name, a group, and every operation", () => {
    expect(ruleOperationWords("create-comment")).toBe("Create comment");
    expect(ruleOperationWords("group:cases")).toBe("the cases operations");
    expect(ruleOperationWords("*")).toBe("every operation");
    expect(ruleOperationWords("claim-assignment")).toBe(operationTitle("claim-assignment"));
  });
});

describe("writeOperations", () => {
  it("lists the registry's writes by their words, and no read", () => {
    const writes = writeOperations();
    expect(writes).toContainEqual({ value: "create-comment", label: "Create comment" });
    expect(writes.map((w) => w.value)).not.toContain("list-cases");
    expect(writes.length).toBeGreaterThan(9);
  });
});

describe("channels", () => {
  it("offers each kind, then each client still allowed", () => {
    expect(channelOptions(clients).map((o) => o.label)).toEqual([
      "The assistant",
      "Any MCP client",
      "Any API client",
      "Any App",
      "Claude Code",
    ]);
    expect(channelWordsOf("mcp:old-client", clients)).toBe("Old client");
  });
});

describe("modes", () => {
  it("reads the organization's offered set as the loosest of a run", () => {
    expect(loosestOffered("mcp", ["read_only", "draft_all"])).toBe("draft_all");
    expect(loosestOffered("mcp", ["read_only", "draft_all", "default"])).toBe("default");
    expect(loosestOffered("mcp", ["default"])).toBeNull();
    expect(offeredUpTo("mcp", "draft_all")).toEqual(["read_only", "draft_all"]);
  });
  it("says what members and projects may choose", () => {
    expect(offeredSentence(["read_only", "draft_all", "default"])).toBe(
      "Members and projects may choose read only, draft every write, or act on safe writes.",
    );
  });
});

describe("ruleLayerWords", () => {
  it("names a project rule's Project by its name", () => {
    const projects = [{ id: "p1", name: "Purchasing" }];
    expect(ruleLayerWords(rule({ layer: "project", project_id: "p1" }), projects)).toBe(
      "Purchasing",
    );
    expect(ruleLayerWords(rule(), projects)).toBe("Organization");
    expect(ruleLayerWords(rule({ layer: "person" }), projects)).toBe("Only you");
  });
});

describe("explainSentence", () => {
  const ref = (id: string, effect: "act" | "draft" | "deny") => ({
    kind: "rule" as const,
    layer: "project" as const,
    id,
    version: 1,
    effect,
  });
  const answer = (fields: Partial<Output<"explain-permission">>) => ({
    effect: "draft" as const,
    why: [],
    rule: {
      kind: "builtin" as const,
      layer: "builtin" as const,
      id: "tiers",
      version: 1,
      effect: "draft" as const,
    },
    matched: [],
    chain: [],
    sentence: "Create comment is drafted for you to send, under OfRecord's tiers.",
    ...fields,
  });
  const rules = [rule({ rule_id: "r2", name: "Comments from clients are drafted" })];
  it("names the deciding rule by its name", () => {
    expect(
      explainSentence(
        answer({ rule: ref("r2", "draft"), matched: [ref("r2", "draft")] }),
        "create-comment",
        rules,
      ),
    ).toBe(
      "Create comment is drafted for you to send, under the rule Comments from clients are drafted.",
    );
  });
  it("keeps the server's sentence when the tiers decide, naming the rules that matched", () => {
    expect(explainSentence(answer({ matched: [ref("r2", "act")] }), "create-comment", rules)).toBe(
      "Create comment is drafted for you to send, under OfRecord's tiers. Rules that matched: Comments from clients are drafted.",
    );
    expect(explainSentence(answer({}), "create-comment", rules)).toBe(
      "Create comment is drafted for you to send, under OfRecord's tiers.",
    );
  });
});

describe("ruleInput", () => {
  it("saves a new rule with the example that follows its first operation and channel", () => {
    const draft = ruleDraft(undefined, "p1");
    expect(
      ruleInput({
        ...draft,
        name: " No client removes members ",
        operations: ["group:members", "remove-member"],
        channels: ["mcp:claude-code"],
      }),
    ).toEqual({
      layer: "project",
      project_id: "p1",
      effect: "deny",
      name: "No client removes members",
      operations: ["group:members", "remove-member"],
      channels: ["mcp:claude-code"],
      examples: [
        {
          project_id: "p1",
          operation: "remove-member",
          channel: "mcp:claude-code",
          expect: "deny",
        },
      ],
    });
  });
  it("names no example until an operation the registry names is chosen", () => {
    expect(examplesOf({ ...ruleDraft(undefined, "organization"), operations: ["*"] })).toEqual([]);
  });
  it("saves a new version of an edited rule in its place, keeping what the page does not edit", () => {
    const saved = rule({
      layer: "person",
      processes: ["purchase-request"],
      fields: ["unit_price"],
      examples: [{ operation: "follow-case", channel: "mcp", expect: "deny" }],
    });
    const draft = ruleDraft(saved, "organization");
    expect(draft.place).toBe("person");
    expect(ruleInput({ ...draft, effect: "draft" }, saved)).toEqual({
      rule_id: "r1",
      base_version: 1,
      layer: "person",
      effect: "draft",
      name: "No client follows cases",
      operations: ["follow-case"],
      channels: [],
      processes: ["purchase-request"],
      fields: ["unit_price"],
      judge_required: false,
      examples: [
        { process: "purchase-request", operation: "follow-case", channel: "mcp", expect: "deny" },
      ],
    });
    // Based on the version of the rule it is given (R1-6).
    expect(ruleInput(draft, { ...saved, version: 3 }).base_version).toBe(3);
  });
});
