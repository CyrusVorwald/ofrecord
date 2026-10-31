import type { Check, Finding, ProcessDefinition } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { check, checkReferences, environment, withChecks } from "./fixtures/checks.ts";
import { purchaseRequest, references, withRequirement } from "./fixtures/purchase-request.ts";
import type { CheckEnvironment, References } from "./state.ts";
import { verify, verifyRequirement } from "./verify.ts";
import { modelInUse, unavailableSentence } from "./verify-checks.ts";

const ofCode = (list: Finding[], code: string) =>
  list.filter((f) => f.code === code).map(({ code: _code, ...rest }) => rest);

/** The findings of one code, under a deployment that runs every Check unless `env` says not. */
const found = (d: ProcessDefinition, code: string, env: CheckEnvironment = environment()) =>
  ofCode(verify(d, checkReferences(env)).findings, code);

const messages = (
  d: ProcessDefinition,
  code: string,
  refs: References = checkReferences(environment()),
) =>
  verify(d, refs)
    .findings.filter((f) => f.code === code)
    .map((f) => f.message);

const on = (id: string, ...checks: Check[]) => withChecks({ requirements: { [id]: checks } });
const decider = (patch: Partial<Check> = {}) =>
  check("c", "Quote check", { setting: "decide", threshold: 0.9, ...patch });
const blocking = (message: string, requirementIds?: string[]) => ({
  level: "blocking",
  message,
  checkIds: ["c"],
  ...(requirementIds ? { requirementIds } : {}),
});

