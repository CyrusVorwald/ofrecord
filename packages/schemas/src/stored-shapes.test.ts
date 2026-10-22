import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { FormSchema } from "./form.ts";
import { StoredCheckOverride } from "./history.ts";
import { HistoryChange, HistoryDetail } from "./history-detail.ts";
import { ProcessDefinition } from "./process-definition.ts";
import { StoredReturnAsk } from "./return-asks.ts";
import { DefinitionSentences, VerificationReport } from "./verification.ts";
import { CaseViewDefinition } from "./views.ts";

/**
 * Stored shapes (docs/data-model.md, JSON columns): committed samples of what the product has
 * written, read by today's read schemas, which must keep every key. A change to one of these
 * schemas that fails here would leave stored rows unreadable: freeze the old schema as `...V<n>` and
 * upcast it in the one function that reads the column, then add a sample of the new shape.
 */
const sample = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/stored/${name}.json`, import.meta.url), "utf8"));

describe("stored shapes", () => {
  const details = sample("history-details") as { changes: { kind: string }[] }[];

  it("read every history detail as it was written", () => {
    for (const detail of details) expect(HistoryDetail.parse(detail)).toEqual(detail);
  });

  it("hold a sample of every kind of change, a Requirement snapshot, and a migration", () => {
    const kinds = new Set(details.flatMap((d) => d.changes.map((c) => c.kind)));
    expect([...kinds].sort()).toEqual(HistoryChange.options.map((o) => o.shape.kind.value).sort());
    expect(details.some((d) => d.changes.some((c) => "spec" in c))).toBe(true);
    expect(details.some((d) => "migration" in d)).toBe(true);
  });

  // A stored field with no sample could be renamed or tightened unseen (schemas C-3).
  it("hold, among them, every key a history detail stores", () => {
    expect([...new Set(details.flatMap((d) => Object.keys(d as object)))].sort()).toEqual(
      Object.keys(HistoryDetail.shape).sort(),
    );
  });

  it("read the purchase request's definition and intake form as they were saved", () => {
    const definition = sample("purchase-request-definition");
    expect(ProcessDefinition.parse(definition)).toEqual(definition);
    const form = sample("purchase-request-form");
    expect(FormSchema.parse(form)).toEqual(form);
  });

  it("read a definition with checks, and one with every part, as they were saved", () => {
    for (const name of ["checks-definition", "full-definition"]) {
      const definition = sample(name);
      expect(ProcessDefinition.parse(definition)).toEqual(definition);
    }
  });

  it("hold, among the definitions, every key a definition stores", () => {
    const names = ["purchase-request-definition", "checks-definition", "full-definition"];
    const keys = new Set(names.flatMap((n) => Object.keys(sample(n) as object)));
    expect([...keys].sort()).toEqual(Object.keys(ProcessDefinition.shape).sort());
  });

  it("read check overrides as written, one of each reason kind", () => {
    const overrides = sample("check-overrides") as { reason_kind: string }[];
    expect(z.array(StoredCheckOverride).parse(overrides)).toEqual(overrides);
    expect(new Set(overrides.map((o) => o.reason_kind))).toEqual(
      new Set(StoredCheckOverride.shape.reason_kind.options),
    );
  });

  it("read a return's asks as stored, one about each kind of thing and from each origin", () => {
    const asks = sample("return-asks") as z.infer<typeof StoredReturnAsk>[];
    expect(z.array(StoredReturnAsk).parse(asks)).toEqual(asks);
    expect(new Set(asks.map((a) => Object.keys(a.about)[0]))).toEqual(
      new Set(["check", "document", "field", "other"]),
    );
    expect(new Set(asks.map((a) => a.origin))).toEqual(new Set(["suggested", "named"]));
  });

  it("read the purchase request's saved version: its report, its sentences, and its changes", () => {
    const version = sample("purchase-request-version") as Record<string, unknown>;
    expect(VerificationReport.parse(version.verification_report)).toEqual(
      version.verification_report,
    );
    expect(DefinitionSentences.parse(version.sentences)).toEqual(version.sentences);
    expect(z.array(z.string()).parse(version.changes)).toEqual(version.changes);
  });

  it("read a View's definition as it is stored: the case query's tree", () => {
    const definition = sample("view-definition");
    expect(CaseViewDefinition.parse(definition)).toEqual(definition);
  });
});
