import { describe, expect, expectTypeOf, it } from "vitest";
import type { z } from "zod";
import { commandBodies } from "../commands.ts";
import { documentName, named } from "../inputs.ts";
import { channelKinds, type PermissionName } from "../lists.ts";
import { pathFields } from "../registry.ts";
import { AppManifest } from "./apps.ts";
import { askAssistant } from "./assistant.ts";
import { countCaseValues, DecisionRow, listCases } from "./cases.ts";
import { getCheckAccuracy, listCheckRuns } from "./checks.ts";
import { createComment, createView, listComments, updateView } from "./collaboration.ts";
import { addRequirement, commandContracts } from "./commands.ts";
import { countRecordValues, createAttribute, createObject, createRecord } from "./data.ts";
import {
  confirmDocumentVersion,
  createDocument,
  createDocumentType,
  FileInfo,
  importSourceItem,
  listDocuments,
  updateDocument,
} from "./documents.ts";
import { createForm } from "./forms.ts";
import { contracts } from "./index.ts";
import { QueryRun } from "./insights.ts";
import { createMeeting, uploadTranscript } from "./meetings.ts";
import { listOauthClients } from "./oauth.ts";
import { createProject, grantRole, RoleRow, type whoami } from "./organization.ts";
import { findUnlinkedMentions } from "./pages.ts";
import { explainPermission, savePermissionRule } from "./permissions.ts";
import { createPolicy, savePolicyVersion } from "./policies.ts";
import { createProcess, saveProcessVersion } from "./processes.ts";
import { WebhookRow } from "./webhooks.ts";

// named()'s sentences, pinned once where they are made (inputs.test.ts); here, where each reaches.
const nameSays = {
  empty: named().safeParse(" ").error?.issues[0]?.message,
  long: named().safeParse("n".repeat(201)).error?.issues[0]?.message,
  broken: named().safeParse("a\nb").error?.issues[0]?.message,
};

describe("contracts", () => {
  it("name each operation once, and every path field is an input field", () => {
    const names = contracts.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    for (const c of contracts) {
      const fields = Object.keys((c.input as z.ZodObject).shape);
      expect(
        pathFields(c.path).filter((f) => !fields.includes(f)),
        c.name,
      ).toEqual([]);
    }
  });

  it("bind every command to its body in commandBodies, beside the Case's path fields", () => {
    expect(commandContracts.map((c) => c.name).sort()).toEqual(Object.keys(commandBodies).sort());
    for (const c of commandContracts) {
      const body = commandBodies[c.name];
      const fields = Object.keys(c.input.shape);
      expect(fields, c.name).toEqual([
        ...Object.keys(body.shape),
        ...(c.name === "start-case"
          ? ["project_id"]
          : ["project_id", "case_id", "expected_version"]),
      ]);
    }
  });

  it("type a list's `limit` as a number or its digits, as a query string carries it", () => {
    expectTypeOf<z.input<typeof listCases.input>["limit"]>().toEqualTypeOf<
      number | string | undefined
    >();
    expect(listCases.input.shape.limit.parse("20")).toBe(20);
    expect(listCases.input.shape.limit.parse(20)).toBe(20);
    expect(listCases.input.shape.limit.parse(undefined)).toBe(50);
    expect(listCases.input.shape.limit.safeParse(0).success).toBe(false);
    expect(listCases.input.shape.limit.safeParse(201).success).toBe(false);
  });

  it("type a role's and whoami's permissions as the product's permission names", () => {
    expectTypeOf<z.output<typeof RoleRow>["permissions"]>().toEqualTypeOf<PermissionName[]>();
    expectTypeOf<z.output<typeof whoami.output>["permissions"]>().toEqualTypeOf<{
      organization: PermissionName[];
      projects: Record<string, PermissionName[]>;
    }>();
    expect(RoleRow.shape.permissions.safeParse(["case.read", "nope"]).success).toBe(false);
  });

  it("type a query run's basis as the product's permission names (schemas A-12)", () => {
    const permissions = QueryRun.shape.basis.shape.permissions;
    expectTypeOf<z.output<typeof permissions>>().toEqualTypeOf<PermissionName[]>();
    expect(permissions.safeParse(["project.read", "nope"]).success).toBe(false);
  });
});

