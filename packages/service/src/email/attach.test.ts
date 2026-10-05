import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { issueMagicLink, type ResolvedLink } from "../auth/magic-links.ts";
import { isServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";
import { EMAIL_UPLOAD_MAX_BYTES } from "./attach.ts";

/**
 * Attaching a file from the emailed page (docs/api-surface.md, Emailed pages): the file becomes a
 * Document whose Version is ready at once and is bound toward the link's Requirement on channel
 * email, and the link stays usable for the decision.
 */
describe.skipIf(!hasDatabase())("attaching a file through an emailed link", () => {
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

  const file = (text: string, contentType = "text/plain", originalName = "quote.txt") => {
    const bytes = new TextEncoder().encode(text);
    return {
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
      contentType,
      sizeBytes: bytes.byteLength,
      originalName,
    };
  };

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

  it("offers the upload on the page, attaches a quote toward the submission on channel email, and leaves the link unused", async () => {
    const { link, secret } = await submissionLink();
    const before = await h.service.emailLanding(link, secret);
    expect(before.upload).toEqual({
      allowed: true,
      accepts: [
        { slug: "quote", name: "Quote", missing: true, replaces: null },
        { slug: "justification", name: "Justification", missing: true, replaces: null },
      ],
      maxBytes: EMAIL_UPLOAD_MAX_BYTES,
    });
    expect(before.requirement.missing).toContain("The quote is missing.");

    const attached = await h.service.emailAttachEvidence(link, {
      file: file("Quote: six laptops, 700."),
      documentTypeSlug: "quote",
      name: "Laptop quote",
    });
    expect(attached.name).toBe("Laptop quote");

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
               WHERE v.id = ${attached.documentVersionId}`,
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
      document_version_id: attached.documentVersionId,
      kind: "text",
    });
    expect(text.content).toBe("Quote: six laptops, 700.");
    const history = await h.sql("admin", (tx) =>
      rows<{ command: string; channel: string; actor_id: string }>(
        tx,
        sql`SELECT h.command, h.channel, h.actor_id FROM case_history h JOIN evidence e ON e.history_id = h.id
             WHERE e.id = ${attached.evidenceId}`,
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
      { slug: "justification", name: "Justification", missing: true, replaces: null },
      {
        slug: "quote",
        name: "Quote",
        missing: false,
        replaces: {
          id: attached.documentId,
          name: "Laptop quote",
          sentence: "Any quote added becomes a new version of Laptop quote.",
        },
      },
    ]);
    expect(after.requirement.missing).not.toContain("The quote is missing.");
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
      startedBy: "Riley Requester",
    });
    // What is still missing is listed on its own; the explanation says no more about documents.
    expect(after.requirement.explanation).toBe("Waiting on you.");

    // The link still records the decision.
    await h.service.emailAttachEvidence(link, {
      file: file("Why we need them.", "text/plain", "why.txt"),
      documentTypeSlug: "justification",
    });
    const decided = await h.service.execute(
      "decide",
      {
        session: link.session,
        actor: link.actor,
        channel: "email",
        magicLink: { id: link.id },
      },
      {
        project_id: link.projectId,
        case_id: link.caseId,
        requirement_id: link.requirementId,
        outcome: "Submit",
      },
    );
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
      h.service.emailAttachEvidence(link, { file: file("A quote."), documentTypeSlug: "quote" }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "refused") &&
        e.message ===
          "Rowan Reviewer may not add evidence toward Quote and justification because they are not among the people asked." &&
        (e.details.refusal as { code: string }).code === "not-eligible",
    );
    expect(h.ports.storage.objects.size).toBe(objects);
    expect(await boundToward(started.case.id, "documents")).toEqual([]);
  });

  it("refuses a type the Requirement does not need and stores nothing", async () => {
    const { link } = await submissionLink();
    const objects = h.ports.storage.objects.size;
    const pending = (await pendingOf()).length;
    await expect(
      h.service.emailAttachEvidence(link, {
        file: file("A budget."),
        documentTypeSlug: "budget",
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "refused") &&
        e.message === "Quote and justification asks for no budget." &&
        (e.details.refusal as { code: string }).code === "type-not-needed",
    );
    expect(h.ports.storage.objects.size).toBe(objects);
    expect(await pendingOf()).toHaveLength(pending);
  });

  it("adds a file named with a tab and 300 characters under its name as the product stores it", async () => {
    const { link } = await submissionLink();
    const attached = await h.service.emailAttachEvidence(link, {
      file: file("Quote with a long name.", "text/plain", `quote\t${"q".repeat(300)}.txt`),
      documentTypeSlug: "quote",
    });
    expect(attached.name).toBe(`quote${"q".repeat(246)}.txt`);
  });

  it("reads the file with no lock on the Case, so a decision on the Case waits for nothing", async () => {
    const { link } = await submissionLink();
    let entered!: () => void;
    const extracting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const latch = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.ports.documentProcessing.hold = async () => {
      entered();
      await latch;
    };
    let attaching: Promise<unknown> = Promise.resolve();
    let decided: string;
    try {
      attaching = h.service.emailAttachEvidence(link, {
        file: file("Quote read slowly."),
        documentTypeSlug: "quote",
      });
      await extracting;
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
      decided = await Promise.race([
        decision,
        new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 3000)),
      ]);
    } finally {
      h.ports.documentProcessing.hold = null;
      release();
    }
    await attaching;
    expect(decided).toBe("finished");
    const bound = await boundToward(link.caseId, "documents");
    expect(bound.map((b) => b.version_number)).toEqual([1]);
  });

  it("refuses the attach when the link is used while the file is read, and keeps nothing", async () => {
    const { link } = await submissionLink();
    await h.service.emailAttachEvidence(link, { file: file("Quote."), documentTypeSlug: "quote" });
    await h.service.emailAttachEvidence(link, {
      file: file("Justification.", "text/plain", "why.txt"),
      documentTypeSlug: "justification",
    });
    const evidence = () =>
      h.sql("admin", (tx) => rows(tx, sql`SELECT id FROM evidence WHERE case_id = ${link.caseId}`));
    const before = (await evidence()).length;
    const objects = h.ports.storage.objects.size;
    let entered!: () => void;
    const extracting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const latch = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.ports.documentProcessing.hold = async () => {
      entered();
      await latch;
    };
    let attaching: Promise<unknown> = Promise.resolve();
    try {
      attaching = h.service.emailAttachEvidence(link, {
        file: file("Quote, revised."),
        documentTypeSlug: "quote",
      });
      await extracting;
      await h.service.execute(
        "decide",
        { session: link.session, actor: link.actor, channel: "email", magicLink: { id: link.id } },
        {
          project_id: link.projectId,
          case_id: link.caseId,
          requirement_id: link.requirementId,
          outcome: "Submit",
        },
      );
    } finally {
      h.ports.documentProcessing.hold = null;
      release();
    }
    await expect(attaching).rejects.toSatisfy(
      (e) => isServiceError(e, "conflict") && e.details.link_rejection === "used",
    );
    expect(h.ports.storage.objects.size).toBe(objects);
    expect((await pendingOf()).at(-1)).toMatchObject({ confirmed_at: null });
    expect(await evidence()).toHaveLength(before);
  });

  it("adds a newer quote as a new version of the one attached, superseding it, and asks for reconfirmation", async () => {
    const started = await h.startPurchase({ amount: "700", vendor: "Newer quote vendor" });
    const caseId = started.case.id;
    const first = await linkFor(caseId);
    const quote = await h.service.emailAttachEvidence(first.link, {
      file: file("Quote: 700."),
      documentTypeSlug: "quote",
      name: "Desk quote",
    });
    const why = await h.service.emailAttachEvidence(first.link, {
      file: file("Why we need desks.", "text/plain", "why.txt"),
      documentTypeSlug: "justification",
    });
    const cited = [quote.evidenceId, why.evidenceId];
    await h.service.execute(
      "decide",
      {
        session: first.link.session,
        actor: first.link.actor,
        channel: "email",
        magicLink: { id: first.link.id },
      },
      {
        project_id: first.link.projectId,
        case_id: caseId,
        requirement_id: "documents",
        outcome: "Submit",
        evidence_ids: cited,
      },
    );
    await h.run("decide", "reviewer", {
      project_id: h.organization.projectId,
      case_id: caseId,
      requirement_id: "budget",
      outcome: "Approve",
      evidence_ids: cited,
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
    const newer = await h.service.emailAttachEvidence(second.link, {
      file: file("Quote: 650 after all."),
      documentTypeSlug: "quote",
      name: "Ignored for a newer version",
    });
    expect(newer.documentId).toBe(quote.documentId);
    expect(newer.name).toBe("Desk quote");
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
      h.service.emailAttachEvidence(link, { file: file(text), documentTypeSlug: "quote" });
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

  it("refuses an empty file or one over the limit before anything is stored", async () => {
    const { link } = await submissionLink();
    const pending = (await pendingOf()).length;
    const objects = h.ports.storage.objects.size;
    await expect(
      h.service.emailAttachEvidence(link, {
        file: { ...file("x"), sizeBytes: 0 },
        documentTypeSlug: "quote",
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    await expect(
      h.service.emailAttachEvidence(link, {
        file: { ...file("x"), sizeBytes: EMAIL_UPLOAD_MAX_BYTES + 1 },
        documentTypeSlug: "quote",
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    expect(await pendingOf()).toHaveLength(pending);
    expect(h.ports.storage.objects.size).toBe(objects);
  });

  it("deletes the stored bytes when attaching fails after the upload, and leaves the row for the sweep", async () => {
    const { link } = await submissionLink();
    const objects = h.ports.storage.objects.size;
    h.ports.documentProcessing.failing = true;
    try {
      await expect(
        h.service.emailAttachEvidence(link, {
          file: file("Unreadable quote."),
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
    await h.service.emailAttachEvidence(link, {
      file: file("Quote."),
      documentTypeSlug: "quote",
    });
    await h.service.emailAttachEvidence(link, {
      file: file("Justification.", "text/plain", "why.txt"),
      documentTypeSlug: "justification",
    });
    await h.service.execute(
      "decide",
      { session: link.session, actor: link.actor, channel: "email", magicLink: { id: link.id } },
      {
        project_id: link.projectId,
        case_id: link.caseId,
        requirement_id: link.requirementId,
        outcome: "Submit",
      },
    );
    await expect(
      h.service.emailAttachEvidence(link, { file: file("Late."), documentTypeSlug: "quote" }),
    ).rejects.toSatisfy(
      (e) => isServiceError(e, "conflict") && e.details.link_rejection === "used",
    );
    const rejected = await h.sql("admin", (tx) =>
      rows<{ detail: { reason: string } }>(
        tx,
        sql`SELECT detail FROM audit_events WHERE kind = 'magic_link.rejected' AND subject_id = ${link.id}`,
      ),
    );
    expect(rejected.map((r) => r.detail.reason)).toEqual(["used"]);
  });
});