describe("verify, on a definition's checks", () => {
  it("check-decides-judgement", () => {
    expect(found(on("budget", decider()), "check-decides-judgement")).toEqual([
      blocking(
        "Quote check cannot decide Budget review, which is a review and must be decided by a person.",
        ["budget"],
      ),
    ]);
    expect(messages(on("approval", decider()), "check-decides-judgement")).toEqual([
      "Quote check cannot decide Approval, which is an approval and must be decided by a person.",
    ]);
    expect(found(on("documents", decider()), "check-decides-judgement")).toEqual([]);
    expect(found(on("budget", decider({ setting: "require" })), "check-decides-judgement")).toEqual(
      [],
    );
  });

  it("check-decide-misplaced", () => {
    const d = withChecks({
      forms: [{ form: "purchase-request", checks: [decider()] }],
      documentTypes: [{ type: "quote", checks: [decider({ id: "d", name: "Total check" })] }],
    });
    expect(found(d, "check-decide-misplaced")).toEqual([
      blocking(
        "Quote check is set on Purchase request form, so it can advise or hold but not decide.",
      ),
      {
        ...blocking("Total check is set on the quote, so it can advise or hold but not decide."),
        checkIds: ["d"],
      },
    ]);
    const unlisted = withChecks({ forms: [{ form: "elsewhere", checks: [decider()] }] });
    expect(
      messages(unlisted, "check-decide-misplaced", { ...references, forms: ["elsewhere"] }),
    ).toEqual(["Quote check is set on elsewhere, so it can advise or hold but not decide."]);
  });

  it("check-cannot-satisfy", () => {
    const all = withRequirement("documents", {
      satisfiedBy: { all: true },
      assignment: { members: ["ana@example.org"] },
      checks: [decider()],
    });
    expect(found(all, "check-cannot-satisfy")).toEqual([
      blocking("Quote check cannot decide Quote, which everyone named must decide.", ["documents"]),
    ]);
    expect(found(on("documents", decider()), "check-cannot-satisfy")).toEqual([]);
  });

  it("check-unknown-input", () => {
    const value = (field: string): Check["answer"] => ({
      type: "value",
      of: "amount",
      compare: { op: "<=", with: { field } },
    });
    const onDocuments = on(
      "documents",
      check("c", "Quote check", {
        reads: [
          { field: "missing" },
          { fact: "nope" },
          { document: "budget" },
          { document: "quote", role: "signed" },
          { document: "quote" },
          { field: "vendor" },
          { fact: "amount" },
        ],
        answer: value("gone"),
      }),
    );
    expect(found(onDocuments, "check-unknown-input")).toEqual([
      blocking("Quote check reads missing, which Purchase request form does not have.", [
        "documents",
      ]),
      blocking("Quote check reads nope, which this project does not have.", ["documents"]),
      blocking("Quote check reads the budget, which Quote does not have.", ["documents"]),
      blocking("Quote check reads signed, which Quote does not have.", ["documents"]),
      blocking("Quote check reads gone, which Purchase request form does not have.", ["documents"]),
    ]);
    const roles = withRequirement("documents", {
      requires: { documents: [{ type: "quote", role: "signed" }, { type: "justification" }] },
      checks: [
        check("c", "Quote check", {
          reads: [{ document: "quote", role: "signed" }, { document: "quote" }],
        }),
      ],
    });
    expect(found(roles, "check-unknown-input")).toEqual([]);
    const elsewhere = withChecks({
      forms: [
        {
          form: "purchase-request",
          checks: [
            check("c", "Form check", {
              reads: [{ fact: "amount" }, { document: "quote" }, { field: "vendor" }],
            }),
          ],
        },
        {
          form: "supplier",
          checks: [
            check("s", "Supplier check", { reads: [{ field: "vendor" }, { field: "tax_id" }] }),
          ],
        },
      ],
      documentTypes: [
        {
          type: "quote",
          checks: [
            check("q", "Total check", {
              reads: [{ document: "justification" }, { document: "quote", role: "any" }],
            }),
          ],
        },
      ],
    });
    expect(messages(elsewhere, "check-unknown-input")).toEqual([
      "Form check reads Amount, which Purchase request form does not have.",
      "Form check reads the quote, which Purchase request form does not have.",
      "Supplier check reads vendor, which Supplier form does not have.",
      "Total check reads the justification, which the quote does not have.",
    ]);
    // A Form the references do not describe has its fields taken as known.
    expect(messages(onDocuments, "check-unknown-input", references)).toEqual([
      "Quote check reads nope, which this project does not have.",
      "Quote check reads the budget, which Quote does not have.",
      "Quote check reads signed, which Quote does not have.",
    ]);
  });

  it("check-no-input", () => {
    expect(
      found(on("documents", check("c", "Quote check", { reads: [] })), "check-no-input"),
    ).toEqual([
      blocking("Quote check reads nothing, so it has nothing to answer from.", ["documents"]),
    ]);
  });

  it("check-threshold-range", () => {
    const d = on("documents", decider({ threshold: 1.01, sample: -0.01 }));
    expect(found(d, "check-threshold-range")).toEqual([
      blocking("Quote check has a threshold of 1.01, which is not between 0 and 1.", ["documents"]),
      blocking("Quote check has a sample of -0.01, which is not between 0 and 1.", ["documents"]),
    ]);
    expect(
      messages(on("documents", decider({ threshold: 25000, sample: 0 })), "check-threshold-range"),
    ).toEqual(["Quote check has a threshold of 25,000, which is not between 0 and 1."]);
    expect(
      found(on("documents", decider({ threshold: 1, sample: 0 })), "check-threshold-range"),
    ).toEqual([]);
    expect(
      found(on("documents", decider({ threshold: 0, sample: 1 })), "check-threshold-range"),
    ).toEqual([]);
  });

  it("check-threshold-missing", () => {
    const { threshold: _threshold, ...unset } = decider();
    expect(found(on("documents", unset), "check-threshold-missing")).toEqual([
      blocking("Quote check decides on its own, so it needs a threshold.", ["documents"]),
    ]);
    expect(found(on("documents", decider()), "check-threshold-missing")).toEqual([]);
    expect(found(on("documents", check("c", "Quote check")), "check-threshold-missing")).toEqual(
      [],
    );
  });

  it("duplicate-id for checks, once however many share the id", () => {
    const thrice = check("same", "Quote check");
    const d = withChecks({
      forms: [{ form: "purchase-request", checks: [thrice] }],
      requirements: { documents: [thrice, thrice], budget: [check("other", "Budget check")] },
    });
    expect(found(d, "duplicate-id")).toEqual([
      { level: "blocking", message: "Two checks share the id same.", checkIds: ["same"] },
    ]);
    expect(found(on("documents", thrice), "duplicate-id")).toEqual([]);
  });

  it("check-expects-unknown", () => {
    const choice = (ids: string[], expect: string[]) =>
      on(
        "documents",
        check("c", "Quote check", {
          answer: { type: "choice", choices: ids.map((id) => ({ id, label: id })), expect },
        }),
      );
    expect(found(choice(["a", "b"], ["a", "y", "z"]), "check-expects-unknown")).toEqual([
      blocking("Quote check expects y and z, which its answers do not include.", ["documents"]),
    ]);
    for (const one of [choice(["a"], ["a"]), choice(["a"], []), choice([], ["z"])])
      expect(messages(one, "check-expects-unknown")).toEqual([
        "Quote check needs at least two choices.",
      ]);
    expect(messages(choice(["a", "b"], ["b"]), "check-expects-unknown")).toEqual([]);
    const score = (expectAtLeast: number) =>
      on(
        "documents",
        check("c", "Quote check", { answer: { type: "score", min: 1, max: 5, expectAtLeast } }),
      );
    expect(messages(score(6), "check-expects-unknown")).toEqual([
      "Quote check expects 6, which its answers do not include.",
    ]);
    expect(messages(score(0), "check-expects-unknown")).toEqual([
      "Quote check expects 0, which its answers do not include.",
    ]);
    expect(messages(score(1), "check-expects-unknown")).toEqual([]);
    expect(messages(score(5), "check-expects-unknown")).toEqual([]);
  });

  it("check-compare-type", () => {
    const compares = (
      of: "number" | "amount" | "date",
      source: { field: string } | { fact: string },
    ) =>
      on(
        "documents",
        check("c", "Quote check", {
          answer: { type: "value", of, compare: { op: "=", with: source } },
        }),
      );
    expect(found(compares("amount", { fact: "vendor" }), "check-compare-type")).toEqual([
      blocking("Quote check compares an amount with Vendor, which is text.", ["documents"]),
    ]);
    expect(
      [
        compares("date", { field: "units" }),
        compares("number", { field: "total" }),
        compares("amount", { fact: "urgent" }),
        compares("amount", { field: "needed_by" }),
        compares("number", { field: "vendor" }),
      ].flatMap((d) => messages(d, "check-compare-type")),
    ).toEqual([
      "Quote check compares a date with Units, which is a number.",
      "Quote check compares a number with Total, which is an amount.",
      "Quote check compares an amount with Urgent, which is yes or no.",
      "Quote check compares an amount with Needed by, which is a date.",
      "Quote check compares a number with Vendor name, which is text.",
    ]);
    const listed: References = {
      ...checkReferences(environment()),
      attributes: [
        ...references.attributes,
        { slug: "totals", name: "Totals", type: "currency", multiValue: true },
      ],
      formFields: [
        {
          slug: "purchase-request",
          name: "Purchase request form",
          fields: [{ slug: "sizes", label: "Sizes", type: "multi_select" }],
        },
      ],
    };
    expect(
      [compares("amount", { fact: "totals" }), compares("number", { field: "sizes" })].flatMap(
        (d) => messages(d, "check-compare-type", listed),
      ),
    ).toEqual([
      "Quote check compares an amount with Totals, which is a list.",
      "Quote check compares a number with Sizes, which is a list.",
    ]);
    const timestamp: References = {
      ...checkReferences(environment()),
      attributes: [
        ...references.attributes,
        { slug: "signed_at", name: "Signed at", type: "timestamp" },
        { slug: "stars", name: "Stars", type: "rating" },
      ],
    };
    for (const d of [
      compares("amount", { fact: "amount" }),
      compares("amount", { field: "units" }),
      compares("number", { field: "units" }),
      compares("date", { field: "needed_by" }),
      compares("date", { fact: "signed_at" }),
      compares("number", { fact: "stars" }),
      compares("amount", { fact: "missing" }),
    ])
      expect(messages(d, "check-compare-type", timestamp)).toEqual([]);
    expect(
      messages(compares("date", { field: "units" }), "check-compare-type", references),
    ).toEqual([]);
  });

  it("check-return-reason", () => {
    const reason = check("c", "Quote check", { reads: [{ returnReason: true }] });
    // Budget review is returned by nothing: Approval returns Quote only.
    expect(found(on("budget", reason), "check-return-reason")).toEqual([
      blocking("Quote check reads the reviewer's reason, but nothing returns Budget review.", [
        "budget",
      ]),
    ]);
    // Quote is returned by the default Return of the reviews that depend on it.
    const byDefault = withChecks(
      { requirements: { documents: [reason], budget: [reason] } },
      withRequirement("approval", {
        outcomes: [
          { name: "Approve", effect: "satisfies" },
          { name: "Return", effect: "returns", returns: ["budget"] },
        ],
      }),
    );
    expect(messages(byDefault, "check-return-reason")).toEqual([]);
    const elsewhere = withChecks({
      forms: [{ form: "purchase-request", checks: [reason] }],
      documentTypes: [{ type: "quote", checks: [reason] }],
    });
    expect(messages(elsewhere, "check-return-reason")).toEqual([
      "Quote check reads the reviewer's reason, but nothing returns Purchase request form.",
      "Quote check reads the reviewer's reason, but nothing returns the quote.",
    ]);
  });

  it("check-never-runs", () => {
    const d = withChecks({
      forms: [
        { form: "purchase-request", checks: [check("a", "Intake check")] },
        { form: "supplier", checks: [check("b", "Supplier check")] },
      ],
      documentTypes: [
        { type: "quote", checks: [check("c", "Quote check")] },
        { type: "budget", checks: [check("d", "Budget check")] },
      ],
    });
    expect(found(d, "check-never-runs")).toEqual([
      {
        level: "warning",
        message: "Supplier check is set on Supplier form, which this process never asks for.",
        checkIds: ["b"],
      },
      {
        level: "warning",
        message: "Budget check is set on the budget, which this process never asks for.",
        checkIds: ["d"],
      },
    ]);
  });

  it("check-capped", () => {
    const capped = (env: CheckEnvironment, ...checks: Check[]) =>
      messages(on("documents", ...checks), "check-capped", checkReferences(env));
    expect(
      found(on("documents", decider()), "check-capped", environment({ ceiling: "require" })),
    ).toEqual([
      {
        level: "warning",
        message: "Quote check is set to decide, but this deployment allows require at most.",
        checkIds: ["c"],
        requirementIds: ["documents"],
      },
    ]);
    expect(capped(environment({ ceiling: "decide" }), decider())).toEqual([]);
    expect(capped(environment({ ceiling: "advise" }), check("c", "Quote check"))).toEqual([]);
    const unsure = environment({
      model: { answerTypes: ["yes_no"], reportsConfidence: false },
    });
    expect(
      capped(
        unsure,
        decider(),
        check("r", "Require check", { setting: "require" }),
        check("a", "Advise check"),
      ),
    ).toEqual([
      "Quote check is set to decide, but this deployment allows advise at most.",
      "Require check is set to require, but this deployment allows advise at most.",
    ]);
  });

  it("checks-unavailable", () => {
    const d = withChecks({
      forms: [{ form: "purchase-request", checks: [check("f", "Form check")] }],
      requirements: {
        documents: [decider({ answer: { type: "score", min: 1, max: 5, expectAtLeast: 3 } })],
      },
    });
    const unavailable = [
      "Checks are unavailable in this deployment, so Form check will not run.",
      "Checks are unavailable in this deployment, so Quote check will not run.",
    ];
    for (const env of [environment({ model: null }), environment({ ceiling: "off" })]) {
      expect(messages(d, "checks-unavailable", checkReferences(env))).toEqual(unavailable);
      expect(messages(d, "check-capped", checkReferences(env))).toEqual([]);
      expect(messages(d, "check-unsupported-answer", checkReferences(env))).toEqual([]);
    }
    expect(
      found(on("documents", decider()), "checks-unavailable", environment({ model: null })),
    ).toEqual([
      {
        level: "warning",
        message: "Checks are unavailable in this deployment, so Quote check will not run.",
        checkIds: ["c"],
        requirementIds: ["documents"],
      },
    ]);
    expect(messages(d, "checks-unavailable")).toEqual([]);
    const line = "Checks are unavailable in this deployment.";
    expect(unavailableSentence(environment({ model: null }))).toBe(line);
    expect(unavailableSentence(environment({ ceiling: "off" }))).toBe(line);
    expect(unavailableSentence()).toBe(line);
    expect(unavailableSentence(environment())).toBeNull();
  });

  it("check-unsupported-answer", () => {
    const answers: Check["answer"][] = [
      { type: "yes_no" },
      {
        type: "choice",
        choices: [
          { id: "a", label: "A" },
          { id: "b", label: "B" },
        ],
        expect: ["a"],
      },
      { type: "score", min: 1, max: 5, expectAtLeast: 3 },
      { type: "value", of: "amount", compare: { op: "=", with: { fact: "amount" } } },
    ];
    const d = on(
      "documents",
      ...answers.map((answer, i) => check(`c${i}`, `Check ${i}`, { answer })),
    );
    const only = (answerTypes: Check["answer"]["type"][]) =>
      messages(
        d,
        "check-unsupported-answer",
        checkReferences(environment({ model: { answerTypes, reportsConfidence: true } })),
      );
    expect(only(["value"])).toEqual([
      "Check 0 asks for a yes or no answer, which this deployment's model cannot give.",
      "Check 1 asks for one of named choices, which this deployment's model cannot give.",
      "Check 2 asks for a score, which this deployment's model cannot give.",
    ]);
    expect(only(["yes_no"])).toContain(
      "Check 3 asks for a value, which this deployment's model cannot give.",
    );
    expect(only(["yes_no", "choice", "score", "value"])).toEqual([]);
    expect(
      found(
        on("documents", check("c", "Quote check")),
        "check-unsupported-answer",
        environment({ model: { answerTypes: [], reportsConfidence: true } }),
      ),
    ).toEqual([
      {
        level: "warning",
        message:
          "Quote check asks for a yes or no answer, which this deployment's model cannot give.",
        checkIds: ["c"],
        requirementIds: ["documents"],
      },
    ]);
  });

  it("check-weakens-separation", () => {
    expect(found(on("documents", decider()), "check-weakens-separation")).toEqual([
      {
        level: "warning",
        message:
          "Quote check may decide Quote, so Approval will not be compared with a person's decision.",
        checkIds: ["c"],
        requirementIds: ["documents", "approval"],
      },
    ]);
    expect(
      found(on("documents", decider({ setting: "require" })), "check-weakens-separation"),
    ).toEqual([]);
    const self = withRequirement(
      "documents",
      { distinctFrom: ["documents"], checks: [decider()] },
      withRequirement("approval", { distinctFrom: [] }),
    );
    expect(found(self, "check-weakens-separation")).toEqual([]);
    // The rule written on the decided requirement weakens the same comparison.
    const naming = withRequirement(
      "documents",
      { distinctFrom: ["budget"], checks: [decider()] },
      withRequirement("approval", { distinctFrom: [] }),
    );
    expect(messages(naming, "check-weakens-separation")).toEqual([
      "Quote check may decide Quote, so Budget review will not be compared with a person's decision.",
    ]);
  });

  it("keeps the findings of two checks that share a name, each pointing at its own check", () => {
    const unknown = (id: string) => check(id, "Same check", { reads: [{ field: "nope" }] });
    const d = withChecks({ requirements: { documents: [unknown("c")], budget: [unknown("d")] } });
    expect(found(d, "check-unknown-input")).toEqual([
      blocking("Same check reads nope, which Purchase request form does not have.", ["documents"]),
      {
        ...blocking("Same check reads nope, which Purchase request form does not have.", [
          "budget",
        ]),
        checkIds: ["d"],
      },
    ]);
  });

  it("check-unproven", () => {
    const d = on("documents", decider());
    expect(found(d, "check-unproven")).toEqual([
      {
        level: "warning",
        message: "Quote check is set to decide but has 0 of the 60 scored runs it needs.",
        checkIds: ["c"],
        requirementIds: ["documents"],
      },
    ]);
    const unproven = (env: Partial<CheckEnvironment>) =>
      messages(d, "check-unproven", checkReferences(environment(env)));
    expect(
      unproven({ current: { c: "advise" }, figures: { c: { hits: 59, scored: 59 } } }),
    ).toEqual(["Quote check is set to decide but has 59 of the 60 scored runs it needs."]);
    expect(unproven({ figures: { c: { hits: 1, scored: 1 } } })).toEqual([
      "Quote check is set to decide but has 1 of the 60 scored runs it needs.",
    ]);
    expect(
      unproven({ current: { c: "require" }, figures: { c: { hits: 60, scored: 60 } } }),
    ).toEqual([]);
    expect(unproven({ current: { c: "decide" } })).toEqual([]);
    expect(
      messages(
        on("documents", check("c", "Quote check", { setting: "require" })),
        "check-unproven",
      ),
    ).toEqual([]);
  });

  it("check-setting-raised", () => {
    const d = on("documents", check("c", "Quote check", { setting: "require" }));
    const raised = (current: CheckEnvironment["current"]) =>
      found(
        d,
        "check-setting-raised",
        environment({ current, figures: { c: { hits: 40, scored: 50 } } }),
      );
    expect(raised({ c: "advise" })).toEqual([
      {
        level: "ok",
        message:
          "Quote check moves from advise to require. Reviewers agreed with it in 40 of 50 scored runs.",
        checkIds: ["c"],
        requirementIds: ["documents"],
      },
    ]);
    expect(raised({})).toEqual([]);
    expect(raised({ c: "require" })).toEqual([]);
    expect(raised({ c: "decide" })).toEqual([]);
    expect(
      messages(
        on("documents", decider()),
        "check-setting-raised",
        checkReferences(environment({ current: { c: "require" } })),
      ),
    ).toEqual([
      "Quote check moves from require to decide. Reviewers agreed with it in 0 of 0 scored runs.",
    ]);
  });

  it("check-reads", () => {
    const d = withRequirement("documents", {
      requires: { documents: [{ type: "quote", role: "signed" }, { type: "justification" }] },
      checks: [
        check("c", "Quote check", {
          reads: [
            { field: "vendor" },
            { fact: "amount" },
            { document: "justification" },
            { document: "quote", role: "signed" },
            { returnReason: true },
          ],
        }),
      ],
    });
    expect(found(d, "check-reads")).toEqual([
      {
        level: "ok",
        message:
          "Quote check sends Vendor name, Amount, the justification, signed, and the reviewer's reason to the model this deployment uses.",
        checkIds: ["c"],
        requirementIds: ["documents"],
      },
    ]);
  });

  it("unknown-reference for a forms or documentTypes entry", () => {
    const d = withChecks({
      forms: [
        { form: "purchase-request", checks: [] },
        { form: "gone", checks: [] },
      ],
      documentTypes: [
        { type: "quote", checks: [] },
        { type: "missing", checks: [] },
      ],
    });
    expect(messages(d, "unknown-reference")).toEqual([
      "Purchase request refers to gone, which does not exist.",
      "Purchase request refers to missing, which does not exist.",
    ]);
  });

  it("runs Checks on the model only while the ceiling is above off", () => {
    const model = environment().model;
    expect(modelInUse("advise", model)).toBe(model);
    expect(modelInUse("off", model)).toBeNull();
    expect(modelInUse("decide", null)).toBeNull();
    expect(modelInUse("decide", undefined)).toBeNull();
  });

  it("defaults to no adapter and a ceiling of off, so every check is unavailable", () => {
    const d = on("documents", check("c", "Quote check"));
    expect(messages(d, "checks-unavailable", references)).toEqual([
      "Checks are unavailable in this deployment, so Quote check will not run.",
    ]);
  });

  it("passes a definition with checks under a confident adapter and a ceiling of decide with only check-reads", () => {
    const d = withChecks(
      {
        forms: [
          {
            form: "purchase-request",
            checks: [check("f", "Form check", { reads: [{ field: "vendor" }] })],
          },
        ],
        documentTypes: [
          {
            type: "quote",
            checks: [
              check("q", "Total check", {
                setting: "require",
                answer: {
                  type: "value",
                  of: "amount",
                  compare: { op: "<=", with: { fact: "amount" }, within: 1 },
                },
              }),
            ],
          },
        ],
        requirements: {
          documents: [decider({ reads: [{ document: "quote" }, { returnReason: true }] })],
        },
      },
      withRequirement("approval", { distinctFrom: [] }),
    );
    const env = environment({ current: { c: "decide" }, figures: { c: { hits: 60, scored: 60 } } });
    const report = verify(d, checkReferences(env));
    const extra = report.findings.filter(
      (f) => !verify(purchaseRequest, references).findings.some((p) => p.message === f.message),
    );
    expect(report.blocking).toBe(false);
    expect(extra.map((f) => f.message)).toEqual([
      "Form check sends Vendor name to the model this deployment uses.",
      "Total check sends the quote to the model this deployment uses.",
      "Quote check sends the quote and the reviewer's reason to the model this deployment uses.",
    ]);
  });

  it("verifies the checks of one requirement added inline", () => {
    const d = withChecks({
      documentTypes: [{ type: "budget", checks: [check("t", "Budget check")] }],
    });
    const added = {
      id: "extra",
      name: "Extra review",
      kind: "review" as const,
      satisfiedBy: { any: true as const },
      assignment: { role: "Finance" },
      checks: [decider({ reads: [] })],
    };
    const report = verifyRequirement(added, d, checkReferences(environment()));
    expect(report.findings.map((f) => [f.code, f.requirementIds])).toEqual([
      ["check-decides-judgement", ["extra"]],
      ["check-no-input", ["extra"]],
      ["check-unproven", ["extra"]],
      ["review-without-deadline", ["extra"]],
      ["sod-submitter", ["extra"]],
    ]);
    // A check id the definition already holds is refused on the added requirement.
    const reused = { ...added, checks: [check("t", "Extra check")] };
    expect(
      verifyRequirement(reused, d, checkReferences(environment())).findings.map((f) => f.message),
    ).toContain("Two checks share the id t.");
  });
});
