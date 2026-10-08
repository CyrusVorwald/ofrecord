import type { AnswerInput, ModelPort } from "@ofrecord/ports";
import { scriptedModel } from "@ofrecord/ports/testing";
import type { CheckRunView, HeldCheck } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { one, rows } from "../session/index.ts";
import { bindQuote, purchaseWithChecks, yesNoCheck } from "../testing/checks.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  type StartedCase,
} from "../testing/harness.ts";

/** A `require` Check holds a submit until it is fixed or a person gives a reason (A3, A5, A15). */
describe.skipIf(!hasDatabase())("holding a submission", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  let objectId: string;
  let processVersionId: string;
  /** Model versions, so each model asks again where an earlier one stored a run. */
  let version = 0;
  const HELD_ONE = "This cannot be submitted yet. 1 check needs a fix or a reason.";
  const STALE = "This changed after it was checked. Check it again.";

  /** Concern on a quote without "acme", or a vendor named "unknown"; `confidence` otherwise 0.9. */
  const model = (options: { confidence?: number; before?: () => Promise<void> } = {}) => {
    version += 1;
    const confidence = options.confidence ?? 0.9;
    const reads = (input: AnswerInput, source: string, word: RegExp) =>
      input.state.some((s) => s.source === source && word.test(s.text));
    const m = scriptedModel({
      describe: { model: { name: "scripted", version: String(version) } },
      answers: {
        "vendor-on-quote": (_, input) => ({
          type: "yes_no",
          yes: reads(input, "document_text", /acme/i) ? 0.9 : 0.1,
          confidence,
        }),
        "vendor-named": (_, input) => ({
          type: "yes_no",
          yes: reads(input, "form_field", /unknown/i) ? 0.1 : 0.9,
          confidence,
        }),
        "quote-signed": (_, input) => ({
          type: "yes_no",
          yes: reads(input, "document_text", /signed/i) ? 0.9 : 0.1,
          confidence,
        }),
        "reason-given": () => ({ type: "yes_no", yes: 0.1, confidence }),
      },
    });
    const before = options.before;
    const used: ModelPort & { calls: AnswerInput[] } = before
      ? {
          ...m,
          answer: async (input) => {
            await before();
            return m.answer(input);
          },
        }
      : m;
    h.useModel(used);
    return m;
  };

  beforeAll(async () => {
    h = await createHarness();
    const installed = await purchaseWithChecks(h, {
      form: [
        yesNoCheck("vendor-named", [{ field: "vendor" }], {
          name: "Vendor named",
          setting: "require",
        }),
        yesNoCheck("reason-given", [{ field: "reason" }], { name: "Reason given" }),
      ],
      quote: [yesNoCheck("quote-signed", [{ document: "quote" }], { name: "Quote signed" })],
      documents: [
        yesNoCheck("vendor-on-quote", [{ document: "quote" }, { field: "vendor" }], {
          name: "Vendor on quote",
          setting: "require",
        }),
      ],
    });
    projectId = installed.projectId;
    processId = installed.processId;
    objectId = installed.objectId;
    processVersionId = installed.processVersionId;
  });
  afterAll(async () => {
    await h.close();
  });

  const startInput = (vendor: string, extra: Record<string, unknown> = {}) => ({
    project_id: projectId,
    process_id: processId,
    intake_values: { amount: { amount: "1250.00", currency: "USD" }, vendor, reason: "Laptops" },
    ...extra,
  });
  /** A case with a quote holding `quote` and a justification bound toward Quote and justification. */
  const ready = async (quote: string) => {
    const c = await h.run<StartedCase>("start-case", "requester", startInput("Northwind"));
    const caseId = c.case.id;
    const quoteVersion = await bindQuote(h, caseId, quote);
    const justification = await h.seedDocument({
      name: "Justification",
      typeSlug: "justification",
      projectId,
    });
    await h.run("add-evidence", "requester", {
      project_id: projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: justification.versionIds[0],
      requirement_id: "documents",
    });
    return { caseId, quoteVersion };
  };
  /** A newer Version of the case's quote, holding `text`, bound in its place. */
  const rebind = async (caseId: string, quoteVersion: string, text: string) => {
    const [quote] = await h.sql("admin", (tx) =>
      rows<{ document_id: string }>(
        tx,
        sql`SELECT document_id FROM document_versions WHERE id = ${quoteVersion}`,
      ),
    );
    const documentId = quote?.document_id as string;
    const { versionIds } = await h.seedDocument({
      name: "Quote",
      typeSlug: "quote",
      projectId,
      documentId,
      text,
    });
    await h.run("add-evidence", "requester", {
      project_id: projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: versionIds.at(-1),
      requirement_id: "documents",
    });
  };
  const submitInput = (caseId: string, extra: Record<string, unknown> = {}) => ({
    project_id: projectId,
    case_id: caseId,
    requirement_id: "documents",
    outcome: "Submit",
    ...extra,
  });
  const submit = (
    caseId: string,
    extra: Record<string, unknown> = {},
    by = h.caller("requester"),
  ) => h.run<StartedCase>("decide", by, submitInput(caseId, extra));
  const heldBy = async (run: Promise<unknown>) => {
    const error = await failure(run);
    return { error, checks: error.details.checks as HeldCheck[] };
  };
  const reason = (check_run_id: string | undefined, reason_kind: string, text?: string) => ({
    check_run_id,
    reason_kind,
    ...(text ? { reason: text } : {}),
  });
  const history = (caseId: string) =>
    h.sql("admin", (tx) =>
      rows<{
        command: string;
        check_run_ids: string[];
        check_overrides: unknown[];
        actor_id: string;
        subject_actor_id: string;
      }>(
        tx,
        sql`SELECT command, check_run_ids, check_overrides, actor_id, subject_actor_id FROM case_history WHERE case_id = ${caseId} ORDER BY sequence`,
      ),
    );
  const runsOf = (caseId: string) =>
    h.run<{ items: CheckRunView[] }>("list-check-runs", "requester", {
      project_id: projectId,
      case_id: caseId,
    });
  const count = (table: "cases" | "records" | "check_runs") =>
    h.sql(
      "admin",
      async (tx) =>
        (await one<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM ${sql.raw(table)}`))?.n,
    );
  /** The intake Form's checks asked for over a draft of `vendor`, as the page asks while it is filled. */
  const draft = (vendor: string, process = processId) =>
    h.run<{ items: CheckRunView[] }>("run-checks", "requester", {
      project_id: projectId,
      process_id: process,
      form: "purchase-request",
      values: startInput(vendor).intake_values,
    });
  const definition = () =>
    h.sql("admin", async (tx) => {
      const found = await one<{ definition: unknown }>(
        tx,
        sql`SELECT definition FROM process_versions WHERE id = ${processVersionId}`,
      );
      return found?.definition;
    });
  const version_ = async (caseId: string) =>
    (
      await h.run<{ case: { version: number } }>("get-case", "requester", {
        project_id: projectId,
        case_id: caseId,
      })
    ).case.version;

  it("holds a submit on a concern, lets the fix through, and takes a reason the reviewer sees (A3)", async () => {
    model();
    const { caseId, quoteVersion } = await ready("Northwind quote");
    const before = await version_(caseId);
    const { error, checks } = await heldBy(submit(caseId));
    expect(error.message).toBe(HELD_ONE);
    expect(checks).toEqual([
      {
        check_run_id: expect.any(String),
        check_id: "vendor-on-quote",
        check_name: "Vendor on quote",
        requirement_id: "documents",
        requirement_name: "Quote and justification",
        result: "concern",
        ask_id: null,
        sentence: "The check Vendor on quote found a concern.",
        prompt: "Fix this, or give a reason to submit anyway. The reviewer will see your reason.",
      },
    ]);
    const refused = await h.auditDetails<{ code: string }>("command_refused", caseId);
    expect(refused.map((d) => d.code)).toEqual(["check-held"]);
    expect(await version_(caseId)).toBe(before);
    const held = (await runsOf(caseId)).items.find((r) => r.id === checks[0]?.check_run_id);
    expect(held).toMatchObject({ case_id: caseId, moment: "submit", result: "concern" });

    await rebind(caseId, quoteVersion, "Acme quote");
    await submit(caseId);
    const clear = (await runsOf(caseId)).items.filter(
      (r) => r.check_id === "vendor-on-quote" && r.result === "clear",
    );
    expect(clear).toHaveLength(1);
    const submitted = (await history(caseId)).at(-1);
    expect(submitted).toMatchObject({
      command: "decide",
      check_run_ids: [clear[0]?.id],
      check_overrides: [],
    });
    expect(submitted?.subject_actor_id).toBe(submitted?.actor_id);

    const other = await ready("Northwind quote");
    const { checks: again } = await heldBy(submit(other.caseId));
    const why = "Northwind trades as Acme.";
    h.clock.advance(60_000);
    await submit(other.caseId, { check_overrides: [reason(again[0]?.check_run_id, "other", why)] });
    const runId = again[0]?.check_run_id as string;
    expect((await history(other.caseId)).at(-1)?.check_overrides).toEqual([
      { check_run_id: runId, check_id: "vendor-on-quote", reason_kind: "other", reason: why },
    ]);
    expect(await h.auditDetails("check.overridden", other.caseId)).toEqual([
      {
        command: "decide",
        history_id: expect.any(String),
        check_run_id: runId,
        check_id: "vendor-on-quote",
        reason_kind: "other",
        reason: why,
      },
    ]);
    const run = await h.run<CheckRunView>("get-check-run", "reviewer", {
      project_id: projectId,
      check_run_id: runId,
    });
    expect(run.override).toMatchObject({
      actor_id: h.people.requester.id,
      reason_kind: "other",
      reason: why,
    });
    expect(run.reviewer_sentences).toEqual([
      "The check Vendor on quote found a concern. Confidence 90%.",
      `${h.people.requester.displayName} submitted despite this concern. Reason: Other. ${why}`,
    ]);
    // A read as of before the submit shows no reason yet.
    const earlier = await h.run<CheckRunView>("get-check-run", "reviewer", {
      project_id: projectId,
      check_run_id: runId,
      as_of: run.created_at,
    });
    expect(earlier.override).toBeNull();
  });

  it("holds a start on its intake form's checks, creating nothing, and joins the run to the case", async () => {
    model();
    const cases = await count("cases");
    const records = await count("records");
    const { checks } = await heldBy(h.run("start-case", "requester", startInput("Unknown vendor")));
    expect(checks.map((c) => [c.check_id, c.requirement_id, c.sentence])).toEqual([
      ["vendor-named", null, "The check Vendor named found a concern."],
    ]);
    expect([await count("cases"), await count("records")]).toEqual([cases, records]);
    const refused = await h.auditDetails<{ command: string; code: string }>(
      "command_refused",
      processId,
    );
    expect(refused.at(-1)).toMatchObject({ command: "start-case", code: "check-held" });

    const runId = checks[0]?.check_run_id;
    const started = await h.run<StartedCase>(
      "start-case",
      "requester",
      startInput("Unknown vendor", { check_overrides: [reason(runId, "check_wrong")] }),
    );
    const joined = await runsOf(started.case.id);
    expect(joined.items.map((r) => [r.id, r.case_id, r.override?.reason_kind])).toEqual([
      [runId, started.case.id, "check_wrong"],
    ]);
    expect((await history(started.case.id))[0]).toMatchObject({
      command: "start_case",
      check_run_ids: [runId],
    });
    // A second start from the same draft asks again, since the run joined the first Case.
    const { checks: second } = await heldBy(
      h.run("start-case", "requester", startInput("Unknown vendor")),
    );
    expect(second[0]?.check_run_id).not.toBe(runId);
    expect((await runsOf(started.case.id)).items.map((r) => r.id)).toEqual([runId]);

    // The runs asked while the form was filled join the case, and the entry names them all, the
    // advise one too, so each can be scored.
    const asked = (await draft("Northwind")).items;
    const filled = await h.run<StartedCase>("start-case", "requester", startInput("Northwind"));
    expect((await runsOf(filled.case.id)).items.map((r) => r.check_id).sort()).toEqual([
      "reason-given",
      "vendor-named",
    ]);
    expect([...((await history(filled.case.id))[0]?.check_run_ids ?? [])].sort()).toEqual(
      asked.map((r) => r.id).sort(),
    );
  });

  it("joins a draft's runs to one of two cases started from it at once; the other asks again", async () => {
    model();
    const asked = (await draft("Parallel vendor")).items;
    const starts = await Promise.allSettled(
      [1, 2].map(() =>
        h.run<StartedCase>("start-case", "requester", startInput("Parallel vendor")),
      ),
    );
    for (const s of starts) if (s.status === "rejected") expect(s.reason.message).toBe(STALE);
    const rested = await Promise.all(
      starts
        .flatMap((s) => (s.status === "fulfilled" ? [s.value.case.id] : []))
        .map(async (id) => ({
          ids: (await history(id))[0]?.check_run_ids ?? [],
          joined: (await runsOf(id)).items.map((r) => r.id),
        })),
    );
    // Each run is rested on by the one case it joined.
    const all = rested.flatMap((r) => r.ids);
    expect(new Set(all).size).toBe(all.length);
    for (const r of rested) expect(r.joined).toEqual(expect.arrayContaining(r.ids));
    expect(all).toContain(asked.find((r) => r.check_id === "vendor-named")?.id);
  });

  it("refuses a reason naming another process's run, and goes stale when the version moves", async () => {
    model();
    const saved = await definition();
    const copy = await h.run<{ id: string }>("create-process", "admin", {
      project_id: projectId,
      object_id: objectId,
      name: "Purchase copy",
      slug: "purchase-copy",
    });
    await h.run("save-process-version", "admin", {
      project_id: projectId,
      process_id: copy.id,
      definition: saved,
    });
    const foreign = (await draft("Unknown vendor", copy.id)).items.find(
      (r) => r.check_id === "vendor-named",
    );
    const outside = await failure(
      h.run(
        "start-case",
        "requester",
        startInput("Unknown vendor", { check_overrides: [reason(foreign?.id, "check_wrong")] }),
      ),
    );
    expect(outside.details.issues).toEqual([
      {
        path: ["check_overrides", 0, "check_run_id"],
        message: "That check run is not one this submit rests on.",
      },
    ]);

    // A new version saved while the check runs leaves its run under the old one.
    const save = () =>
      h.run("save-process-version", "admin", {
        project_id: projectId,
        process_id: processId,
        definition: saved,
      });
    model({ before: async () => void (await save()) });
    const moved = await failure(h.run("start-case", "requester", startInput("Moved vendor")));
    expect(moved.message).toBe(STALE);
  });

  it("asks nothing for a start on an archived project or with invalid intake values", async () => {
    const m = model();
    const bad = startInput("Unknown vendor");
    const invalid = await failure(
      h.run("start-case", "requester", {
        ...bad,
        intake_values: { ...bad.intake_values, amount: "lots" },
      }),
    );
    expect(isServiceError(invalid, "invalid")).toBe(true);
    const archive = (at: string | null) =>
      h.sql("admin", (tx) =>
        tx.execute(
          sql`UPDATE projects SET archived_at = ${at}::timestamptz WHERE id = ${projectId}`,
        ),
      );
    await archive(new Date().toISOString());
    try {
      const archived = await failure(h.run("start-case", "requester", bad));
      expect(archived.details.refusal).toMatchObject({ code: "project-archived" });
    } finally {
      await archive(null);
    }
    expect(m.calls).toHaveLength(0);
  });

  it("asks again on a re-submit of a satisfied submission, and holds a file with no text", async () => {
    h.useModel({});
    const { caseId } = await ready("Northwind quote");
    await submit(caseId);
    const m = model();
    const { checks } = await heldBy(submit(caseId));
    expect(checks.map((c) => [c.check_id, c.result])).toEqual([["vendor-on-quote", "concern"]]);
    expect(m.calls.length).toBeGreaterThan(0);

    // A file whose text cannot be read.
    const processing = h.ports.documentProcessing;
    const extractText = processing.extractText;
    processing.extractText = async () => ({ unsupported: true });
    const blank = await ready("Scan").finally(() => {
      processing.extractText = extractText;
    });
    const { checks: unreadable } = await heldBy(submit(blank.caseId));
    expect(unreadable.map((c) => [c.result, c.sentence, c.prompt])).toEqual([
      [
        "unavailable",
        "This file has no readable text, so it could not be checked.",
        "Fix this, or give a reason to submit anyway. The reviewer will see your reason.",
      ],
    ]);
  });

  it("refuses a run whose file changed after it was checked (A5)", async () => {
    model();
    const { caseId, quoteVersion } = await ready("Northwind quote");
    // The file changes while the check runs, before the command's transaction opens.
    model({ before: () => rebind(caseId, quoteVersion, "Acme quote") });
    const stale = await failure(submit(caseId));
    expect(stale.message).toBe(STALE);
    expect(stale.details.checks).toBeUndefined();

    model();
    const other = await ready("Northwind quote");
    const { checks } = await heldBy(submit(other.caseId));
    await rebind(other.caseId, other.quoteVersion, "Northwind quote, signed");
    const named = { check_overrides: [reason(checks[0]?.check_run_id, "fix_later")] };
    expect((await failure(submit(other.caseId, named))).message).toBe(STALE);
  });

  it("never blocks an advise submit on an outage, and takes a reason past a require one (A15)", async () => {
    model();
    const { caseId } = await ready("Northwind quote");
    const later = await ready("Northwind quote");
    const silent: ModelPort = { describe: model().describe, answer: () => new Promise(() => {}) };
    h.useModel(silent);
    h.deps.defaults.checks_timeout_ms = 150;
    try {
      // Before submit every check is asked, and none answers.
      await h.run("run-checks", "requester", {
        project_id: projectId,
        case_id: caseId,
        requirement_id: "documents",
      });
      const started = performance.now();
      const { checks } = await heldBy(submit(caseId));
      expect(performance.now() - started).toBeLessThan(3000);
      // The advise check on the quote could not run either, and holds nothing.
      expect(checks.map((c) => [c.check_id, c.result, c.sentence, c.prompt])).toEqual([
        [
          "vendor-on-quote",
          "unavailable",
          "A check could not run. Give a reason to submit without it.",
          null,
        ],
      ]);
      await submit(caseId, { check_overrides: [reason(checks[0]?.check_run_id, "fix_later")] });
      const runs = (await runsOf(caseId)).items.filter((r) => r.result === "unavailable");
      expect(new Set(runs.map((r) => r.check_id))).toEqual(
        new Set(["quote-signed", "vendor-on-quote"]),
      );
      const held = runs.find((r) => r.override);
      expect(held?.reviewer_sentences.at(-1)).toBe(
        `${h.people.requester.displayName} submitted without this check. Reason: Fixing it later.`,
      );

      // A reason given past a time-out does not carry past the concern a re-ask then found.
      const { checks: timedOut } = await heldBy(submit(later.caseId));
      model();
      await h.run("run-checks", "requester", {
        project_id: projectId,
        case_id: later.caseId,
        requirement_id: "documents",
      });
      const past = { check_overrides: [reason(timedOut[0]?.check_run_id, "fix_later")] };
      expect((await failure(submit(later.caseId, past))).message).toBe(STALE);
    } finally {
      h.deps.defaults.checks_timeout_ms = 2000;
    }
  });

  it("takes reasons from a person only, and holds anyone else until the inputs are fixed", async () => {
    const m = model();
    const { caseId, quoteVersion } = await ready("Northwind quote");
    const agent = h.caller("requester", { actor: { ...h.people.requester, kind: "agent" } });
    const calls = m.calls.length;
    const audits = (await h.auditDetails("command_refused", caseId)).length;
    const runId = "0190f5a4-7c1e-7d3a-9b2f-1a2b3c4d5e6f";
    const past = submit(caseId, { check_overrides: [reason(runId, "check_wrong")] }, agent);
    const denied = await failure(past);
    expect([denied.code, denied.message]).toEqual([
      "not_permitted",
      "Only a person can submit past a check.",
    ]);
    expect(m.calls).toHaveLength(calls);
    expect(await h.auditDetails("command_refused", caseId)).toHaveLength(audits);
    expect((await failure(submit(caseId, {}, agent))).message).toBe(HELD_ONE);
    await rebind(caseId, quoteVersion, "Acme quote");
    await submit(caseId, {}, agent);
  });

  it("names each reason in a dry run's confirmation, asking and storing nothing", async () => {
    const m = model();
    const { caseId } = await ready("Northwind quote");
    const { checks } = await heldBy(submit(caseId));
    const calls = m.calls.length;
    const runs = await count("check_runs");
    const preview = (extra: Record<string, unknown> = {}) =>
      h.run<{ confirmation: string }>("decide", "requester", submitInput(caseId, extra), {
        dryRun: true,
      });
    const plain = (await preview()).confirmation;
    expect(plain).toMatch(/^Submit satisfies Quote and justification /);
    const named = await preview({
      check_overrides: [reason(checks[0]?.check_run_id, "check_wrong")],
    });
    expect(named.confirmation).toBe(
      `${plain} This submits past the check Vendor on quote. Reason: The check is wrong.`,
    );
    expect([m.calls.length, await count("check_runs")]).toEqual([calls, runs]);
  });

  it("answers a replay as first answered, and a new key once the inputs are fixed", async () => {
    const m = model();
    const { caseId, quoteVersion } = await ready("Northwind quote");
    const keyed = (idempotencyKey: string) =>
      h.runFull("decide", "requester", submitInput(caseId), { idempotencyKey });
    const first = await failure(keyed("held-once"));
    const calls = m.calls.length;
    const audits = (await h.auditDetails("command_refused", caseId)).length;
    const replay = await failure(keyed("held-once"));
    expect(replay.replayed).toBe(true);
    expect(m.calls).toHaveLength(calls);
    expect(await h.auditDetails("command_refused", caseId)).toHaveLength(audits);
    expect(replay.details.checks).toEqual(first.details.checks);
    await rebind(caseId, quoteVersion, "Acme quote");
    expect((await failure(keyed("held-once"))).message).toBe(HELD_ONE);
    expect((await keyed("held-twice")).status).toBe(200);
  });

  it("holds nothing but a require concern or outage, under the ceiling in force", async () => {
    // Not sure does not hold, and the reviewer sees it.
    model({ confidence: 0.5 });
    const unsure = await ready("Northwind quote");
    await submit(unsure.caseId);
    const sure = (await runsOf(unsure.caseId)).items.find((r) => r.check_id === "vendor-on-quote");
    expect(sure?.result).toBe("unsure");

    // A ceiling of advise puts a require check in force as advise, which never holds.
    model();
    await h.run("update-organization-settings", "admin", { checks_ceiling: "advise" });
    try {
      const capped = await ready("Northwind quote");
      await h.run("run-checks", "requester", {
        project_id: projectId,
        case_id: capped.caseId,
        requirement_id: "documents",
      });
      await submit(capped.caseId);
      const run = (await runsOf(capped.caseId)).items.find((r) => r.check_id === "vendor-on-quote");
      expect(run).toMatchObject({ result: "concern", setting_in_force: "advise" });
      // The entry names the runs it rested on, though none held it.
      expect((await history(capped.caseId)).at(-1)?.check_run_ids).toContain(run?.id);
    } finally {
      await h.run("update-organization-settings", "admin", { checks_ceiling: null });
    }

    // With no adapter, or the ceiling off, nothing runs, nothing holds, and reasons are dropped.
    h.useModel({});
    const away = await ready("Northwind quote");
    await submit(away.caseId);
    expect((await runsOf(away.caseId)).items).toEqual([]);
    model();
    await h.run("update-organization-settings", "admin", { checks_ceiling: "off" });
    try {
      const off = await ready("Northwind quote");
      await submit(off.caseId, { check_overrides: [reason(off.caseId, "check_wrong")] });
      expect((await history(off.caseId)).at(-1)).toMatchObject({
        check_run_ids: [],
        check_overrides: [],
      });
      expect((await runsOf(off.caseId)).items).toEqual([]);
    } finally {
      await h.run("update-organization-settings", "admin", { checks_ceiling: null });
    }

    // An advise concern holds nothing, and a reason on a check that does not hold is dropped.
    const fixed = await ready("Acme quote");
    const asked = await h.run<{ items: CheckRunView[] }>("run-checks", "requester", {
      project_id: projectId,
      case_id: fixed.caseId,
      requirement_id: "documents",
    });
    expect(asked.items.find((r) => r.check_id === "quote-signed")).toMatchObject({
      result: "concern",
      setting_in_force: "advise",
    });
    const clearRun = asked.items.find((r) => r.check_id === "vendor-on-quote");
    const given = { check_overrides: [reason(clearRun?.id, "check_wrong")] };
    await submit(fixed.caseId, given);
    const rested = (await history(fixed.caseId)).at(-1);
    expect([...(rested?.check_run_ids ?? [])].sort()).toEqual(asked.items.map((r) => r.id).sort());
    expect(rested?.check_overrides).toEqual([]);

    // A Return and a Reject are never held, and drop the reasons they carry.
    await h.decide("reviewer", fixed.caseId, "budget", "Return", {
      rationale: "Old quote.",
      ...given,
    });
    expect((await history(fixed.caseId)).at(-1)).toMatchObject({
      command: "decide",
      check_overrides: [],
    });
    await submit(fixed.caseId);
    await h.decide("reviewer", fixed.caseId, "budget", "Approve");
    await h.decide("approver", fixed.caseId, "approval", "Reject", { rationale: "No.", ...given });
    expect((await history(fixed.caseId)).at(-1)).toMatchObject({
      check_run_ids: [],
      check_overrides: [],
    });
  });

  it("refuses a reason that names a run this submit does not rest on", async () => {
    model();
    const { caseId } = await ready("Northwind quote");
    const intake = (await runsOf(caseId)).items.find((r) => r.check_id === "vendor-named");
    const outside = await failure(
      submit(caseId, { check_overrides: [reason(intake?.id, "check_wrong")] }),
    );
    expect(isServiceError(outside, "invalid")).toBe(true);
    expect(outside.details.issues).toEqual([
      {
        path: ["check_overrides", 0, "check_run_id"],
        message: "That check run is not one this submit rests on.",
      },
    ]);
    const { checks } = await heldBy(submit(caseId));
    const twice = [
      reason(checks[0]?.check_run_id, "check_wrong"),
      reason(checks[0]?.check_run_id, "fix_later"),
    ];
    expect((await failure(submit(caseId, { check_overrides: twice }))).details.issues).toEqual([
      { path: ["check_overrides"], message: "Each check takes one reason." },
    ]);
  });
});