const id = "0190a000-0000-7000-8000-000000000001";
const problems = (result: { error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  result.error?.issues.map((i) => [i.path.join("."), i.message]) ?? [];

describe("an inline requirement", () => {
  const add = (name: string, reason = "Needed.") =>
    addRequirement.input.safeParse({
      project_id: id,
      case_id: id,
      reason,
      requirement: {
        id: "security",
        name,
        kind: "review",
        satisfiedBy: { any: true },
        assignment: { role: "Legal" },
      },
    });

  it("is named like anything else, and its reason is bounded", () => {
    expect(add(" Legal check ").data?.requirement?.name).toBe("Legal check");
    expect(problems(add("   "))).toEqual([["requirement.name", nameSays.empty]]);
    expect(problems(add("n".repeat(201)))).toEqual([["requirement.name", nameSays.long]]);
    expect(problems(add("Legal", "r".repeat(10_001)))).toEqual([
      ["reason", "A reason is at most 10,000 characters."],
    ]);
  });
});

describe("a comment", () => {
  it("names one subject, a case or a record, in the same words to post and to list", () => {
    const both = { case_id: id, record_id: id };
    for (const input of [{}, both]) {
      expect(problems(createComment.input.safeParse({ ...input, body: "x" }))).toEqual([
        ["", "Name a case or a record."],
      ]);
      expect(problems(listComments.input.safeParse(input))).toEqual([
        ["", "Name a case or a record."],
      ]);
    }
    expect(listComments.input.safeParse({ record_id: id }).success).toBe(true);
  });
});

describe("an attribute", () => {
  it("names one owner, an object or a process", () => {
    const attribute = { name: "Tier", slug: "tier", type: "text" };
    for (const owner of [{}, { object_id: id, process_id: id }]) {
      expect(problems(createAttribute.input.safeParse({ ...owner, ...attribute }))).toEqual([
        ["", "Name an object or a process."],
      ]);
    }
  });
});

describe("a record", () => {
  it("takes its project from its object alone, and refuses one named", () => {
    expect(createRecord.input.parse({ object_id: id })).toEqual({ object_id: id, values: {} });
    expect(createRecord.input.safeParse({ object_id: id, project_id: id }).success).toBe(false);
  });
});

describe("a document", () => {
  it.each([
    [
      "create-document",
      (name: string) => createDocument.input.safeParse({ document_type_slug: "quote", name }),
    ],
    [
      "update-document",
      (name: string) => updateDocument.input.safeParse({ document_id: id, name }),
    ],
  ] as const)("%s names it as add-evidence does", (_, parse) => {
    expect(parse("  Quote  ").data?.name).toBe("Quote");
    expect(problems(parse("   "))).toEqual([["name", nameSays.empty]]);
    expect(problems(parse("q".repeat(256)))).toEqual([
      ["name", documentName.safeParse("q".repeat(256)).error?.issues[0]?.message],
    ]);
    for (const name of ["ab\u0000c", "a\nb", "Quote\tx"]) {
      expect(problems(parse(name))).toEqual([["name", nameSays.broken]]);
    }
  });

  it("holds a version's note to 1,000 characters", () => {
    const confirm = (note: string) =>
      confirmDocumentVersion.input.safeParse({
        document_id: id,
        file_id: id,
        original_name: "q.pdf",
        note,
      });
    const imported = (note: string) =>
      importSourceItem.input.safeParse({
        document_id: id,
        provider: "local",
        item_id: "q",
        version: "1",
        note,
      });
    for (const parse of [confirm, imported]) {
      expect(parse("n".repeat(1000)).success).toBe(true);
      expect(problems(parse("n".repeat(1001)))).toEqual([
        ["note", "A note is at most 1,000 characters."],
      ]);
    }
  });

  it("counts a file's bytes in whole numbers (schemas A-22)", () => {
    expect(FileInfo.shape.size_bytes.safeParse(1.5).success).toBe(false);
    expect(FileInfo.shape.size_bytes.safeParse(2).success).toBe(true);
  });

  it("names its type by a slug (schemas A-25)", () => {
    expect(
      problems(createDocument.input.safeParse({ document_type_slug: "Not A Slug", name: "Q" })).map(
        ([p]) => p,
      ),
    ).toEqual(["document_type_slug"]);
    expect(
      problems(listDocuments.input.safeParse({ document_type_slug: "Not A Slug" })).map(([p]) => p),
    ).toEqual(["document_type_slug"]);
    expect(listDocuments.input.safeParse({ document_type_slug: "quote" }).success).toBe(true);
  });

  it("type is named like anything else", () => {
    const parse = (name: string) => createDocumentType.input.safeParse({ slug: "quote", name });
    expect(parse("  Quote ").data?.name).toBe("Quote");
    expect(problems(parse(" "))).toEqual([["name", nameSays.empty]]);
    expect(problems(parse("n".repeat(201)))).toEqual([["name", nameSays.long]]);
  });
});

describe("a view", () => {
  const definition = {
    sort: "created",
    direction: "asc",
    group: "none",
    columns: ["number"],
  };

  it.each([
    [
      "create-view",
      (name: string) => createView.input.safeParse({ project_id: id, name, definition }),
    ],
    [
      "update-view",
      (name: string) => updateView.input.safeParse({ project_id: id, view_id: id, name }),
    ],
  ] as const)("%s is named like anything else", (_, parse) => {
    expect(problems(parse("a\u0000b"))).toEqual([["name", nameSays.broken]]);
    expect(problems(parse(" "))).toEqual([["name", nameSays.empty]]);
    expect(problems(parse("n".repeat(201)))).toEqual([["name", nameSays.long]]);
    expect(parse("n".repeat(200)).success).toBe(true);
  });
});

describe("a role grant", () => {
  it("asks for each field in plain words", () => {
    for (const input of [{}, { member_id: null, role_id: null, project_id: "x" }]) {
      expect(problems(grantRole.input.safeParse(input))).toEqual([
        ["member_id", "Choose a member."],
        ["role_id", "Choose a role."],
        ["project_id", "Choose a project, or the whole organization."],
      ]);
    }
  });
});

describe("a policy", () => {
  it("cites a source trimmed, not blank, and at most 200 characters", () => {
    const parse = (citation: string) =>
      createPolicy.input.safeParse({ name: "Procurement", slug: "procurement", citation });
    expect(parse("  2 CFR 200  ").data?.citation).toBe("2 CFR 200");
    expect(problems(parse(""))).toEqual([["citation", "Enter a citation."]]);
    expect(problems(parse("c".repeat(201)))).toEqual([
      ["citation", "A citation is at most 200 characters."],
    ]);
  });

  it("version asks for its text in plain words, and refuses blank text", () => {
    const save = (text: unknown) =>
      savePolicyVersion.input.safeParse({ policy_id: id, text, effective_from: "2026-01-01" });
    for (const text of [undefined, 5, "  \n\t "]) {
      expect(problems(save(text))).toEqual([["text", "Enter the text."]]);
    }
    expect(save("  Text. ").data?.text).toBe("Text.");
  });

  it("version links only to a web address", () => {
    const save = (source_url: string) =>
      savePolicyVersion.input.safeParse({
        policy_id: id,
        text: "x",
        effective_from: "2026-01-01",
        source_url,
      });
    for (const url of ["javascript:alert(1)", "data:text/html,x", "ftp://a", "mailto:x@y.z"]) {
      expect(problems(save(url)), url).toEqual([
        ["source_url", "Enter a web address, such as https://example.gov/policy."],
      ]);
    }
    for (const url of ["https://example.gov/policy", "http://example.gov/policy"]) {
      expect(save(url).success).toBe(true);
    }
  });
});

// The channel a rule names is built from channelKinds (schemas A-7), so a new kind reaches it.
describe("a permission explanation's channel and operation", () => {
  const problems = (input: Record<string, unknown>) =>
    explainPermission.input
      .safeParse({ operation: "decide", channel: "assistant", ...input })
      .error?.issues.map((i) => i.path.join(".")) ?? [];
  it.each([
    ...channelKinds,
    ...channelKinds.filter((k) => k !== "assistant").map((k) => `${k}:claude-desktop`),
  ])("names the channel %s", (channel) => {
    expect(problems({ channel })).toEqual([]);
  });
  it.each(["assistant:x", "mcp:", "email", "mcp:Claude", "app:9x", `app:a${"b".repeat(40)}`])(
    "refuses the channel %s",
    (channel) => {
      expect(problems({ channel })).toEqual(["channel"]);
    },
  );
  it("names an operation by its registry name only", () => {
    expect(problems({ operation: "add-comment" })).toEqual([]);
    for (const operation of ["*", "group:cases", "Add", "-x"])
      expect(problems({ operation }), operation).toEqual(["operation"]);
  });
});

// A rule names a process by the slug create-process takes (schemas A-1), underscores included.
describe("a permission rule's process", () => {
  it("is any slug create-process accepts", () => {
    expect(createProcess.input.shape.slug.safeParse("sub_award").success).toBe(true);
    expect(
      explainPermission.input.safeParse({
        operation: "decide",
        channel: "assistant",
        process: "sub_award",
      }).success,
    ).toBe(true);
    const rule = {
      layer: "organization",
      effect: "act",
      name: "Sub-awards",
      operations: ["decide"],
      processes: ["sub_award"],
      examples: [
        { operation: "decide", channel: "assistant", process: "sub_award", expect: "act" },
      ],
    };
    expect(problems(savePermissionRule.input.safeParse(rule))).toEqual([]);
  });
});

// A rule's edit names the version it was made from, so a save over a newer one is refused (R1-6).
describe("an edit of a permission rule", () => {
  const rule = {
    layer: "organization",
    effect: "deny",
    name: "No client follows cases",
    operations: ["follow-case"],
    examples: [{ operation: "follow-case", channel: "mcp", expect: "deny" }],
  };
  it("names its version", () => {
    expect(problems(savePermissionRule.input.safeParse({ ...rule, rule_id: id }))).toEqual([
      ["base_version", "Say which version you edited."],
    ]);
    expect(
      problems(savePermissionRule.input.safeParse({ ...rule, rule_id: id, base_version: 2 })),
    ).toEqual([]);
    // A new rule has no version to name.
    expect(problems(savePermissionRule.input.safeParse(rule))).toEqual([]);
  });
  it("is refused with every other problem at once", () => {
    expect(
      problems(savePermissionRule.input.safeParse({ ...rule, rule_id: id, name: "" })).map(
        ([path]) => path,
      ),
    ).toEqual(["name", "base_version"]);
  });
});

// A contract names a definition id as the definition does (schemas A-5, N-1), at a reference's length.
describe("a definition id a contract names", () => {
  const project_id = id;
  it("is an identifier of at most 100 characters", () => {
    const listed = (requirement_id: string) =>
      problems(listCheckRuns.input.safeParse({ project_id, requirement_id }));
    expect(listed("a".repeat(100))).toEqual([]);
    expect(listed("a".repeat(101))).toEqual([
      ["requirement_id", "An id is at most 100 characters."],
    ]);
    expect(listed("Has space").map(([path]) => path)).toEqual(["requirement_id"]);
    const accuracy = (check_id: string) =>
      problems(getCheckAccuracy.input.safeParse({ project_id, process_id: id, check_id }));
    expect(accuracy("Has space").map(([path]) => path)).toEqual(["check_id"]);
    // A Return's ask runs as `ask:<about>`, which list-check-runs still names.
    expect(
      listCheckRuns.input.safeParse({ project_id, check_id: "ask:document:quote" }).success,
    ).toBe(true);
  });
});

// A block a contract names takes the page's one block id rule (schemas A-8).
describe("a block find-unlinked-mentions reads", () => {
  it("is named by a block id", () => {
    const find = (blockId: string) =>
      problems(
        findUnlinkedMentions.input.safeParse({
          project_id: id,
          case_id: id,
          blocks: [{ id: blockId, text: "x", linked: [] }],
        }),
      ).map(([path]) => path);
    expect(find("b_1-x")).toEqual([]);
    expect(find("a b")).toEqual(["blocks.0.id"]);
  });
});

// A webhook answers its events and a delivery's status from their own lists (schemas A-23).
describe("a webhook as it is answered", () => {
  it("names its events and its last delivery's status from their lists", () => {
    const events = WebhookRow.shape.events;
    expect(events.safeParse(["case.command_applied"]).success).toBe(true);
    expect(events.safeParse(["nope"]).success).toBe(false);
    const last = WebhookRow.shape.last_delivery.unwrap().shape.status;
    expect(last.safeParse("delivered").success).toBe(true);
    expect(last.safeParse("nope").success).toBe(false);
  });
});

// A count names its field from the subject's countable fields, or an Attribute (schemas D-11).
describe("a value count's field", () => {
  const values = ["x"];
  const cases = (field: string) =>
    problems(countCaseValues.input.safeParse({ project_id: id, field, values })).map(([p]) => p);
  const records = (field: string) =>
    problems(countRecordValues.input.safeParse({ object_id: id, field, values })).map(([p]) => p);
  it("is a countable built-in field of its subject, or an Attribute by id or slug", () => {
    for (const field of ["state", "waiting_on", "overdue", `attribute:${id}`, "attribute:tier"])
      expect(cases(field), field).toEqual([]);
    for (const field of ["nope", "title", "number", "attribute:", "attribute:Not a slug"])
      expect(cases(field), field).toEqual(["field"]);
    expect(records("attribute:tier")).toEqual([]);
    for (const field of ["state", "title"]) expect(records(field), field).toEqual(["field"]);
  });
});

// A row's channel is the closed Channel, as history's is (schemas D-8).
describe("a row's channel", () => {
  it("is one of the channels, an MCP client's, or an App's", () => {
    const channel = DecisionRow.shape.channel;
    for (const c of ["web", "mcp:claude", "app:ledger"])
      expect(channel.safeParse(c).success, c).toBe(true);
    expect(channel.safeParse("fax").success).toBe(false);
    const client = listOauthClients.output.shape.items.element.shape.channel;
    expect(client.safeParse("mcp:claude").success).toBe(true);
    expect(client.safeParse("web").success).toBe(false);
  });
});

// A name a person gives is one line (schemas A-10): each takes named()'s rule and its words.
describe("a name a person gives a meeting or a rule", () => {
  const lineBreak = (what?: string) =>
    (what ? named(what) : named()).safeParse("a\nb").error?.issues[0]?.message;
  const at = (path: string, result: Parameters<typeof problems>[0]) =>
    problems(result).filter(([p]) => p === path);
  it("refuses a line break, as named() says it", () => {
    const meeting = { project_id: id, case_id: id, starts_at: "2026-10-21T09:00:00Z" };
    expect(at("title", createMeeting.input.safeParse({ ...meeting, title: "a\nb" }))).toEqual([
      ["title", lineBreak("title")],
    ]);
    const attendees = [{ name: "a\nb" }];
    expect(
      at(
        "attendees.0.name",
        createMeeting.input.safeParse({ ...meeting, title: "Kickoff", attendees }),
      ),
    ).toEqual([["attendees.0.name", lineBreak()]]);
    expect(at("name", savePermissionRule.input.safeParse({ name: "a\nb" }))).toEqual([
      ["name", lineBreak()],
    ]);
  });
});

describe("each contract reads its fields by the rule that states them", () => {
  it("refuses at the field, in the rule's own sentence", () => {
    const project_id = "0190d4c8-0000-7000-8000-000000000001";
    const cases: [string, z.ZodType, unknown, string, string][] = [
      [
        "save-process-version takes the author's definition, not the stored one",
        saveProcessVersion.input,
        { project_id, process_id: project_id, definition: { requirements: [{ name: " " }] } },
        "definition.requirements.0.name",
        "Enter a name.",
      ],
      [
        "create-object's slug",
        createObject.input,
        { slug: "s".repeat(101) },
        "slug",
        "A slug is at most 100 characters.",
      ],
      [
        "create-attribute's slug",
        createAttribute.input,
        { slug: "s".repeat(101) },
        "slug",
        "A slug is at most 100 characters.",
      ],
      [
        "create-process's name",
        createProcess.input,
        { name: "a\nb" },
        "name",
        nameSays.broken ?? "",
      ],
      ["create-form's name", createForm.input, { name: "a\nb" }, "name", nameSays.broken ?? ""],
      [
        "create-project's name",
        createProject.input,
        { name: "a\nb" },
        "name",
        nameSays.broken ?? "",
      ],
    ];
    for (const [what, schema, input, path, message] of cases) {
      const issues = schema.safeParse(input).error?.issues ?? [];
      expect(
        issues.some((i) => i.path.join(".") === path && i.message === message),
        `${what}: ${JSON.stringify(issues.map((i) => [i.path.join("."), i.message]))}`,
      ).toBe(true);
    }
  });
});

// One UUID rule (schemas B-7): an id inside a key the database stores is a row id, in lower case.
describe("an id inside a stored key", () => {
  const byName = (name: string) => {
    const found = contracts.find((c) => c.name === name);
    if (!found) throw new Error(name);
    return (input: unknown) => found.input.safeParse(input).success;
  };
  const row = "0192f0a0-0000-7000-8000-000000000001";
  const versionless = row.replace("-7000", "-0000");
  const cases: [string, (key: string) => unknown, (id: string) => string][] = [
    ["mark-inbox-unread", (k) => ({ group_keys: [k] }), (i) => `case:${i}`],
    ["save-unsent-text", (k) => ({ case_id: row, place: k, body: "x" }), (i) => `reply:${i}`],
    ["set-view-preference", (k) => ({ project_id: row, view_key: k }), (i) => `records:${i}`],
    ["list-cases", (k) => ({ project_id: row, sort_attribute: k }), (i) => `attribute:${i}`],
  ];
  it.each(cases)(
    "%s takes a row id and refuses one with no version or in upper case",
    (name, input, key) => {
      const takes = byName(name);
      expect(takes(input(key(row)))).toBe(true);
      expect(takes(input(key(versionless)))).toBe(false);
      expect(takes(input(key(row.toUpperCase())))).toBe(false);
    },
  );
});

// An Attribute's settings are one typed object, the same keys on every Attribute (schemas D-2).
describe("an attribute's config", () => {
  const body = (config: unknown) => ({
    object_id: "0192f0a0-0000-7000-8000-000000000001",
    name: "Tier",
    slug: "tier",
    type: "select",
    config,
  });
  const problems = (config: unknown) =>
    createAttribute.input
      .safeParse(body(config))
      .error?.issues.map((i) => `${i.path.join(".")}: ${i.message}`) ?? [];
  it("takes the keys it names and refuses others, or a key of the wrong shape", () => {
    expect(problems({ options: [{ id: "a", label: "A" }] })).toEqual([]);
    expect(problems({ options: "x" })).not.toEqual([]);
    expect(problems({ colour: "red" })).not.toEqual([]);
    expect(problems({ object_id: "not an id" })).not.toEqual([]);
  });
  it("says a rating's maximum and a currency in the service's words", () => {
    for (const max of [0, 11, 2.5])
      expect(problems({ max })).toEqual([
        "config.max: The maximum is a whole number from 1 to 10.",
      ]);
    expect(problems({ currency: "usd" })).toEqual([
      "config.currency: A currency is three capital letters, such as USD.",
    ]);
  });
});

// Every name a person gives is one line (schemas A-10): an app's name and a folder's.
describe("a name on one line", () => {
  it("refuses an app's name or a folder's name holding a line break", () => {
    const byName = (name: string) => {
      const found = contracts.find((c) => c.name === name);
      if (!found) throw new Error(name);
      return found.input;
    };
    const row = "0192f0a0-0000-7000-8000-000000000001";
    const folder = byName("file-favorite-view");
    expect(folder.safeParse({ project_id: row, view_id: row, folder: "Grants" }).success).toBe(
      true,
    );
    expect(folder.safeParse({ project_id: row, view_id: row, folder: "Grants\nOld" }).success).toBe(
      false,
    );
    const app = AppManifest.shape.name;
    expect(app.safeParse("Ledger sync").success).toBe(true);
    expect(app.safeParse("Ledger\nsync").success).toBe(false);
  });
});

// A working calendar's time zone is read as every other time zone the API takes (schemas A-11).
describe("a working calendar's time zone", () => {
  it("is trimmed, as a member's time zone is", () => {
    const change = contracts.find((c) => c.name === "update-organization-settings");
    if (!change) throw new Error("update-organization-settings");
    const parsed = change.input.safeParse({ calendar: { time_zone: " Europe/London" } });
    expect(parsed.data).toMatchObject({ calendar: { time_zone: "Europe/London" } });
  });
  it("answers one sentence for an empty or over-long zone, not two", () => {
    const change = contracts.find((c) => c.name === "update-organization-settings");
    if (!change) throw new Error("update-organization-settings");
    for (const time_zone of ["", "x".repeat(65)])
      expect(
        change.input.safeParse({ calendar: { time_zone } }).error?.issues.map((i) => i.message),
      ).toHaveLength(1);
  });
});

// A transcript file is bounded by its size in bytes, as the person sees the file (quality web-12, E-15).
describe("an uploaded transcript", () => {
  const at = { project_id: id, meeting_id: id, format: "webvtt" as const };
  const refusal = (body: string) =>
    uploadTranscript.input.safeParse({ ...at, body }).error?.issues.map((i) => [i.path, i.message]);
  const MiB = 1024 * 1024;
  it("takes a file of 3 MB in UTF-8 and refuses one byte more, at body", () => {
    expect(refusal("x".repeat(3 * MiB))).toBeUndefined();
    expect(refusal("x".repeat(3 * MiB + 1))).toEqual([
      [["body"], "A transcript file is at most 3 MB."],
    ]);
  });
  it("refuses an empty file in its own sentence, at body", () => {
    expect(refusal("")).toEqual([[["body"], "The transcript file is empty."]]);
  });
  it("counts a two-byte letter as two bytes, not one character", () => {
    expect(refusal("é".repeat(1_600_000))).toEqual([
      [["body"], "A transcript file is at most 3 MB."],
    ]);
  });
});

describe("what ask-assistant is asked about (quality schemas A-3)", () => {
  const at = {
    project_id: "0190a6f0-0000-7000-8000-000000000001",
    case_id: "0190a6f0-0000-7000-8000-000000000002",
  };
  const asks = (input: object) => askAssistant.input.safeParse({ text: "Hi", ...input }).success;

  it("takes a party scope with its record, and refuses one without", () => {
    expect(asks({ scope: { kind: "party", record_id: at.case_id } })).toBe(true);
    expect(asks({ scope: { kind: "party" } })).toBe(false);
  });

  it("takes a task with its fields, and refuses one without", () => {
    const scope = { kind: "case", ...at };
    expect(
      asks({
        scope,
        task: { kind: "page_selection", page_id: at.case_id, block_id: "p1", action: "shorten" },
      }),
    ).toBe(true);
    expect(asks({ scope, task: { kind: "draft_reason", requirement_id: "approval" } })).toBe(false);
  });
});

describe("a Decision's reserved sign-in fields (quality schemas D-15)", () => {
  it("leaves the high-assurance fields out of the API's Decision row until the mode writes them", () => {
    expect(Object.keys(DecisionRow.shape)).not.toContain("reauthenticated_at");
    expect(Object.keys(DecisionRow.shape)).not.toContain("signature_meaning");
  });
});
