import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import type { CallerContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  type PurchaseRequest,
  type StartedCase,
} from "../testing/harness.ts";

type Page<T> = { items: T[] };

/**
 * Case ownership (docs/tenancy-and-authorization.md): a Member without `project.cases.read_all`
 * reads the Cases they started or were asked on and what belongs to them, through every read the
 * service makes, and a write toward another's Case answers not found.
 */
describe.skipIf(!hasDatabase())("case ownership", () => {
  let h: Harness;
  let purchase: PurchaseRequest;
  /** A second requester, holding the Requester Role as the first does. */
  let quinn: CallerContext;
  const asQuinn = async <T>(operation: string, input: unknown) =>
    (await h.service.execute(operation, quinn, input)).body as T;

  beforeAll(async () => {
    h = await createHarness();
    purchase = await h.installPurchaseRequest();
    const requester = await h.sql("admin", (tx) =>
      one<{ id: string }>(tx, sql`SELECT id FROM roles WHERE name = 'Requester'`),
    );
    const created = await h.service.createMember(h.caller("admin").session, {
      email: "quinn@example.com",
      displayName: "Quinn Requester",
      issuer: "https://idp.test",
      subject: "quinn",
      status: "active",
      grants: [{ roleId: requester?.id as string, projectId: purchase.projectId }],
    });
    quinn = {
      session: { organizationId: h.organization.organizationId, actorId: created.actorId },
      actor: { id: created.actorId, kind: "member", displayName: "Quinn Requester" },
      channel: "api",
    };
  });
  afterAll(async () => {
    await h?.close();
  });

  /** A case the Admin starts, about `recordId` when given. */
  /** A case of its own record, or of the requester's, whose intake answers what it holds. */
  const startAsAdmin = (recordId?: string, amount = "100") =>
    h.run<StartedCase>("start-case", "admin", {
      project_id: purchase.projectId,
      process_id: purchase.processId,
      ...(recordId ? { record_id: recordId } : {}),
      intake_values: {
        amount: { amount, currency: "USD" },
        vendor: recordId ? "Vendor" : "For Riley",
        reason: "x",
      },
    });

  const startAsQuinn = () =>
    asQuinn<StartedCase>("start-case", {
      project_id: purchase.projectId,
      process_id: purchase.processId,
      intake_values: {
        amount: { amount: "200", currency: "USD" },
        vendor: "Quinn Co",
        reason: "Desk",
      },
    });

  it("shows a requester their own cases and what belongs to them, and not another requester's", async () => {
    const mine = await h.startPurchase({ amount: "100", vendor: "Riley Co" });
    await h.bindQuoteAndJustification(mine.case.id);
    // The participants trigger reads the Case before Quinn's row exists.
    const theirs = await startAsQuinn();
    expect(theirs.case.id).toBeTruthy();
    const theirDocument = await asQuinn<{ id: string }>("create-document", {
      project_id: purchase.projectId,
      document_type_slug: "quote",
      name: "Quinn's quote",
    });

    const cases = await h.run<Page<{ id: string }>>("list-cases", "requester", {
      project_id: purchase.projectId,
    });
    expect(cases.items.map((c) => c.id)).toContain(mine.case.id);
    expect(cases.items.map((c) => c.id)).not.toContain(theirs.case.id);
    await expect(
      h.run("get-case", "requester", { project_id: purchase.projectId, case_id: theirs.case.id }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
    // A holder of read_all reads both.
    const all = await h.run<Page<{ id: string }>>("list-cases", "reviewer", {
      project_id: purchase.projectId,
    });
    expect(all.items.map((c) => c.id)).toEqual(
      expect.arrayContaining([mine.case.id, theirs.case.id]),
    );

    const records = await h.run<Page<{ id: string }>>("list-records", "requester", {
      object_id: purchase.objectId,
    });
    expect(records.items.map((r) => r.id)).toContain(mine.case.record_id);
    expect(records.items.map((r) => r.id)).not.toContain(theirs.case.record_id);

    const documents = await h.run<Page<{ id: string }>>("list-documents", "requester", {});
    expect(documents.items.length).toBeGreaterThan(0);
    expect(documents.items.map((d) => d.id)).not.toContain(theirDocument.id);
    expect(
      (await asQuinn<Page<{ id: string }>>("list-documents", {})).items.map((d) => d.id),
    ).toEqual([theirDocument.id]);

    const inbox = await asQuinn<Page<{ case_id: string }>>("list-assignments", { mine: true });
    expect(inbox.items.map((a) => a.case_id)).toEqual([theirs.case.id]);

    const events = await h.service.events.after(h.caller("requester").session, null);
    const caseIds = new Set(events.map((e) => e.message.case_id).filter((id) => id !== null));
    expect(caseIds.has(mine.case.id)).toBe(true);
    expect(caseIds.has(theirs.case.id)).toBe(false);
  });

  it("answers not found to a write toward another requester's case", async () => {
    const theirs = await startAsQuinn();
    const mine = await h.startPurchase({ amount: "100" });
    await h.bindQuoteAndJustification(mine.case.id);
    const [version] = await h.sql("requester", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT document_version_id AS id FROM evidence WHERE case_id = ${mine.case.id} AND document_version_id IS NOT NULL LIMIT 1`,
      ),
    );
    const notFound = (e: unknown) => isServiceError(e, "not_found");
    await h.run("create-attribute", "admin", {
      process_id: purchase.processId,
      name: "Note",
      slug: "note",
      type: "text",
    });
    const note = (caseId: string) =>
      h.run("set-fact", "requester", {
        project_id: purchase.projectId,
        case_id: caseId,
        attribute: "note",
        value: "Riley's note",
      });
    await note(mine.case.id);
    await expect(note(theirs.case.id)).rejects.toSatisfy(notFound);
    await expect(
      h.run("add-evidence", "requester", {
        project_id: purchase.projectId,
        case_id: theirs.case.id,
        kind: "document",
        document_version_id: version?.id,
      }),
    ).rejects.toSatisfy(notFound);
  });

  it("lets a member named on a case read it and open its emailed page without read_all", async () => {
    const mine = await h.startPurchase({ amount: "100" });
    await h.run("add-requirement", "admin", {
      project_id: purchase.projectId,
      case_id: mine.case.id,
      reason: "Quinn confirms delivery.",
      requirement: {
        id: "delivery",
        name: "Delivery confirmed",
        kind: "acknowledgement",
        satisfiedBy: { any: true },
        assignment: { members: ["quinn@example.com"] },
      },
    });
    await h.drain();
    const message = h.ports.email.sent.findLast(
      (m) =>
        m.to.some((t) => t.address === "quinn@example.com") &&
        m.text.startsWith("Delivery confirmed is waiting on you.\n"),
    );
    if (!message) throw new Error("Quinn was not told.");
    const secret = h.linkIn(message);
    const resolved = await h.service.resolveMagicLink(secret);
    if (!resolved.ok) throw new Error(`The link did not open: ${resolved.reason}.`);
    const page = await h.service.emailLanding(resolved.link, secret);
    expect(page.recipient.whyYouMayAct).toBe("You are named on this requirement.");
    const seen = await asQuinn<{ case: { id: string } }>("get-case", {
      project_id: purchase.projectId,
      case_id: mine.case.id,
    });
    expect(seen.case.id).toBe(mine.case.id);
  });

  it("revokes another person's link when a requester's own command closes their assignment", async () => {
    const submitted = await h.submittedPurchase();
    await h.drain();
    const { secret, link } = await h.linkFor("reviewer", "Legal review is waiting on you.");
    // Under the threshold Legal review no longer applies, so the requester's change closes it.
    await h.run("update-record", "requester", {
      record_id: submitted.record_id,
      values: { amount: { amount: "100", currency: "USD" } },
    });
    await h.drain();
    const stored = await h.sql("admin", (tx) =>
      one<{ revoked_at: Date | null }>(
        tx,
        sql`SELECT revoked_at FROM magic_links WHERE id = ${link.id}`,
      ),
    );
    expect(stored?.revoked_at).toBeTruthy();
    expect(await h.service.resolveMagicLink(secret)).toMatchObject({ reason: "revoked" });
  });

  it("says the same of a requirement no one is able to act on, on the list as on the case page", async () => {
    // Started by the Admin, the documents Requirement's Requester pool asks no requester.
    const started = await startAsAdmin();
    const listed = await h.run<
      Page<{ id: string; summary: { open_requirements: { id: string; waiting_on: string }[] } }>
    >("list-cases", "admin", { project_id: purchase.projectId });
    const row = listed.items.find((c) => c.id === started.case.id);
    expect(row?.summary.open_requirements).toEqual([
      expect.objectContaining({
        id: "documents",
        waiting_on: "no one is currently able to act on this",
      }),
    ]);
    const detail = await h.run<{
      evaluation: { requirements: { id: string; explanation: string }[] };
    }>("get-case", "admin", { project_id: purchase.projectId, case_id: started.case.id });
    expect(detail.evaluation.requirements.find((r) => r.id === "documents")?.explanation).toMatch(
      /^No one is currently able to act on this\./,
    );
  });

  it("re-evaluates another person's case when a requester changes the record it is about", async () => {
    const mine = await h.startPurchase({ amount: "30000" });
    const theirs = await startAsAdmin(mine.case.record_id, "30000");
    const commands = async () =>
      (
        await h.sql("admin", (tx) =>
          rows<{ command: string }>(
            tx,
            sql`SELECT command FROM case_history WHERE case_id = ${theirs.case.id} ORDER BY sequence`,
          ),
        )
      ).map((c) => c.command);
    const before = await commands();
    // Under the threshold Legal review no longer applies, on the Admin's case as on the requester's.
    await h.run("update-record", "requester", {
      record_id: mine.case.record_id,
      values: { amount: { amount: "100", currency: "USD" } },
    });
    expect(await commands()).toEqual(before);
    await h.drain();
    expect(await commands()).toEqual([...before, "reevaluate"]);
  });

  describe("a requester's own document with a reviewer's version nothing cites", () => {
    const quote = () => ({
      name: "Riley's quote",
      typeSlug: "quote",
      projectId: purchase.projectId,
    });
    const withReviewers = async () => {
      const { documentId } = await h.seedDocument(quote());
      const reviewers = await h.seedDocument({ ...quote(), documentId, by: "reviewer" });
      return { documentId, reviewersVersionId: reviewers.versionIds[0] };
    };

    it("numbers the requester's next version after the reviewer's", async () => {
      const { documentId } = await withReviewers();
      await h.seedDocument({ ...quote(), documentId });
      const versions = await h.run<Page<{ version_number: number }>>(
        "list-document-versions",
        "requester",
        { document_id: documentId },
      );
      expect(versions.items.map((v) => v.version_number)).toEqual([1, 2, 3]);
    });

    it("reads the document with the reviewer's version as its current one", async () => {
      const { documentId, reviewersVersionId } = await withReviewers();
      const read = await h.run<{ current_version: { id: string } | null }>(
        "get-document",
        "requester",
        { document_id: documentId },
      );
      expect(read.current_version?.id).toBe(reviewersVersionId);
    });
  });

  it("reads a case's evidence as of an instant the same for its requester as for an Admin", async () => {
    const projectId = purchase.projectId;
    const mine = await h.startPurchase({ amount: "100" });
    const { quote } = await h.bindQuoteAndJustification(mine.case.id);
    await h.seedDocument({
      name: "Quote",
      typeSlug: "quote",
      projectId,
      documentId: quote.documentId,
      by: "reviewer",
    });
    h.clock.advance(1000);
    const asOf = h.clock.now().toISOString();
    const read = async (person: "requester" | "admin") =>
      (
        await h.run<{
          evidence: { id: string; current_version_id: string | null; stale: string | null }[];
        }>("get-case", person, { project_id: projectId, case_id: mine.case.id, as_of: asOf })
      ).evidence.map(({ id, current_version_id, stale }) => ({ id, current_version_id, stale }));
    const requester = await read("requester");
    expect(requester.some((e) => e.stale !== null)).toBe(true);
    expect(requester).toEqual(await read("admin"));
  });

  it("answers not found to every other read and command toward another requester's case", async () => {
    const projectId = purchase.projectId;
    const theirs = await startAsQuinn();
    const onTheirs = { project_id: projectId, case_id: theirs.case.id };
    const document = await h.seedDocument({
      name: "Quinn's quote",
      typeSlug: "quote",
      projectId,
      by: "admin",
    });
    const [versionId] = document.versionIds;
    await h.run("add-evidence", "admin", {
      ...onTheirs,
      kind: "document",
      document_version_id: versionId,
    });
    const asked = await h.run<{ id: string }>("generate-audit-package", "admin", onTheirs);
    const notFound = (e: unknown) => isServiceError(e, "not_found");
    const decide = { ...onTheirs, requirement_id: "documents", outcome: "Submit" };
    for (const [operation, input, extra] of [
      ["decide", decide],
      ["decide", decide, { dryRun: true }],
      ["reconfirm", { ...onTheirs, decision_id: asked.id }],
      [
        "add-requirement",
        {
          ...onTheirs,
          reason: "Riley adds one.",
          requirement: {
            id: "extra",
            name: "Extra",
            kind: "acknowledgement",
            satisfiedBy: { any: true },
            assignment: { members: ["quinn@example.com"] },
          },
        },
      ],
      ["explain-case", onTheirs],
      ["list-document-versions", { document_id: document.documentId }],
      ["get-document-version", { document_version_id: versionId }],
      ["get-record-history", { record_id: theirs.case.record_id }],
      ["get-audit-package", { project_id: projectId, audit_package_id: asked.id }],
    ] as const) {
      await expect(h.run(operation, "requester", input, extra), operation).rejects.toSatisfy(
        notFound,
      );
    }
    const packages = await h.run<Page<{ id: string }>>(
      "list-audit-packages",
      "requester",
      onTheirs,
    );
    expect(packages.items).toEqual([]);
  });

  it("shows a requester every entry of their own record's history, with whoever set it", async () => {
    const mine = await h.startPurchase({ amount: "100" });
    // A record's values change only on the record, so another person's case sets none of them.
    await startAsAdmin(mine.case.record_id);
    await h.run("update-record", "admin", {
      record_id: mine.case.record_id,
      values: { vendor: "Set by the Admin" },
    });
    const history = await h.run<Page<{ created_by_actor_id: string; value: unknown }>>(
      "get-record-history",
      "requester",
      { record_id: mine.case.record_id },
    );
    expect(history.items).toContainEqual(
      expect.objectContaining({
        created_by_actor_id: h.people.admin.id,
        value: "Set by the Admin",
      }),
    );
  });
});
