import { describe, expect, it } from "vitest";
import { AddEvidence, AddRequirement, commandBodies, Decide } from "./commands.ts";
import { delegate } from "./contracts/assignments.ts";
import {
  closeCase,
  decide as decideContract,
  startCase,
  waiveRequirement,
} from "./contracts/commands.ts";
import { documentName } from "./inputs.ts";
import { ASK_TEXT_MAX, ASKS_MAX, COMMENT_MAX } from "./limits.ts";
import { CHECK_REASON_FIELD_LABEL, checkOverrideReasonLabels } from "./lists.ts";
import { personOnly, personOnlyMessage } from "./registry.ts";

const id = "0190f5a4-7c1e-7d3a-9b2f-1a2b3c4d5e6f";
const problems = (result: { error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  result.error?.issues.map((i) => [i.path.join("."), i.message]) ?? [];

describe("a command's body", () => {
  it("keeps every field it names", () => {
    const bodies = {
      "start-case": { process_id: id, record_id: id, intake_values: { why: "x" } },
      decide: { requirement_id: "budget", outcome: "Approve", evidence_ids: [id] },
      reconfirm: { decision_id: id },
      "add-evidence": { kind: "document", document_version_id: id, requirement_id: "budget" },
      "set-fact": { attribute: "amount", value: 3 },
      "add-requirement": { requirement_id: "legal", reason: "Vendor handles data." },
      "remove-requirement": { requirement_id: "budget", reason: "Renewal." },
      "waive-requirement": { requirement_id: "budget", reason: "Covered." },
      reassign: { requirement_id: "budget", assignee_actor_ids: [id] },
      "reopen-requirement": { requirement_id: "budget", reason: "Recheck." },
      "close-case": { reason: "Withdrawn." },
      "migrate-case": { process_version_id: id },
    };
    for (const [command, body] of Object.entries(bodies)) {
      expect(commandBodies[command as keyof typeof commandBodies].parse(body)).toEqual(body);
    }
    const inline = { process_id: id, values: { amount: 1 }, intake_form_response_id: id };
    expect(commandBodies["start-case"].parse(inline)).toEqual(inline);
  });

  it("needs a reason where a reason is asked, and trims a decision's", () => {
    expect(problems(commandBodies["close-case"].safeParse({ reason: "" }))).toHaveLength(1);
    expect(
      Decide.parse({ requirement_id: "budget", outcome: "Return", rationale: "  Old quote. " })
        .rationale,
    ).toBe("Old quote.");
  });

  it.each([
    ["add-requirement", { requirement_id: "legal" }],
    ["remove-requirement", { requirement_id: "budget" }],
    ["waive-requirement", { requirement_id: "budget" }],
    ["reopen-requirement", { requirement_id: "budget" }],
    ["close-case", {}],
  ] as const)(
    "%s keeps its reason trimmed, not blank, and at most 10,000 characters",
    (command, body) => {
      const parse = (reason: string) =>
        commandBodies[command].safeParse({ ...body, reason }) as Parameters<typeof problems>[0] & {
          data?: { reason: string };
        };
      expect(parse("  Covered.  ").data?.reason).toBe("Covered.");
      expect(problems(parse("   "))).toEqual([["reason", "Enter a reason."]]);
      expect(parse("x".repeat(COMMENT_MAX)).data?.reason).toHaveLength(COMMENT_MAX);
      expect(problems(parse("x".repeat(COMMENT_MAX + 1)))).toEqual([
        ["reason", "A reason is at most 10,000 characters."],
      ]);
    },
  );

  it("holds a decision's reason to 10,000 characters", () => {
    const decide = (rationale: string) =>
      Decide.safeParse({ requirement_id: "budget", outcome: "Return", rationale });
    expect(decide("x".repeat(COMMENT_MAX)).success).toBe(true);
    expect(problems(decide("x".repeat(COMMENT_MAX + 1)))).toEqual([
      ["rationale", "A reason is at most 10,000 characters."],
    ]);
  });

  it("takes a requirement by id or inline, not both", () => {
    const both = AddRequirement.safeParse({
      requirement_id: "legal",
      requirement: {
        id: "legal",
        name: "Legal review",
        kind: "review",
        satisfiedBy: { any: true },
        assignment: { role: "Legal" },
      },
      reason: "x",
    });
    expect(problems(both)).toEqual([["", "Choose a requirement or describe a new one, not both."]]);
  });

  it("needs an uploaded file's type, own name, and requirement, and no role", () => {
    const file = {
      kind: "document",
      file_id: id,
      document_type_slug: "quote",
      original_name: "quote.pdf",
      requirement_id: "budget",
    };
    expect(AddEvidence.parse(file)).toEqual(file);
    const said = {
      document_type_slug: "Choose a document type.",
      original_name: "Enter the file's name.",
      requirement_id: "Choose a requirement.",
    };
    for (const [field, message] of Object.entries(said)) {
      const { [field as keyof typeof file]: _dropped, ...rest } = file;
      expect(problems(AddEvidence.safeParse(rest))).toEqual([[field, message]]);
    }
    expect(problems(AddEvidence.safeParse({ ...file, role: "primary" }))).toEqual([
      ["role", "An uploaded file takes no role."],
    ]);
    expect(problems(AddEvidence.safeParse({ ...file, original_name: "" }))).toEqual([
      ["original_name", "Enter the file's name."],
    ]);
    expect(problems(AddEvidence.safeParse({ kind: "document" }))).toEqual([
      ["document_version_id", "Name the document version to add."],
    ]);
    expect(problems(AddEvidence.safeParse({ kind: "form_response" }))).toEqual([
      ["form_response_id", "Name the form response to add."],
    ]);
    // Without a file, none of them is needed.
    expect(AddEvidence.safeParse({ kind: "document", document_version_id: id }).success).toBe(true);
  });

  it("names a document trimmed, on one line, and at most 255 characters", () => {
    const parse = (name: string) =>
      AddEvidence.safeParse({ kind: "document", document_version_id: id, name });
    // documentName's sentences, pinned where they are made (inputs.test.ts).
    const says = (name: string) => [
      ["name", documentName.safeParse(name).error?.issues[0]?.message],
    ];
    expect(parse("  Quote  ").data?.name).toBe("Quote");
    expect(problems(parse(" "))).toEqual(says(" "));
    expect(parse("q".repeat(255)).success).toBe(true);
    expect(problems(parse("q".repeat(256)))).toEqual(says("q".repeat(256)));
    expect(problems(parse("Quote\tv2"))).toEqual(says("Quote\tv2"));
  });

  it("takes reasons past held checks, a kind of three, and text needed with Other", () => {
    const other = "0190f5a4-7c1e-7d3a-9b2f-1a2b3c4d5e70";
    const decide = (check_overrides: unknown) =>
      Decide.safeParse({ requirement_id: "documents", outcome: "Submit", check_overrides });
    const given = [
      { check_run_id: id, reason_kind: "check_wrong" },
      { check_run_id: other, reason_kind: "fix_later", reason: "  Monday.  " },
    ];
    expect(decide(given).data?.check_overrides).toEqual([
      given[0],
      { ...given[1], reason: "Monday." },
    ]);
    expect(
      commandBodies["start-case"].safeParse({
        process_id: id,
        intake_values: {},
        check_overrides: given,
      }).success,
    ).toBe(true);
    expect(problems(decide([{ check_run_id: id, reason_kind: "other" }]))).toEqual([
      ["check_overrides.0.reason", "Enter a reason."],
    ]);
    expect(problems(decide([{ check_run_id: id, reason_kind: "other", reason: "   " }]))).toEqual([
      ["check_overrides.0.reason", "Enter a reason."],
    ]);
    expect(
      decide([{ check_run_id: id, reason_kind: "other", reason: "Trading name." }]).success,
    ).toBe(true);
    expect(problems(decide([{ check_run_id: id, reason_kind: "maybe" }]))).toHaveLength(1);
    expect(
      decide([{ check_run_id: id, reason_kind: "fix_later", reason: "x".repeat(2000) }]).success,
    ).toBe(true);
    expect(
      problems(decide([{ check_run_id: id, reason_kind: "fix_later", reason: "x".repeat(2001) }])),
    ).toEqual([["check_overrides.0.reason", "A reason is at most 2,000 characters."]]);
    expect(problems(decide([]))).toHaveLength(1);
    expect([...Object.values(checkOverrideReasonLabels), CHECK_REASON_FIELD_LABEL]).toEqual([
      "The check is wrong",
      "Fixing it later",
      "Other",
      "More about the reason",
    ]);
    expect(decide(undefined).success).toBe(true);
  });

  it("takes a return's asks: a run for a suggestion only, and text for one in the reviewer's words, never suggested", () => {
    const decide = (asks: unknown) =>
      Decide.safeParse({ requirement_id: "approval", outcome: "Return", asks });
    const asks = [
      { about: { check: "vendor-on-quote" }, origin: "suggested", check_run_id: id },
      { about: { document: "quote", role: "Signed" }, origin: "named" },
      { about: { field: "vendor" }, origin: "named" },
      { about: { other: true }, origin: "named", text: "  Sign the second page.  " },
    ];
    expect(decide(asks).data?.asks).toEqual([
      ...asks.slice(0, 3),
      { ...asks[3], text: "Sign the second page." },
    ]);
    expect(decide(undefined).success).toBe(true);
    expect(decide([]).success).toBe(true);
    expect(problems(decide([{ about: { other: true }, origin: "named" }]))).toEqual([
      ["asks.0.text", "Enter what the requester must fix."],
    ]);
    expect(problems(decide([{ about: { other: true }, origin: "named", text: " " }]))).toEqual([
      ["asks.0.text", "Enter what the requester must fix."],
    ]);
    expect(problems(decide([{ about: { field: "vendor" }, origin: "named", text: "x" }]))).toEqual([
      ["asks.0.text", "Only an ask in your own words takes text."],
    ]);
    expect(problems(decide([{ about: { field: "vendor" }, origin: "named", text: "" }]))).toEqual([
      ["asks.0.text", "Only an ask in your own words takes text."],
    ]);
    const unsuggested = "A suggested ask names the run that suggested it, and only it does.";
    expect(problems(decide([{ about: { field: "vendor" }, origin: "suggested" }]))).toEqual([
      ["asks.0.check_run_id", unsuggested],
    ]);
    expect(
      problems(decide([{ about: { field: "vendor" }, origin: "named", check_run_id: id }])),
    ).toEqual([["asks.0.check_run_id", unsuggested]]);
    expect(
      problems(
        decide([{ about: { other: true }, origin: "suggested", check_run_id: id, text: "x" }]),
      ),
    ).toEqual([["asks.0.origin", "An ask in your own words is named, never suggested."]]);
    expect(
      problems(decide([{ about: { field: "vendor", role: "x" }, origin: "named" }])),
    ).toHaveLength(1);
    const long = { about: { other: true }, origin: "named", text: "x".repeat(ASK_TEXT_MAX) };
    expect(decide([long]).success).toBe(true);
    expect(problems(decide([{ ...long, text: "x".repeat(ASK_TEXT_MAX + 1) }]))).toEqual([
      ["asks.0.text", "An ask is at most 300 characters."],
    ]);
    const many = Array.from({ length: ASKS_MAX }, () => asks[2]);
    expect(decide(many).success).toBe(true);
    expect(problems(decide([...many, asks[2]]))).toEqual([
      ["asks", "A return carries at most 50 asks."],
    ]);
  });

  it("is a person's alone at a fixed tier 4, or with reasons to submit past a check", () => {
    const reasons = { check_overrides: [{ check_run_id: id, reason_kind: "check_wrong" }] };
    expect(personOnly(waiveRequirement, {})).toBe(true);
    expect(personOnly(closeCase, reasons)).toBe(false);
    for (const op of [startCase, decideContract]) {
      expect(personOnly(op, {})).toBe(false);
      expect(personOnly(op, reasons)).toBe(true);
      // Some input may need a person, as OpenAPI says.
      expect(personOnly(op)).toBe(true);
    }
    expect(personOnly(closeCase)).toBe(false);
    expect([personOnlyMessage(decideContract), personOnlyMessage(waiveRequirement)]).toEqual([
      "Only a person can submit past a check.",
      "Only a person can do this.",
    ]);
  });

  it("says what each field wants in its own words, absent or of the wrong type", () => {
    const bodies = { ...commandBodies, delegate: delegate.input };
    const said = Object.entries(bodies).flatMap(([command, body]) =>
      [
        {},
        ...Object.keys(body.shape).flatMap((key) => [5, "x", true, [5]].map((v) => ({ [key]: v }))),
      ]
        .flatMap((tried) => body.safeParse(tried).error?.issues ?? [])
        .map((i) => `${command} ${i.path.join(".")}: ${i.message}`),
    );
    expect(said.filter((s) => /Invalid|expected|Enter a value/.test(s))).toEqual([]);
    expect(said).toContain("override-veto reason: Enter a reason.");
    expect(said).toContain("reopen-case reason: Enter a reason.");
    expect(said).toContain("delegate starts_at: Enter a date and time.");
    expect(said).toContain("delegate requirement_kinds.0: Choose review, approval, or submission.");
  });
});
