import { setTimeout as sleep } from "node:timers/promises";
import {
  heldPrompt,
  heldSentence,
  refusals,
  replacesSentence,
  requesterSummary,
  type StoredRun,
  stillNeeded,
} from "@ofrecord/engine";
import { scriptedModel } from "@ofrecord/ports/testing";
import { EMAIL_UPLOAD_MAX_BYTES } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { issueMagicLink, type ResolvedLink } from "../auth/magic-links.ts";
import { isServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import { purchaseWithChecks, yesNoCheck } from "../testing/checks.ts";
import {
  createHarness,
  decideByLink,
  type Harness,
  hasDatabase,
  type Person,
  refusedWith,
} from "../testing/harness.ts";
import {
  addByEmail,
  emailFile,
  type PartyFixture,
  partyFixture,
  REPORTS,
  stageByEmail,
} from "../testing/participants.ts";

/**
 * Attaching a file from the emailed page (docs/api-surface.md, Emailed pages): the file becomes a
 * Document whose Version is ready at once and is bound toward the link's Requirement on channel
 * email, and the link stays usable for the decision.
 */
describe.skipIf(!hasDatabase())("adding a file through an emailed link", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h.close();
  });

  /** A link for a person, the requester unless named, toward a Requirement's open Assignment. */
  const linkFor = async (
    caseId: string,
    requirementId = "documents",
    person: Person = "requester",
  ): Promise<{ link: ResolvedLink; secret: string }> => {
    const secret = await h.sql("admin", async (tx) => {
      const [assignment] = await rows<{ id: string; project_id: string }>(
        tx,
        sql`SELECT a.id, a.project_id FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE a.case_id = ${caseId} AND cr.requirement_id = ${requirementId} AND a.status = 'open'
             ORDER BY a.id DESC LIMIT 1`,
      );
      if (!assignment) throw new Error("The Requirement has no open Assignment.");
      const issued = await issueMagicLink(
        tx,
        {
          organizationId: h.organization.organizationId,
          actorId: h.people.admin.id,
          now: h.clock.now(),
        },
        {
          actorId: h.people[person].id,
          assignmentId: assignment.id,
          projectId: assignment.project_id,
          publicUrl: h.publicUrl,
        },
      );
      return issued.secret;
    });
    const resolved = await h.service.resolveMagicLink(secret);
    if (!resolved.ok) throw new Error(`The link did not open: ${resolved.reason}`);
    return { link: resolved.link, secret };
  };

  /** A new Case with a link for the requester toward its document submission. */
  const submissionLink = async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Upload vendor" });
    return linkFor(started.case.id);
  };

  /** The evaluation of one Requirement of a Case, as the reviewer reads it. */
  const requirementOf = async (caseId: string, id: string) => {
    const read = await h.run<{
      evaluation: {
        requirements: {
          id: string;
          status: string;
          needsReconfirmation: { trigger: string }[];
          evidence: { missing: string[]; superseded: string[] };
        }[];
      };
    }>("get-case", "reviewer", { project_id: h.organization.projectId, case_id: caseId });
    const found = read.evaluation.requirements.find((r) => r.id === id);
    if (!found) throw new Error(`The case has no ${id}.`);
    return found;
  };

  /** A Document's name as stored. */
  const documentName = (id: string) =>
    h.sql(
      "admin",
      async (tx) =>
        (await rows<{ name: string }>(tx, sql`SELECT name FROM documents WHERE id = ${id}`))[0]
          ?.name,
    );

  /** The Document Evidence toward a Requirement, oldest first, with what superseded each. */
  const boundToward = (caseId: string, requirementId: string) =>
    h.sql("admin", (tx) =>
      rows<{
        id: string;
        role: string | null;
        document_id: string;
        version_number: number;
        superseded_by: string | null;
      }>(
        tx,
        sql`SELECT e.id, e.role, v.document_id, v.version_number,
                   (SELECT n.id FROM evidence n WHERE n.supersedes_evidence_id = e.id) AS superseded_by
              FROM evidence e
              JOIN case_requirements cr ON cr.id = e.case_requirement_id
              JOIN document_versions v ON v.id = e.document_version_id
             WHERE e.case_id = ${caseId} AND cr.requirement_id = ${requirementId}
             ORDER BY e.id`,
      ),
    );

  const linkUsed = async (id: string) =>
    (
      await h.sql("admin", (tx) =>
        rows<{ used_at: Date | null }>(tx, sql`SELECT used_at FROM magic_links WHERE id = ${id}`),
      )
    )[0]?.used_at;

  const pendingOf = () =>
    h.sql("requester", (tx) =>
      rows<{ id: string; document_id: string | null; confirmed_at: Date | null }>(
        tx,
        sql`SELECT id, document_id, confirmed_at FROM pending_uploads ORDER BY id`,
      ),
    );

  it("offers the upload on the page, adds a quote toward the submission on channel email, and leaves the link unused", async () => {
    const { link, secret } = await submissionLink();
    const before = await h.service.emailLanding(link, secret);
    expect(before.upload).toEqual({
      allowed: true,
      accepts: [
        { slug: "quote", name: "Quote", missing: true, returned: false, replaces: null },
        {
          slug: "justification",
          name: "Justification",
          missing: false,
          returned: false,
          replaces: null,
        },
      ],
      maxBytes: EMAIL_UPLOAD_MAX_BYTES,
      stillNeeded: stillNeeded(["Quote"]),
    });
    // One sentence of what is missing, the engine's; `accepts` says which type.
    expect(before.requirement.missing).toHaveLength(1);

    const added = await addByEmail(h, link, {
      file: emailFile("Quote: six laptops, 700."),
      documentTypeSlug: "quote",
      name: "Laptop quote",
    });
    expect(await documentName(added.documentId)).toBe("Laptop quote");

    const version = await h.sql(
      "admin",
      async (tx) =>
        (
          await rows<{
            status: string;
            channel: string;
            created_by_actor_id: string;
            name: string;
          }>(
            tx,
            sql`SELECT v.status, v.channel, v.created_by_actor_id, d.name FROM document_versions v JOIN documents d ON d.id = v.document_id
               WHERE v.id = ${added.documentVersionId}`,
          )
        )[0],
    );
    expect(version).toEqual({
      status: "ready",
      channel: "email",
      created_by_actor_id: h.people.requester.id,
      name: "Laptop quote",
    });
    const text = await h.run<{ content: string }>("get-rendition", "reviewer", {
      document_version_id: added.documentVersionId,
      kind: "text",
    });
    expect(text.content).toBe("Quote: six laptops, 700.");
    const history = await h.sql("admin", (tx) =>
      rows<{ command: string; channel: string; actor_id: string }>(
        tx,
        sql`SELECT h.command, h.channel, h.actor_id FROM case_history h JOIN evidence e ON e.history_id = h.id
             WHERE e.id = ${added.evidenceId}`,
      ),
    );
    expect(history).toEqual([
      { command: "add_evidence", channel: "email", actor_id: h.people.requester.id },
    ]);
    expect(await linkUsed(link.id)).toBeNull();
    const pending = (await pendingOf()).at(-1);
    expect(pending).toMatchObject({ document_id: null });
    expect(pending?.confirmed_at).toEqual(h.clock.now());

    const after = await h.service.emailLanding(link, secret);
    expect(after.upload.accepts).toEqual([
      {
        slug: "quote",
        name: "Quote",
        missing: false,
        returned: false,
        replaces: {
          id: added.documentId,
          name: "Laptop quote",
          sentence: replacesSentence("quote", "Laptop quote"),
        },
      },
      {
        slug: "justification",
        name: "Justification",
        missing: false,
        returned: false,
        replaces: null,
      },
    ]);
    expect(after.requirement.missing).toEqual([]);
    // The page lists the intake answers as the facts, then the quote with its kind and size and no
    // version, since its Document has one.
    expect(after.evidence.map((e) => [e.label, e.inFacts])).toEqual([
      ["Purchase request", true],
      ["Laptop quote", false],
    ]);
    expect(after.evidence[1]).toMatchObject({ file: "Text, 24 bytes", downloadable: true });
    expect(after.evidence[1]?.version).toBeUndefined();
    expect(after.case).toMatchObject({
      processName: "Purchase request",
      started: expect.stringMatching(/^Started by Riley Requester on /),
    });
    // What is still missing is listed on its own; the explanation says no more about documents.
    expect(after.requirement.explanation).toBe("Waiting on you.");

    // The link still records the decision.
    await addByEmail(h, link, {
      file: emailFile("Why we need them.", "text/plain", "why.txt"),
      documentTypeSlug: "justification",
    });
    const decided = await decideByLink(h, link, "Submit");
    expect(decided.status).toBe(200);
    expect(await linkUsed(link.id)).toBeTruthy();
  });

  it("offers no upload to a person the requirement does not ask, though it asks for documents", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Not asked vendor" });
    const { link, secret } = await linkFor(started.case.id, "documents", "reviewer");
    const { upload } = await h.service.emailLanding(link, secret);
    expect(upload.accepts.map((t) => t.slug)).toEqual(["quote", "justification"]);
    expect(upload.allowed).toBe(false);
  });

  it("refuses a person not asked and without route, in the engine's words, and keeps nothing", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Not asked vendor" });
    const { link } = await linkFor(started.case.id, "documents", "reviewer");
    const objects = h.ports.storage.objects.size;
    await expect(
      addByEmail(h, link, { file: emailFile("A quote."), documentTypeSlug: "quote" }),
    ).rejects.toSatisfy(
      (e) =>
        refusedWith("not-eligible")(e) &&
        e.message === refusals.notEligible("Rowan Reviewer", "add evidence toward Quote").message,
    );
    expect(h.ports.storage.objects.size).toBe(objects);
    expect(await boundToward(started.case.id, "documents")).toEqual([]);
  });

  it("refuses a type the Requirement does not need and keeps nothing of the file", async () => {
    const { link } = await submissionLink();
    const objects = h.ports.storage.objects.size;
    const pending = (await pendingOf()).length;
    await expect(
      addByEmail(h, link, {
        file: emailFile("A budget."),
        documentTypeSlug: "budget",
      }),
    ).rejects.toSatisfy(
      (e) =>
        refusedWith("type-not-needed")(e) &&
        e.message === refusals.typeNotNeeded("Quote", "Budget").message,
    );
    expect(h.ports.storage.objects.size).toBe(objects);
    // Its row was reserved as its bytes arrived; the app may not delete it, so the sweep does.
    expect(await pendingOf()).toHaveLength(pending + 1);
  });

  it("adds a file named with a tab and 300 characters under its name as the product stores it", async () => {
    const { link } = await submissionLink();
    const added = await addByEmail(h, link, {
      file: emailFile("Quote with a long name.", "text/plain", `quote\t${"q".repeat(300)}.txt`),
      documentTypeSlug: "quote",
    });
    expect(await documentName(added.documentId)).toBe(`quote${"q".repeat(246)}.txt`);
  });

  it("adds a page's file once, however often its post repeats, and in a race of two", async () => {
    const { link } = await submissionLink();
    const uploadKey = "Page-key-0123456789abcdef";
    const post = () =>
      addByEmail(h, link, {
        file: emailFile("The same quote."),
        documentTypeSlug: "quote",
        uploadKey,
      });
    const first = await post();
    expect(first.repeated).toBe(false);
    const objects = h.ports.storage.objects.size;
    const again = await post();
    expect(again).toEqual({ ...first, repeated: true });
    // The repeat's own bytes, staged as they arrived, are not kept.
    expect(h.ports.storage.objects.size).toBe(objects);
    // Two at once, with a new key: one adds, the other answers the same file.
    const raced = await Promise.all([
      addByEmail(h, link, {
        file: emailFile("A raced quote."),
        documentTypeSlug: "quote",
        uploadKey: "Raced-key-0123456789abcdef",
      }),
      addByEmail(h, link, {
        file: emailFile("A raced quote."),
        documentTypeSlug: "quote",
        uploadKey: "Raced-key-0123456789abcdef",
      }),
    ]);
    expect(raced[0].evidenceId).toBe(raced[1].evidenceId);
    expect(raced.map((r) => r.repeated).sort()).toEqual([false, true]);
    // Another page's key adds a new Version.
    const other = await addByEmail(h, link, {
      file: emailFile("A third quote."),
      documentTypeSlug: "quote",
      uploadKey: "Other-key-0123456789abcdef",
    });
    expect(other.evidenceId).not.toBe(raced[0].evidenceId);
  });

  it("reads the file with no lock on the Case, so a decision on the Case waits for nothing", async () => {
    const { link } = await submissionLink();
    const extracting = Promise.withResolvers<void>();
    const latch = Promise.withResolvers<void>();
    h.ports.documentProcessing.hold = async () => {
      extracting.resolve();
      await latch.promise;
    };
    let adding: Promise<unknown> = Promise.resolve();
    let decided: string;
    try {
      adding = addByEmail(h, link, {
        file: emailFile("Quote read slowly."),
        documentTypeSlug: "quote",
      });
      await extracting.promise;
      // The Case lock is free while the file is read: taking it does not wait.
      await h.sql("admin", async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '1s'`);
        await tx.execute(sql`SELECT id FROM cases WHERE id = ${link.caseId} FOR UPDATE`);
      });
      // A decision on the Case finishes first; it is refused here only because the quote is not in yet.
      const decision = h
        .run("decide", "requester", {
          project_id: link.projectId,
          case_id: link.caseId,
          requirement_id: "documents",
          outcome: "Submit",
        })
        .then(
          () => "finished",
          (e: unknown) => (isServiceError(e, "refused") ? "finished" : "failed"),
        );
      decided = await Promise.race([decision, sleep(3000, "waiting")]);
    } finally {
      h.ports.documentProcessing.hold = null;
      latch.resolve();
    }
    await adding;
    expect(decided).toBe("finished");
    const bound = await boundToward(link.caseId, "documents");
    expect(bound.map((b) => b.version_number)).toEqual([1]);
  });

  it("refuses the add when the link is used while the file is read, and keeps nothing", async () => {
    const { link } = await submissionLink();
    await addByEmail(h, link, {
      file: emailFile("Quote."),
      documentTypeSlug: "quote",
    });
    await addByEmail(h, link, {
      file: emailFile("Justification.", "text/plain", "why.txt"),
      documentTypeSlug: "justification",
    });
    const evidence = () =>
      h.sql("admin", (tx) => rows(tx, sql`SELECT id FROM evidence WHERE case_id = ${link.caseId}`));
    const before = (await evidence()).length;
    const objects = h.ports.storage.objects.size;
    const extracting = Promise.withResolvers<void>();
    const latch = Promise.withResolvers<void>();
    h.ports.documentProcessing.hold = async () => {
      extracting.resolve();
      await latch.promise;
    };
    let adding: Promise<unknown> = Promise.resolve();
    try {
      adding = addByEmail(h, link, {
        file: emailFile("Quote, revised."),
        documentTypeSlug: "quote",
      });
      await extracting.promise;
      await decideByLink(h, link, "Submit");
    } finally {
      h.ports.documentProcessing.hold = null;
      latch.resolve();
    }
    await expect(adding).rejects.toSatisfy(
      (e) => isServiceError(e, "conflict") && e.details.link_rejection === "used",
    );
    expect(h.ports.storage.objects.size).toBe(objects);
    expect((await pendingOf()).at(-1)).toMatchObject({ confirmed_at: null });
    expect(await evidence()).toHaveLength(before);
  });

  it("adds a newer quote as a new version of the one added, superseding it, and asks for reconfirmation", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Newer quote vendor" });
    const caseId = started.case.id;
    const first = await linkFor(caseId);
    const quote = await addByEmail(h, first.link, {
      file: emailFile("Quote: 700."),
      documentTypeSlug: "quote",
      name: "Desk quote",
    });
    await addByEmail(h, first.link, {
      file: emailFile("Why we need desks.", "text/plain", "why.txt"),
      documentTypeSlug: "justification",
    });
    await decideByLink(h, first.link, "Submit");
    await h.run("decide", "reviewer", {
      project_id: h.organization.projectId,
      case_id: caseId,
      requirement_id: "budget",
      outcome: "Approve",
    });
    // The approver sends the documents back, so the requester is asked again with a new link.
    await h.run("decide", "approver", {
      project_id: h.organization.projectId,
      case_id: caseId,
      requirement_id: "approval",
      outcome: "Return",
      rationale: "Please attach a newer quote.",
    });
    const changed = (triggers: { trigger: string }[]) =>
      triggers.filter((t) => t.trigger.startsWith("Desk quote changed after"));
    expect(changed((await requirementOf(caseId, "budget")).needsReconfirmation)).toEqual([]);

    const second = await linkFor(caseId);
    const newer = await addByEmail(h, second.link, {
      file: emailFile("Quote: 650 after all."),
      documentTypeSlug: "quote",
      name: "Ignored for a newer version",
    });
    expect(newer.documentId).toBe(quote.documentId);
    expect(await documentName(newer.documentId)).toBe("Desk quote");
    const bound = await boundToward(caseId, "documents");
    const quotes = bound.filter((b) => b.document_id === quote.documentId);
    expect(quotes.map((b) => [b.version_number, b.superseded_by])).toEqual([
      [1, newer.evidenceId],
      [2, null],
    ]);
    const documents = await requirementOf(caseId, "documents");
    expect(documents.evidence.superseded).toEqual(["Desk quote was replaced by a newer version."]);
    const page = await h.service.emailLanding(second.link, second.secret);
    expect(page.evidence.find((e) => e.label === "Desk quote")?.version).toBe(
      "Version 2, replaces version 1",
    );
    // Budget review waits on the documents again, and its Decision is to be reconfirmed for the quote.
    const budget = await requirementOf(caseId, "budget");
    expect(changed(budget.needsReconfirmation)).toHaveLength(1);
  });

  it("puts a file in the entry of its type that is still short, then supersedes once none is", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Two quotes vendor" });
    const caseId = started.case.id;
    await h.run("add-requirement", "admin", {
      project_id: h.organization.projectId,
      case_id: caseId,
      reason: "Two quotes for this vendor",
      requirement: {
        id: "two-quotes",
        name: "Two quotes",
        kind: "submission",
        satisfiedBy: { any: true },
        assignment: { role: "Requester" },
        requires: {
          documents: [
            { type: "quote", role: "first quote" },
            { type: "quote", role: "second quote" },
          ],
        },
      },
    });
    const { link } = await linkFor(caseId, "two-quotes");
    const attach = (text: string) =>
      addByEmail(h, link, { file: emailFile(text), documentTypeSlug: "quote" });
    const one = await attach("First quote.");
    const two = await attach("Second quote.");
    expect(two.documentId).not.toBe(one.documentId);
    expect((await boundToward(caseId, "two-quotes")).map((b) => b.role)).toEqual([
      "first quote",
      "second quote",
    ]);
    expect((await requirementOf(caseId, "two-quotes")).evidence.missing).toEqual([]);
    const three = await attach("First quote, revised.");
    expect(three.documentId).toBe(one.documentId);
    const bound = await boundToward(caseId, "two-quotes");
    expect(bound.map((b) => [b.role, b.version_number, b.superseded_by])).toEqual([
      ["first quote", 1, three.evidenceId],
      ["second quote", 1, null],
      ["first quote", 2, null],
    ]);
  });

  it("refuses an empty file or one over the limit, keeping none of its bytes", async () => {
    const { link } = await submissionLink();
    const objects = h.ports.storage.objects.size;
    await expect(
      addByEmail(h, link, { file: emailFile(""), documentTypeSlug: "quote" }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    const over = new Blob([new Uint8Array(EMAIL_UPLOAD_MAX_BYTES + 1)]);
    await expect(
      addByEmail(h, link, {
        file: { body: over.stream(), contentType: "text/plain", originalName: "big.txt" },
        documentTypeSlug: "quote",
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    expect(h.ports.storage.objects.size).toBe(objects);
  });

  it("refuses a staged file storage holds other bytes of, as a fault, deleting it", async () => {
    const { link } = await submissionLink();
    const staged = await stageByEmail(h, link, emailFile("What was sent."));
    h.ports.storage.objects.set(staged.key, {
      bytes: new TextEncoder().encode("What storage kept."),
      contentType: "text/plain",
    });
    const evidence = () =>
      h.sql("admin", (tx) => rows(tx, sql`SELECT id FROM evidence WHERE case_id = ${link.caseId}`));
    const before = (await evidence()).length;
    await expect(
      h.service.emailAddEvidence(link, { file: staged, documentTypeSlug: "quote" }),
    ).rejects.toThrow(/Storage holds other bytes than were sent/);
    expect(h.ports.storage.objects.has(staged.key)).toBe(false);
    expect(await evidence()).toHaveLength(before);
  });

  it("deletes the stored bytes when adding fails after the upload, and leaves the row for the sweep", async () => {
    const { link } = await submissionLink();
    const objects = h.ports.storage.objects.size;
    h.ports.documentProcessing.failing = true;
    try {
      await expect(
        addByEmail(h, link, {
          file: emailFile("Unreadable quote."),
          documentTypeSlug: "quote",
        }),
      ).rejects.toThrow();
    } finally {
      h.ports.documentProcessing.failing = false;
    }
    expect(h.ports.storage.objects.size).toBe(objects);
    const pending = (await pendingOf()).at(-1);
    expect(pending).toMatchObject({ document_id: null, confirmed_at: null });
    const evidence = await h.sql("admin", (tx) =>
      rows(tx, sql`SELECT id FROM evidence WHERE case_id = ${link.caseId} AND kind = 'document'`),
    );
    expect(evidence).toEqual([]);
    expect(await linkUsed(link.id)).toBeNull();
  });

  it("refuses through a link that was already used, and audits the rejection", async () => {
    const { link } = await submissionLink();
    await addByEmail(h, link, {
      file: emailFile("Quote."),
      documentTypeSlug: "quote",
    });
    await addByEmail(h, link, {
      file: emailFile("Justification.", "text/plain", "why.txt"),
      documentTypeSlug: "justification",
    });
    await decideByLink(h, link, "Submit");
    await expect(
      addByEmail(h, link, { file: emailFile("Late."), documentTypeSlug: "quote" }),
    ).rejects.toSatisfy(
      (e) => isServiceError(e, "conflict") && e.details.link_rejection === "used",
    );
    expect(
      (await h.auditDetails<{ reason: string }>("magic_link.rejected", link.id)).map(
        (d) => d.reason,
      ),
    ).toEqual(["used"]);
  });

  it("runs the checks on the file's type once it is added, lists them on the page, and runs none with checks off", async () => {
    await purchaseWithChecks(h, {
      quote: [
        yesNoCheck("quote-names-vendor", [{ document: "quote" }], {
          name: "Vendor on quote",
          setting: "require",
        }),
      ],
    });
    h.useModel(
      scriptedModel({
        answers: { "quote-names-vendor": { type: "yes_no", yes: 0.1, confidence: 0.9 } },
      }),
    );
    const { link, secret } = await submissionLink();
    const added = await addByEmail(h, link, {
      file: emailFile("Quote from Northwind."),
      documentTypeSlug: "quote",
    });
    const runs = () =>
      h.sql("admin", (tx) =>
        rows<{
          id: string;
          case_id: string;
          moment: string;
          channel: string;
          inputs: { ref: { document_version_ids?: string[] } }[];
        }>(
          tx,
          sql`SELECT id, case_id, moment, channel, inputs FROM check_runs WHERE case_id = ${link.caseId} ORDER BY id`,
        ),
      );
    const [run] = await runs();
    expect(run).toMatchObject({ case_id: link.caseId, moment: "upload", channel: "email" });
    expect(run?.inputs[0]?.ref.document_version_ids).toEqual([added.documentVersionId]);
    const page = await h.service.emailLanding(link, secret);
    // The run as its sentences read it, from literal facts: a concern with no advice.
    const concern: StoredRun = {
      name: "Vendor on quote",
      settingInForce: "require",
      result: "concern",
      unavailableReason: null,
      confidence: null,
      steering: false,
      cut: false,
    };
    expect(page.checks).toMatchObject({
      summary: requesterSummary([concern]),
      items: [
        {
          run: { id: run?.id },
          held: {
            check_run_id: run?.id,
            check_name: "Vendor on quote",
            sentence: heldSentence(concern),
            prompt: heldPrompt(concern),
          },
        },
      ],
    });

    h.useModel(undefined);
    await addByEmail(h, link, {
      file: emailFile("Justification.", "text/plain", "why.txt"),
      documentTypeSlug: "justification",
    });
    await addByEmail(h, link, {
      file: emailFile("Quote from Acme."),
      documentTypeSlug: "quote",
    });
    expect(await runs()).toHaveLength(1);
    expect((await h.service.emailLanding(link, secret)).checks).toBeNull();
    h.useModel(scriptedModel());
  });
});

/**
 * An External Participant's link (2; docs/tenancy-and-authorization.md, Actors): resolved, read, and
 * acted on under the Organization's System session with the participant recorded as actor, under the
 * real policies; adding a file rests on being asked, never on `project.write`.
 */
describe.skipIf(!hasDatabase())(
  "an External Participant adding files and submitting by link",
  () => {
    let h: Harness;
    let f: PartyFixture;
    let dana: { actor_id: string };
    let caseId: string;
    let performance: { documentId: string; evidenceId: string };
    beforeAll(async () => {
      h = await createHarness();
      f = await partyFixture(h);
      dana = await f.invite(f.ferncliff, "dana@ferncliff.example", "Dana Reyes");
      caseId = (await f.start(f.ferncliff)).id;
    });
    afterAll(async () => {
      await h.close();
    });

    const history = () =>
      h.sql("system", (tx) =>
        rows<{
          command: string;
          actor_id: string;
          subject_actor_id: string;
          authority: string;
          channel: string;
        }>(
          tx,
          sql`SELECT command, actor_id, subject_actor_id, authority, channel FROM case_history
             WHERE case_id = ${caseId} AND actor_id = ${dana.actor_id} ORDER BY sequence`,
        ),
      );

    it("adds files by eligibility, recorded as theirs under the System, and submits citing those toward her Requirement", async () => {
      const { link } = await f.linkTo("dana@ferncliff.example");
      expect(link.session).toEqual({
        organizationId: h.organization.organizationId,
        actorId: h.organization.systemActorId,
      });
      expect(link.actor).toEqual({
        id: dana.actor_id,
        kind: "external_participant",
        displayName: "Dana Reyes",
      });
      expect(link.email).toBe("dana@ferncliff.example");
      // A Member's file of the same type toward the same Requirement, bound on another Case too.
      const theirs = await h.seedDocument({
        name: "Agreement",
        typeSlug: "financial-report",
        projectId: f.projectId,
        by: "admin",
      });
      const elsewhere = (await f.start(f.marrow)).id;
      const bind = (case_id: string) =>
        h.run<{ history_id: string; evidence: { id: string; history_id: string }[] }>(
          "add-evidence",
          "admin",
          {
            project_id: f.projectId,
            case_id,
            kind: "document",
            document_version_id: theirs.versionIds[0],
            requirement_id: REPORTS,
          },
        );
      await bind(elsewhere);
      const added = await bind(caseId);
      const member = added.evidence.find((e) => e.history_id === added.history_id)?.id as string;
      const financial = await addByEmail(h, link, {
        file: emailFile("Quarter 2 financial report."),
        documentTypeSlug: "financial-report",
      });
      // Hers starts its own Document: the Member's is never hers to version, nor the other Case's stale.
      expect(financial.documentId).not.toBe(theirs.documentId);
      const stale = await h.sql("system", (tx) =>
        rows(
          tx,
          sql`SELECT 1 FROM events WHERE type = 'document_version.stale' AND case_id = ${elsewhere}`,
        ),
      );
      expect(stale).toEqual([]);
      performance = await addByEmail(h, link, {
        file: emailFile("Quarter 2 performance report."),
        documentTypeSlug: "performance-report",
      });
      expect(await history()).toEqual([
        expect.objectContaining({
          command: "add_evidence",
          subject_actor_id: h.organization.systemActorId,
          authority: "eligibility",
          channel: "email",
        }),
        expect.objectContaining({
          command: "add_evidence",
          subject_actor_id: h.organization.systemActorId,
          authority: "eligibility",
          channel: "email",
        }),
      ]);
      await decideByLink(h, link, "Submit", {
        evidence_ids: [member, financial.evidenceId, performance.evidenceId],
      });
      const decided = await h.sql("system", (tx) =>
        rows<{ evidence_ids: string[]; actor_display_name_snapshot: string; channel: string }>(
          tx,
          sql`SELECT evidence_ids, actor_display_name_snapshot, channel FROM decisions WHERE case_id = ${caseId} AND actor_id = ${dana.actor_id}`,
        ),
      );
      expect(decided).toEqual([
        {
          evidence_ids: [member, financial.evidenceId, performance.evidenceId],
          actor_display_name_snapshot: "Dana Reyes",
          channel: "email",
        },
      ]);
      expect((await history()).at(-1)).toMatchObject({
        command: "decide",
        actor_id: dana.actor_id,
        subject_actor_id: h.organization.systemActorId,
        authority: "eligibility",
        channel: "email",
      });
      // Her own inbox has no row: she has none.
      const inbox = await h.sql("system", (tx) =>
        rows(tx, sql`SELECT 1 FROM inbox_states WHERE actor_id = ${dana.actor_id}`),
      );
      expect(inbox).toEqual([]);
    });

    it("resubmits after a return with asks, under the real policies", async () => {
      await h.decide("reviewer", caseId, "exclusion", "Return", {
        rationale: "The performance report covers July only.",
        asks: [
          {
            about: { other: true },
            origin: "named",
            text: "Send a performance report for the whole quarter",
          },
        ],
      });
      const { link } = await f.linkTo("dana@ferncliff.example");
      const view = await h.service.participantView(link);
      expect(view.returned).toMatchObject({
        by: "Rowan Reviewer",
        reason: "The performance report covers July only.",
        asks: [{ text: "Send a performance report for the whole quarter" }],
      });
      const again = await addByEmail(h, link, {
        file: emailFile("Quarter 2 performance report, July to September."),
        documentTypeSlug: "performance-report",
      });
      // A resubmission versions her own Document, which supersedes her first file.
      expect(again.documentId).toBe(performance.documentId);
      const shown = (await h.service.participantView(link)).evidence.map((e) => e.id);
      expect(shown).toContain(again.evidenceId);
      expect(shown).not.toContain(performance.evidenceId);
      await decideByLink(h, link, "Submit", { evidence_ids: shown });
      const runs = await h.sql("system", (tx) =>
        rows<{ created_by_actor_id: string }>(
          tx,
          sql`SELECT created_by_actor_id FROM check_runs WHERE case_id = ${caseId} AND created_by_actor_id = ${dana.actor_id}`,
        ),
      );
      // The resubmission's run against her ask is hers, written under the System's session.
      expect(runs.length).toBeGreaterThan(0);
    });

    it("refuses a comment, and a download of anything she did not add toward her Requirement", async () => {
      const asked = await f.start(f.ferncliff);
      const { link } = await f.linkTo("dana@ferncliff.example");
      expect(link.caseId).toBe(asked.id);
      await expect(h.service.emailComment(link, { body: "Here you go." })).rejects.toSatisfy((e) =>
        isServiceError(e, "not_permitted"),
      );
      const other = await h.seedDocument({
        name: "Exclusion record",
        typeSlug: "sam-exclusion-record",
        projectId: f.projectId,
        by: "admin",
      });
      const bound = await h.run<{
        history_id: string;
        evidence: { id: string; history_id: string }[];
      }>("add-evidence", "admin", {
        project_id: f.projectId,
        case_id: asked.id,
        kind: "document",
        document_version_id: other.versionIds[0],
        requirement_id: "exclusion",
      });
      const item = bound.evidence.find((e) => e.history_id === bound.history_id);
      expect(await h.service.emailEvidenceUrl(link, item?.id ?? "")).toBeNull();
      const own = await addByEmail(h, link, {
        file: emailFile("Q2 financial report."),
        documentTypeSlug: "financial-report",
      });
      expect(await h.service.emailEvidenceUrl(link, own.evidenceId)).toMatch(
        /^memory:\/\/download\//,
      );
    });

    it("refuses a post once she is disabled: the link no longer works", async () => {
      const asked = await f.start(f.ferncliff);
      const { link } = await f.linkTo("dana@ferncliff.example");
      expect(link.caseId).toBe(asked.id);
      await h.run("disable-external-participant", "admin", { actor_id: dana.actor_id });
      await expect(
        addByEmail(h, link, {
          file: emailFile("Late."),
          documentTypeSlug: "financial-report",
        }),
      ).rejects.toSatisfy(
        (e) => isServiceError(e, "not_permitted") && e.details.link_rejection === "revoked",
      );
      await f.invite(f.ferncliff, "dana@ferncliff.example", "Dana Reyes");
    });
  },
);
