import { uuidv7 } from "@ofrecord/db/ids";
import {
  factSourceSentence,
  offerSentence,
  takenSentence,
  typeSourceSentence,
  withChecksLine,
} from "@ofrecord/engine";
import type { AnswerInput } from "@ofrecord/ports";
import { scriptedModel } from "@ofrecord/ports/testing";
import type { CheckRunView, HeldCheck } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isServiceError } from "../errors.ts";
import { one, rows } from "../session/index.ts";
import { purchaseWithChecks, yesNoCheck } from "../testing/checks.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  type Person,
  refusedWith,
  type StartedCase,
} from "../testing/harness.ts";

/**
 * A new case's files and its submit in one command (wave 7; docs/api-surface.md, start-case): each
 * file uploads and is read when it lands (`read-upload`); `start-case` with `files` and `submit`
 * starts the case, binds the files, and submits what the starter is asked in one transaction, or
 * makes nothing; a retry with the same key answers the same case.
 */
describe.skipIf(!hasDatabase())("starting a case with its files and submitting it", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  beforeAll(async () => {
    h = await createHarness();
    const installed = await purchaseWithChecks(h, {
      documents: [
        yesNoCheck("vendor-on-quote", [{ document: "quote" }, { field: "vendor" }], {
          name: "Vendor on quote",
          setting: "require",
        }),
      ],
      quote: [
        {
          id: "quote-amount",
          name: "Quoted amount",
          question: "What total does the quote ask for?",
          answer: { type: "value", of: "amount", compare: { op: "=", with: { field: "amount" } } },
          reads: [{ document: "quote" }],
          setting: "advise",
        },
      ],
    });
    projectId = installed.projectId;
    processId = installed.processId;
    // A quote is from the vendor when it names them; its total is the first amount it holds; and
    // a file is a quote when it says so, a justification when it says that.
    h.useModel(
      scriptedModel({
        answers: {
          "vendor-on-quote": (_, input: AnswerInput) => {
            const vendor = input.state.find((s) => s.source === "form_field")?.text ?? "";
            const quote = input.state.find((s) => s.source === "document_text")?.text ?? "";
            const yes = vendor && quote.toLowerCase().includes(vendor.toLowerCase()) ? 0.95 : 0.05;
            return { type: "yes_no", yes, confidence: 0.95 };
          },
          "quote-amount": (_, input: AnswerInput) => ({
            type: "value",
            found: /\d[\d,]*\.\d\d/.exec(input.state[0]?.text ?? "")?.[0] ?? null,
            confidence: 0.95,
          }),
          "document-type": (_, input: AnswerInput) => {
            const quote = /quote/i.test(input.state[0]?.text ?? "");
            return {
              type: "choice",
              choices: [
                { id: "quote", probability: quote ? 0.95 : 0.05 },
                { id: "justification", probability: quote ? 0.05 : 0.95 },
              ],
              confidence: 0.95,
            };
          },
        },
      }),
    );
  });
  afterAll(async () => {
    await h.close();
  });

  /** Reserves an intake upload as `name` and puts `text` where its signed link would. */
  const upload = async (text: string, name = "file.txt", person: Person = "requester") => {
    const bytes = new TextEncoder().encode(text);
    const reserved = await h.run<{ file_id: string }>("create-upload", person, {
      project_id: projectId,
      content_type: "text/plain",
      size_bytes: bytes.byteLength,
      purpose: "intake",
      original_name: name,
    });
    await h.ports.storage.put(
      `${h.organization.organizationId}/${reserved.file_id}`,
      bytes,
      "text/plain",
    );
    return reserved.file_id;
  };
  const read = (fileId: string) =>
    h.run<{ has_text: boolean }>("read-upload", "requester", {
      project_id: projectId,
      file_id: fileId,
    });
  const values = (vendor = "Acme", amount = "1050.00") => ({
    item: `Desks from ${vendor}`,
    amount: { amount, currency: "USD" },
    vendor,
    reason: "The team has none.",
  });
  const quoteFile = (fileId: string, extra: Record<string, unknown> = {}) => ({
    file_id: fileId,
    original_name: "Acme quote.txt",
    document_type_slug: "quote",
    type_source: "only_type",
    ...extra,
  });
  const start = (body: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    h.runFull<StartedCase & { sent?: string | null }>(
      "start-case",
      "requester",
      { project_id: projectId, process_id: processId, intake_values: values(), ...body },
      extra,
    );
  const count = (table: "cases" | "evidence") =>
    h.sql(
      "admin",
      async (tx) =>
        (await one<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM ${sql.raw(table)}`))?.n,
    );
  const uploadRow = (fileId: string) =>
    h.sql("requester", (tx) =>
      one<{ confirmed_at: Date | null; read_at: Date | null; expires_at: Date }>(
        tx,
        sql`SELECT confirmed_at, read_at, expires_at FROM pending_uploads WHERE id = ${fileId}`,
      ),
    );

  it("reads an upload once when its bytes arrive, and answers that read again", async () => {
    const fileId = await upload("Acme quote. Total 1,050.00 USD");
    const reading = vi.spyOn(h.ports.storage, "read");
    expect(await read(fileId)).toMatchObject({ has_text: true });
    expect(reading).toHaveBeenCalledTimes(1);
    expect(await read(fileId)).toMatchObject({ has_text: true });
    expect(reading).toHaveBeenCalledTimes(1);
    reading.mockRestore();
    // An intake upload is kept a day, not an hour after its link.
    const row = await uploadRow(fileId);
    expect((row?.expires_at.getTime() ?? 0) - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000);
    await expect(read(uuidv7())).rejects.toSatisfy(refusedWith("upload-missing"));
  });

  it("starts, binds the file, and submits in one command, with nothing read inside it", async () => {
    const fileId = await upload("Acme quote. Total 1,050.00 USD");
    await read(fileId);
    const reading = vi.spyOn(h.ports.storage, "read");
    const { status, body } = await start({ files: [quoteFile(fileId)], submit: true });
    expect(reading).not.toHaveBeenCalled();
    reading.mockRestore();
    expect(status).toBe(201);
    const documents = body.evaluation.requirements.find((r) => r.id === "documents");
    expect(documents?.status).toBe("satisfied");
    expect(body.sent).toMatch(/^Sent to .+ for Budget review\.$/);
    const history = await h.sql("admin", (tx) =>
      rows<{ command: string }>(
        tx,
        sql`SELECT command FROM case_history WHERE case_id = ${body.case.id} ORDER BY sequence`,
      ),
    );
    expect(history.map((e) => e.command)).toEqual(["start_case", "add_evidence", "decide"]);
    const bound = body.evidence.find((e) => e.kind === "document");
    expect(bound).toMatchObject({ original_name: "Acme quote.txt", type_source: "only_type" });
    // A rule set the type, and the row says so.
    expect(bound?.type_sentence).toBe(typeSourceSentence("only_type", "Riley Requester"));
    expect((await uploadRow(fileId))?.confirmed_at).not.toBeNull();
    // Bound, the upload is the case's: it is not read again.
    await expect(read(fileId)).rejects.toSatisfy(refusedWith("upload-confirmed"));
  });

  it("previews a start with its files and submit: whom it goes to, with nothing made", async () => {
    const fileId = await upload("Acme quote. Total 1,050.00 USD");
    await read(fileId);
    const before = await count("cases");
    const { status, body } = await start(
      { files: [quoteFile(fileId)], submit: true },
      { dryRun: true },
    );
    expect(status).toBe(200);
    expect((body as unknown as { confirmation: string }).confirmation).toMatch(
      /Waiting on .+ for Budget review\./,
    );
    expect(await count("cases")).toBe(before);
    expect((await uploadRow(fileId))?.confirmed_at).toBeNull();
  });

  it("refuses files past 256 MB in all, at the files, reading none", async () => {
    const big = async () =>
      (
        await h.run<{ file_id: string }>("create-upload", "requester", {
          project_id: projectId,
          content_type: "application/pdf",
          size_bytes: 60 * 1024 * 1024,
          purpose: "intake",
          original_name: "scan.pdf",
        })
      ).file_id;
    const ids = [await big(), await big(), await big(), await big(), await big()];
    const error = await failure(
      start({ files: ids.map((id) => quoteFile(id, { original_name: "scan.pdf" })) }),
    );
    expect(isServiceError(error, "invalid")).toBe(true);
  });

  it("makes nothing when any part is refused, and leaves each upload to send again", async () => {
    const fileId = await upload("Acme quote. Total 1,050.00 USD");
    const before = { cases: await count("cases"), evidence: await count("evidence") };
    // A type the case does not take.
    expect(
      await failure(start({ files: [quoteFile(fileId, { document_type_slug: "budget" })] })),
    ).toSatisfy(refusedWith("type-not-needed"));
    // An upload that is not the caller's or is gone.
    const gone = await failure(
      start({ files: [quoteFile("01890000-0000-7000-8000-000000000000")], submit: true }),
    );
    expect(gone).toSatisfy(refusedWith("upload-missing"));
    // A submit with no quote, and one file named twice, which the first binding confirms.
    expect(await failure(start({ submit: true }))).toSatisfy(refusedWith("evidence-missing"));
    expect(await failure(start({ files: [quoteFile(fileId), quoteFile(fileId)] }))).toSatisfy(
      refusedWith("upload-confirmed"),
    );
    // A Check that holds the submit, with no reason given: the vendor is not on the quote.
    const held = await failure(
      start({ intake_values: values("Northwind"), files: [quoteFile(fileId)], submit: true }),
    );
    expect(held).toSatisfy(refusedWith("check-held"));
    const checks = held.details.checks as HeldCheck[];
    expect(checks.map((c) => c.check_id)).toEqual(["vendor-on-quote"]);
    expect({ cases: await count("cases"), evidence: await count("evidence") }).toEqual(before);
    expect((await uploadRow(fileId))?.confirmed_at).toBeNull();
    // The same body with a reason for the Check that held it submits, the reason on the record.
    const { body } = await start({
      intake_values: values("Northwind"),
      files: [quoteFile(fileId)],
      submit: true,
      check_overrides: [
        {
          check_run_id: checks[0]?.check_run_id,
          reason_kind: "other",
          reason: "Acme trades as it.",
        },
      ],
    });
    expect(body.evaluation.requirements.find((r) => r.id === "documents")?.status).toBe(
      "satisfied",
    );
  });

  it("answers a retry with the same key with the same case, binding nothing twice", async () => {
    const fileId = await upload("Acme quote. Total 1,050.00 USD");
    const key = { idempotencyKey: `start-${fileId}` };
    const body = { files: [quoteFile(fileId)], submit: true };
    const first = await start(body, key);
    const again = await start(body, key);
    expect(again.body.case.id).toBe(first.body.case.id);
    expect(again.replayed).toBe(true);
    const bound = await h.sql("admin", (tx) =>
      rows(
        tx,
        sql`SELECT id FROM evidence WHERE case_id = ${first.body.case.id} AND kind = 'document'`,
      ),
    );
    expect(bound).toHaveLength(1);
  });

  it("refuses files when the starter is asked to submit nothing, and starts without them as it is", async () => {
    const fileId = await upload("Acme quote", "file.txt", "admin");
    const error = await failure(
      h.run("start-case", "admin", {
        project_id: projectId,
        process_id: processId,
        intake_values: values(),
        files: [quoteFile(fileId)],
        submit: true,
      }),
    );
    expect(error).toSatisfy(refusedWith("submit-not-asked"));
    // With no files, the case starts as it is, submitting nothing.
    const started = await h.runFull<StartedCase & { sent?: string | null }>("start-case", "admin", {
      project_id: projectId,
      process_id: processId,
      intake_values: values(),
      submit: true,
    });
    expect(started.status).toBe(201);
    expect(started.body.sent).toBeNull();
  });

  it("classifies a file the rule cannot type, offers the amount it reads, and never fills it", async () => {
    const quote = await upload("Acme quote. Total 1,050.00 USD", "scan-1.txt");
    const memo = await upload("Why we need desks: the justification.", "scan-2.txt");
    await read(quote);
    await read(memo);
    const asked = await h.run<{
      items: CheckRunView[];
      files: {
        file_id: string;
        type: { slug: string; source: string; check_run_id: string | null } | null;
      }[];
      offers: { field: string; value: unknown; sentence: string; check_run_id: string }[];
    }>("run-checks", "requester", {
      project_id: projectId,
      process_id: processId,
      form: "purchase-request",
      values: { ...values(), amount: undefined },
      files: [
        { file_id: quote, original_name: "scan-1.txt" },
        { file_id: memo, original_name: "scan-2.txt" },
      ],
    });
    expect(asked.files.map((f) => f.type)).toEqual([
      { slug: "quote", source: "check", check_run_id: expect.any(String) },
      { slug: "justification", source: "check", check_run_id: expect.any(String) },
    ]);
    // The classifier's runs are not the form's checks.
    expect(asked.items.some((r) => r.check_id === "document-type")).toBe(false);
    // Once typed, the quote's total is read and offered under the empty Amount.
    const typed = await h.run<typeof asked>("run-checks", "requester", {
      project_id: projectId,
      process_id: processId,
      form: "purchase-request",
      values: { ...values(), amount: undefined },
      files: [{ file_id: quote, original_name: "scan-1.txt", document_type_slug: "quote" }],
    });
    expect(typed.offers).toEqual([
      expect.objectContaining({
        field: "amount",
        value: { amount: "1050.00", currency: "USD" },
        sentence: offerSentence("Quote", "1,050.00 USD"),
      }),
    ]);
    // Accepted, the value's source is kept, and the Check over that same file says so.
    const offer = typed.offers[0] as (typeof typed.offers)[number];
    const { body } = await start({
      files: [
        quoteFile(quote, {
          type_source: "check",
          check_run_id: asked.files[0]?.type?.check_run_id,
        }),
      ],
      submit: true,
      intake_sources: { amount: { check_run_id: offer.check_run_id } },
    });
    const sources = await h.sql("admin", (tx) =>
      one<{ value_sources: unknown }>(
        tx,
        sql`SELECT fr.value_sources FROM form_responses fr JOIN cases c ON c.intake_form_response_id = fr.id WHERE c.id = ${body.case.id}`,
      ),
    );
    expect(sources?.value_sources).toEqual({
      amount: {
        check_run_id: offer.check_run_id,
        check_id: "quote-amount",
        sha256: expect.any(String),
        document: "Quote",
      },
    });
    const bound = body.evidence.find((e) => e.kind === "document");
    expect(bound?.type_sentence).toBe(typeSourceSentence("check", "Riley Requester"));
    // The approver reads where the amount came from beside the fact; the vendor, typed, says nothing.
    const facts = body.facts as { slug: string; source?: string | null }[];
    expect(facts.find((f) => f.slug === "amount")?.source).toBe(
      factSourceSentence("Quote", "Riley Requester"),
    );
    expect(facts.find((f) => f.slug === "vendor")?.source).toBeUndefined();
    // The quote's own Check over the amount taken from it says so, asking no model.
    await h.drain();
    const runs = await h.run<{ items: CheckRunView[] }>("list-check-runs", "requester", {
      project_id: projectId,
      case_id: body.case.id,
      check_id: "quote-amount",
    });
    const taken = takenSentence("Amount", "Quote");
    expect(runs.items[0]?.reviewer_sentences).toEqual([taken]);
    expect(runs.items[0]?.model_name).toBeNull();
    // The reviewer reads the Checks run at the submit beside the quote, and the checklist says the
    // amount was taken, never "no concern" (review B2).
    type Read = {
      evidence: { kind: string; checks: { check_id: string; taken: string | null }[] }[];
      evaluation: { requirements: { checklist: { kind: string; sentence: string }[] }[] };
    };
    const reviewed = await h.run<Read>("get-case", "reviewer", {
      project_id: projectId,
      case_id: body.case.id,
    });
    const quoteChecks = reviewed.evidence.find((e) => e.kind === "document")?.checks ?? [];
    expect(quoteChecks.map((c) => c.check_id).sort()).toEqual(["quote-amount", "vendor-on-quote"]);
    expect(quoteChecks.find((c) => c.check_id === "quote-amount")?.taken).toBe(taken);
    const lines = reviewed.evaluation.requirements.flatMap((r) =>
      r.checklist.filter((l) => l.kind === "checks").map((l) => l.sentence),
    );
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).not.toBe(withChecksLine([], [{ name: "Any", result: "clear" }])[0]?.sentence);
      expect(line).toContain(taken);
    }
  });

  it("keeps an intake source only when its run found that very value", async () => {
    const quote = await upload("Acme quote. Total 1,050.00 USD");
    await read(quote);
    const typed = await h.run<{ offers: { check_run_id: string }[] }>("run-checks", "requester", {
      project_id: projectId,
      process_id: processId,
      form: "purchase-request",
      values: { ...values(), amount: undefined },
      files: [{ file_id: quote, original_name: "q.txt", document_type_slug: "quote" }],
    });
    const run = typed.offers[0]?.check_run_id;
    const { body } = await start({
      intake_values: values("Acme", "4200.00"),
      files: [quoteFile(quote)],
      intake_sources: { amount: { check_run_id: run } },
    });
    const kept = await h.sql("admin", (tx) =>
      one<{ value_sources: unknown }>(
        tx,
        sql`SELECT fr.value_sources FROM form_responses fr JOIN cases c ON c.intake_form_response_id = fr.id WHERE c.id = ${body.case.id}`,
      ),
    );
    expect(kept?.value_sources).toBeNull();
  });

  it("keeps an intake upload a day from each save of the draft that names it", async () => {
    const fileId = await upload("Acme quote");
    // As if reserved a day ago, nearly lapsed.
    await h.sql("requester", (tx) =>
      tx.execute(
        sql`UPDATE pending_uploads SET expires_at = now() + interval '1 minute' WHERE id = ${fileId}`,
      ),
    );
    await h.run("save-unsent-text", "requester", {
      process_id: processId,
      place: "intake",
      body: JSON.stringify({ tab: "t", values: {}, files: [{ file_id: fileId }] }),
    });
    const row = await uploadRow(fileId);
    expect((row?.expires_at.getTime() ?? 0) - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000);
  });
});
