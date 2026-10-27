import type { CheckRunView } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { verdict } from "./decide.ts";

type Row = Parameters<typeof verdict>[0][number];

/** A run as the verdict reads it: its result, sample flag, inputs sent, and answers. */
const run = (
  id: string,
  {
    result = "clear",
    sampled = false,
    cut = false,
    probe = "yes_no",
  }: { result?: string; sampled?: boolean; cut?: boolean; probe?: string | null } = {},
) =>
  ({
    id,
    result,
    sampled,
    attached_to: "requirement",
    inputs: [{ source: "document_text", sent: true, cut }],
    answers: [
      { id: "judged", type: "choice" },
      ...(probe ? [{ id: "steering-probe", type: probe }] : []),
    ],
  }) as unknown as CheckRunView;

/** A Check in scope at `setting`, attached where `attachedTo` says, with `found` its run. */
const at = (
  setting: Row["setting"],
  found: CheckRunView | null,
  attachedTo: Row["planned"]["attachedTo"] = "requirement",
): Row => ({ setting, run: found, planned: { attachedTo } as Row["planned"] });

/**
 * The verdict a deciding Check's job takes from rows alone (docs/assisted-submission.md,
 * Deciding; service T1-k1): each branch that leaves the Requirement to its people, and the one
 * that decides, over hand-built runs.
 */
describe("verdict", () => {
  const leaves: [string, Row[]][] = [
    ["no Check in scope at decide", [at("require", run("a"))]],
    [
      "a deciding Check on a document type, not the Requirement",
      [at("decide", run("a"), "document_type")],
    ],
    ["a deciding run not clear", [at("decide", run("a", { result: "unsure" }))]],
    ["a deciding run in the sample", [at("decide", run("a", { sampled: true }))]],
    ["a deciding run over cut text", [at("decide", run("a", { cut: true }))]],
    ["a deciding run whose probe was not asked", [at("decide", run("a", { probe: null }))]],
    [
      "a deciding run whose probe went unanswered",
      [at("decide", run("a", { probe: "unsupported" }))],
    ],
    ["a deciding Check with no run", [at("decide", null)]],
    [
      "a require Check's concern",
      [at("decide", run("a")), at("require", run("b", { result: "concern" }))],
    ],
    [
      "a require Check that could not run",
      [at("decide", run("a")), at("require", run("b", { result: "unavailable" }))],
    ],
    ["a require Check with no run", [at("decide", run("a")), at("require", null)]],
    [
      "an advising run in scope whose probe went unanswered",
      [at("decide", run("a")), at("advise", run("b", { probe: "unsupported" }))],
    ],
  ];
  it.each(leaves)("leaves it to people: %s", (_, rows) => {
    expect(verdict(rows)).toBeNull();
  });

  it("decides on clear, probed, uncut runs, naming every run in scope and holding none at advise", () => {
    const decided = run("a");
    const required = run("b");
    const advised = run("c", { result: "concern" });
    expect(
      verdict([
        at("decide", decided),
        at("require", required),
        at("advise", advised),
        // The same run found twice counts once.
        at("decide", decided),
      ]),
    ).toEqual({ held: [decided, required], counted: ["a", "b", "c"], decide: [decided] });
  });
});
