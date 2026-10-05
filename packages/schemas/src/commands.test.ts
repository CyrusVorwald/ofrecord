import { describe, expect, it } from "vitest";
import { AddEvidence, AddRequirement, commandBodies, Decide } from "./commands.ts";

const id = "0190f5a4-7c1e-7d3a-9b2f-1a2b3c4d5e6f";
const problems = (result: { error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  result.error?.issues.map((i) => [i.path.join("."), i.message]) ?? [];

describe("a command's body", () => {
  it("keeps every field it names", () => {
    const bodies = {
      "start-case": {
        process_id: id,
        record_id: id,
        values: { amount: 1 },
        intake_form_response_id: id,
        intake_values: { why: "x" },
      },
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
  });

  it("needs a reason where a reason is asked, and trims a decision's", () => {
    expect(problems(commandBodies["close-case"].safeParse({ reason: "" }))).toHaveLength(1);
    expect(
      Decide.parse({ requirement_id: "budget", outcome: "Return", rationale: "  Old quote. " })
        .rationale,
    ).toBe("Old quote.");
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
    expect(problems(both)).toEqual([["", "Give requirement_id or requirement, not both."]]);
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
    const refused =
      "A file_id needs document_type_slug, original_name, and requirement_id, and takes no role.";
    for (const field of ["document_type_slug", "original_name", "requirement_id"]) {
      const { [field as keyof typeof file]: _dropped, ...rest } = file;
      expect(problems(AddEvidence.safeParse(rest))).toEqual([["", refused]]);
    }
    expect(problems(AddEvidence.safeParse({ ...file, role: "primary" }))).toEqual([["", refused]]);
    expect(problems(AddEvidence.safeParse({ ...file, original_name: "" }))).toHaveLength(2);
    // Without a file, none of them is needed.
    expect(AddEvidence.safeParse({ kind: "document", document_version_id: id }).success).toBe(true);
  });

  it("names a document trimmed, on one line, and at most 255 characters", () => {
    const named = (name: string) => AddEvidence.safeParse({ kind: "document", name });
    expect(named("  Quote  ").data?.name).toBe("Quote");
    expect(problems(named(" "))).toEqual([["name", "Give the document a name."]]);
    expect(named("q".repeat(255)).success).toBe(true);
    expect(problems(named("q".repeat(256)))).toEqual([
      ["name", "A name can be up to 255 characters."],
    ]);
    expect(problems(named("Quote\tv2"))).toEqual([
      ["name", "A name cannot hold tabs or line breaks."],
    ]);
  });
});
