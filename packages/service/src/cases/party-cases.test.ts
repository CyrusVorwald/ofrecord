import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase, isNotFound } from "../testing/harness.ts";

/**
 * A Party's Cases (docs/api-surface.md, `list-cases` `party_record_id` and `list-record-cases`):
 * those whose Record is the Party, or whose Record or Case holds it in a current reference value,
 * read as the reader sees them.
 */
interface Listed {
  items: { id: string; number: number; project_id: string }[];
  next_cursor: string | null;
  total: number | null;
}
type RecordCases = Listed & {
  projects: { id: string; name: string; slug: string; total: number }[] | null;
};

describe.skipIf(!hasDatabase())("a party's cases", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  let acme: string;
  let globex: string;
  let supplierId: string;
  beforeAll(async () => {
    h = await createHarness();
    const installed = await h.installPurchaseRequest();
    projectId = installed.projectId;
    processId = installed.processId;
    acme = await party("Acme");
    globex = await party("Globex");
    supplierId = await supplierOn(installed.objectId);
    await h.run("create-attribute", "admin", {
      process_id: processId,
      name: "Counterparty",
      slug: "counterparty",
      type: "record_reference",
      config: { object_id: h.organization.partyObjectId },
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  async function party(name: string) {
    const created = await h.run<{ id: string }>("create-record", "admin", {
      object_id: h.organization.partyObjectId,
      values: { name },
    });
    return created.id;
  }
  /** A reference to a Party on an Object, named Supplier. */
  async function supplierOn(objectId: string) {
    const created = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: objectId,
      name: "Supplier",
      slug: "supplier",
      type: "record_reference",
      config: { object_id: h.organization.partyObjectId },
    });
    return created.id;
  }
  const supply = (recordId: string, partyId: string | null) =>
    h.run("update-record", "admin", {
      record_id: recordId,
      values: { supplier: partyId && { record_id: partyId } },
    });
  const byParty = (partyId: string, person: "admin" | "reviewer" | "requester" = "admin") =>
    h.run<Listed>("list-cases", person, { project_id: projectId, party_record_id: partyId });
  const numbers = (listed: Listed) => listed.items.map((c) => c.number).sort((a, b) => a - b);

  it("list-cases by party lists cases whose record or facts name it", async () => {
    const onRecord = await h.startPurchase({ amount: "100", vendor: "Paper Co" });
    await supply(onRecord.case.record_id, acme);
    const onCase = await h.startPurchase({ amount: "200", vendor: "Ink Co" });
    await h.run("set-fact", "requester", {
      project_id: projectId,
      case_id: onCase.case.id,
      attribute: "counterparty",
      value: { record_id: acme },
    });
    // Named by its Record and by its own fact, and counted once.
    await supply(onCase.case.record_id, acme);
    const elsewhere = await h.startPurchase({ amount: "300", vendor: "Toner Co" });
    await supply(elsewhere.case.record_id, globex);

    const listed = await byParty(acme);
    expect(numbers(listed)).toEqual([onRecord.case.number, onCase.case.number]);
    expect(listed.total).toBe(2);
    expect(numbers(await byParty(globex))).toEqual([elsewhere.case.number]);
    // A Record's own Cases are those whose Record it is.
    const own = await h.run<RecordCases>("list-record-cases", "admin", {
      record_id: onRecord.case.record_id,
    });
    expect(own.items.map((c) => c.id)).toEqual([onRecord.case.id]);
    // A View saves the filter.
    const filter = { field: "party", op: "any_of", value: [acme] };
    const view = await h.run<{ definition: { filter: unknown } }>("create-view", "requester", {
      project_id: projectId,
      name: "Acme's cases",
      definition: {
        filter,
        sort: "updated",
        direction: "desc",
        group: "none",
        columns: ["number"],
      },
    });
    expect(view.definition).toMatchObject({ filter });
  });

  it("a value no longer current does not name the case", async () => {
    const moved = await h.startPurchase({ amount: "400", vendor: "Glue Co" });
    await supply(moved.case.record_id, acme);
    expect(numbers(await byParty(acme))).toContain(moved.case.number);
    await supply(moved.case.record_id, globex);
    expect(numbers(await byParty(acme))).not.toContain(moved.case.number);
    expect(numbers(await byParty(globex))).toContain(moved.case.number);
    await supply(moved.case.record_id, null);
    expect(numbers(await byParty(globex))).not.toContain(moved.case.number);
  });

  it("a case in a project the reader cannot see is absent, and each project's cases come together", async () => {
    const other = await h.run<{ id: string; slug: string }>("create-project", "admin", {
      name: "Facilities",
    });
    const enabled = await h.enable("purchase-request", other.id);
    await supplierOn(enabled.object_id);
    const theirs = await h.startPurchase({
      amount: "500",
      vendor: "Chair Co",
      reason: "Seats",
      by: "admin",
      projectId: other.id,
      processId: enabled.process.id,
    });
    await supply(theirs.case.record_id, acme);
    const mine = await h.startPurchase({ amount: "600", vendor: "Desk Co" });
    await supply(mine.case.record_id, acme);

    // The administrator reads both Projects, Facilities first by name, each whole.
    const all = await h.run<RecordCases>("list-record-cases", "admin", { record_id: acme });
    expect(all.projects?.map((p) => [p.id, p.slug])).toEqual([
      [other.id, other.slug],
      [projectId, expect.any(String)],
    ]);
    expect(all.items[0]?.id).toBe(theirs.case.id);
    expect(all.items.slice(1).every((c) => c.project_id === projectId)).toBe(true);
    expect(all.total).toBe(all.items.length);
    // Newest first within a Project.
    const inProject = all.items.slice(1).map((c) => c.number);
    expect(inProject).toEqual([...inProject].sort((a, b) => b - a));
    // A page at a time, the same rows in the same order.
    const paged: string[] = [];
    let cursor: string | undefined;
    do {
      const page: RecordCases = await h.run<RecordCases>("list-record-cases", "admin", {
        record_id: acme,
        limit: 1,
        ...(cursor ? { cursor } : {}),
      });
      if (cursor) expect(page.projects).toBeNull();
      paged.push(...page.items.map((c) => c.id));
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    expect(paged).toEqual(all.items.map((c) => c.id));

    // The reviewer reads the first Project only; the requester their own cases alone.
    const reviewer = await h.run<RecordCases>("list-record-cases", "reviewer", {
      record_id: acme,
    });
    expect(reviewer.projects?.map((p) => p.id)).toEqual([projectId]);
    expect(reviewer.items.map((c) => c.id)).not.toContain(theirs.case.id);
    expect(reviewer.items.map((c) => c.id)).toContain(mine.case.id);
    const requester = await h.run<RecordCases>("list-record-cases", "requester", {
      record_id: acme,
    });
    expect(requester.items.map((c) => c.id).sort()).toEqual(reviewer.items.map((c) => c.id).sort());
    // The administrator started this one, so the requester does not see it.
    const adminCase = await h.startPurchase({ amount: "700", vendor: "Lamp Co", by: "admin" });
    await supply(adminCase.case.record_id, acme);
    const afterwards = await byParty(acme, "requester");
    expect(afterwards.items.map((c) => c.id)).not.toContain(adminCase.case.id);
    expect((await byParty(acme, "reviewer")).items.map((c) => c.id)).toContain(adminCase.case.id);
  });

  it("a record's case row is the case list's row, its unread comments, follow and summary read", async () => {
    // The requester follows it; the administrator's comment is unread to them, and its first step
    // waits on a reviewer (quality web-16 d, review S4).
    const started = await h.startPurchase({
      amount: "1200",
      vendor: "Shelf Co",
      reason: "Storage",
    });
    await supply(started.case.record_id, acme);
    await h.run("follow-case", "requester", { project_id: projectId, case_id: started.case.id });
    h.clock.advance(1000);
    await h.run("create-comment", "admin", { case_id: started.case.id, body: "Which shelf?" });
    type Row = {
      id: string;
      unread_comments: number;
      last_comment_at: string | null;
      summary: { open_requirements: unknown[]; following: boolean };
    };
    const rowIn = (listed: { items: Row[] }) => listed.items.find((c) => c.id === started.case.id);
    const fromList = rowIn(
      await h.run<{ items: Row[] }>("list-cases", "requester", {
        project_id: projectId,
        party_record_id: acme,
        limit: 200,
      }),
    );
    const fromRecord = rowIn(
      await h.run<{ items: Row[] }>("list-record-cases", "requester", {
        record_id: acme,
        limit: 200,
      }),
    );
    expect(fromList).toMatchObject({ unread_comments: 1, summary: { following: true } });
    expect(fromList?.last_comment_at).not.toBeNull();
    expect(fromList?.summary.open_requirements.length).toBeGreaterThan(0);
    expect(fromRecord).toEqual(fromList);
  });

  it("a value of an archived attribute names nothing", async () => {
    const supplied = await h.startPurchase({ amount: "900", vendor: "Cup Co" });
    await supply(supplied.case.record_id, acme);
    const listed = async () =>
      (await h.run<RecordCases>("list-record-cases", "admin", { record_id: acme })).items.map(
        (c) => c.id,
      );
    expect(await listed()).toContain(supplied.case.id);
    await h.run("archive-attribute", "admin", { attribute_id: supplierId });
    expect(await listed()).not.toContain(supplied.case.id);
    // Restored, the value names it again now, and an instant inside the archive still reads it
    // archived, by its archive period (re-check minor 1).
    h.clock.advance(60_000);
    const inside = h.clock.now();
    h.clock.advance(60_000);
    await h.run("restore-attribute", "admin", { attribute_id: supplierId });
    h.clock.advance(60_000);
    const byPartyAt = async (asOf?: Date) =>
      (
        await h.run<Listed>("list-cases", "admin", {
          project_id: projectId,
          filter: { field: "party", op: "any_of", value: [acme] },
          ...(asOf ? { as_of: asOf.toISOString() } : {}),
        })
      ).items.map((c) => c.id);
    expect(await byPartyAt(inside)).not.toContain(supplied.case.id);
    expect(await byPartyAt()).toContain(supplied.case.id);
  });

  it("answers not found for a record the reader cannot see", async () => {
    const theirs = await h.startPurchase({ amount: "800", vendor: "Pen Co", by: "admin" });
    await expect(
      h.run("list-record-cases", "requester", { record_id: theirs.case.record_id }),
    ).rejects.toSatisfy(isNotFound);
  });

  describe("an intake field naming the party", () => {
    // The intake form gains a Payee field saving to a Payee reference to a Party.
    beforeAll(async () => {
      const { formId, objectId } = await h.installPurchaseRequest();
      await h.run("create-attribute", "admin", {
        object_id: objectId,
        name: "Payee",
        slug: "payee",
        type: "record_reference",
        config: { object_id: h.organization.partyObjectId },
      });
      const { current_version: current } = await h.run<{
        current_version: { id: string; schema: { schemaVersion: 1; fields: object[] } };
      }>("get-form", "admin", { form_id: formId });
      const payee = {
        slug: "payee_field",
        label: "Payee",
        type: "record_reference",
        attribute: "payee",
      };
      await h.run("save-form-version", "admin", {
        form_id: formId,
        schema: { ...current.schema, fields: [...current.schema.fields, payee] },
        base_version_id: current.id,
      });
    });
    const startNaming = (recordId: string) =>
      h.run<{ case: { id: string; number: number; record_id: string } }>("start-case", "admin", {
        project_id: projectId,
        process_id: processId,
        intake_values: {
          amount: { amount: "150", currency: "USD" },
          item: "Clip Co",
          vendor: "Clip Co",
          reason: "Clips",
          payee_field: { record_id: recordId },
        },
      });

    it("start-case with a record_reference field names the party, and the party's page lists the case", async () => {
      const named = await startNaming(globex);
      const { items } = await h.run<{ items: { values: Record<string, unknown> }[] }>(
        "get-records-by-ids",
        "admin",
        { ids: [named.case.record_id] },
      );
      expect(items[0]?.values.payee).toEqual({ record_id: globex });
      expect(numbers(await byParty(globex))).toContain(named.case.number);
      const page = await h.run<RecordCases>("list-record-cases", "admin", { record_id: globex });
      expect(page.items.map((c) => c.id)).toContain(named.case.id);
    });

    it("a record of another object is refused at start", async () => {
      const other = await h.startPurchase({ amount: "160", vendor: "Tack Co" });
      const refused = await startNaming(other.case.record_id).catch((e: unknown) => e);
      expect(isServiceError(refused, "invalid") && refused.details.issues).toEqual([
        { path: ["intake_values", "payee_field"], message: "Payee must be a record." },
      ]);
    });
  });
});
