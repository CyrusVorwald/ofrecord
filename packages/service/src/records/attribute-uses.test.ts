import { uuidv7 } from "@ofrecord/db/ids";
import type { FormSchema, ProcessDefinition } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ensureRole } from "../organization/writes.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  type PurchaseRequest,
  readOneByOne,
} from "../testing/harness.ts";

type Uses = {
  items: {
    attribute_id: string;
    processes: { name: string; project_name: string | null; parts: string[] }[];
    forms: { name: string; project_name: string | null }[];
    hidden: number;
    archive_refusal: string;
  }[];
};

/**
 * `list-attribute-uses` (wave 7, OR-10): what uses each Attribute, as `archive-attribute` counts it,
 * in every Project for an Organization's Object (OBJ-X5), to who may define it.
 */
describe.skipIf(!hasDatabase())("what uses an attribute", () => {
  let h: Harness;
  let purchase: PurchaseRequest;
  let template: ProcessDefinition;
  beforeAll(async () => {
    h = await createHarness();
    purchase = await h.installPurchaseRequest();
    const { current_version } = await h.run<{
      current_version: { definition: ProcessDefinition };
    }>("get-process", "admin", { project_id: purchase.projectId, process_id: purchase.processId });
    template = current_version.definition;
  });
  afterAll(async () => {
    await h?.close();
  });

  const usesOf = (input: Record<string, string>, who: "admin" | "requester" = "admin") =>
    h.run<Uses>("list-attribute-uses", who, input);

  it("pages the uses, one attribute a page, by creation (quality schemas A-16)", async () => {
    const read = await readOneByOne<{ attribute_id: string }>(h, "list-attribute-uses", "admin", {
      object_id: purchase.objectId,
    });
    expect(read.pages).toBeGreaterThan(1);
    expect(read.byOne).toEqual(read.whole);
  });

  it("names each process by its parts, and each intake form that sets it, with archive's refusal", async () => {
    const { items } = await usesOf({ object_id: purchase.objectId });
    const attributes = await h.run<{ items: { id: string; slug: string }[] }>(
      "list-attribute-definitions",
      "admin",
      { object_id: purchase.objectId },
    );
    const vendor = attributes.items.find((a) => a.slug === "vendor");
    const used = items.find((u) => u.attribute_id === vendor?.id);
    expect(used?.forms).toEqual([{ name: "Purchase request", project_name: null }]);
    // The refusal is archive's own, word for word.
    const refused = await failure(
      h.run("archive-attribute", "admin", { attribute_id: vendor?.id ?? "" }),
    );
    expect(used?.archive_refusal).toBe((refused.details.refusal as { message: string }).message);
  });

  it("leaves out an attribute nothing uses", async () => {
    const spare = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: purchase.objectId,
      name: "Spare note",
      slug: "spare_note",
      type: "text",
    });
    const { items } = await usesOf({ object_id: purchase.objectId });
    expect(items.map((u) => u.attribute_id)).not.toContain(spare.id);
  });

  it("reads a process's own attributes", async () => {
    const priority = await h.run<{ id: string }>("create-attribute", "admin", {
      process_id: purchase.processId,
      name: "Rush",
      slug: "rush",
      type: "checkbox",
    });
    await h.run("save-process-version", "admin", {
      project_id: purchase.projectId,
      process_id: purchase.processId,
      definition: {
        ...template,
        requirements: template.requirements.map((r) =>
          r.id === "legal"
            ? {
                ...r,
                appliesWhen: { any: [r.appliesWhen, { all: [{ attribute: "rush", is: [true] }] }] },
              }
            : r,
        ),
      },
    });
    const { items } = await usesOf({ process_id: purchase.processId });
    expect(items.find((u) => u.attribute_id === priority.id)?.processes).toEqual([
      { name: "Purchase request", project_name: null, parts: ["Legal review"] },
    ]);
  });

  it("counts an organization's attribute in every project, naming each, as archive does", async () => {
    const tier = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: h.organization.partyObjectId,
      name: "Tier",
      slug: "tier",
      type: "text",
    });
    const hidden = await h.run<{ id: string }>("create-project", "admin", {
      name: "Hidden parties",
    });
    const process = await h.run<{ id: string }>("create-process", "admin", {
      project_id: hidden.id,
      object_id: h.organization.partyObjectId,
      name: "Vetting",
      slug: "vetting",
    });
    const { intake_form } = await h.run<{ intake_form: { schema: FormSchema } }>(
      "get-process",
      "admin",
      { project_id: purchase.projectId, process_id: purchase.processId },
    );
    await h.run("create-form", "admin", {
      project_id: hidden.id,
      name: "Vetting form",
      slug: "vetting-form",
      schema: {
        ...intake_form.schema,
        fields: [{ slug: "tier", label: "Tier", type: "text", attribute: "tier" }],
      },
    });
    await h.run("save-process-version", "admin", {
      project_id: hidden.id,
      process_id: process.id,
      definition: {
        schemaVersion: template.schemaVersion,
        name: "Vetting",
        intake: "vetting-form",
        milestones: [{ id: "vetted", name: "Vetted", requires: ["vet"], final: "approved" }],
        requirements: [
          {
            id: "vet",
            name: "Vetting review",
            kind: "review",
            satisfiedBy: { any: true },
            assignment: { role: "Approver" },
            appliesWhen: { all: [{ attribute: "tier", is: ["High"] }] },
          },
        ],
      },
    });
    const { items } = await usesOf({ object_id: h.organization.partyObjectId });
    const used = items.find((u) => u.attribute_id === tier.id);
    expect(used?.processes).toEqual([
      { name: "Vetting", project_name: "Hidden parties", parts: ["Vetting review"] },
    ]);
    expect(used?.forms).toEqual([{ name: "Vetting form", project_name: "Hidden parties" }]);
    // Archive refuses with the same sentence, counting the project the uses are in.
    const refused = await failure(h.run("archive-attribute", "admin", { attribute_id: tier.id }));
    expect(used?.archive_refusal).toBe((refused.details.refusal as { message: string }).message);
  });

  it("is refused to who may not define the object", async () => {
    await expect(usesOf({ object_id: purchase.objectId }, "requester")).rejects.toMatchObject({
      code: "not_permitted",
    });
  });
  it("names a project's uses to a definer of that project alone, none hidden, and keeps them from the organization's", async () => {
    await h.sql("admin", (tx) =>
      ensureRole(
        tx,
        { organizationId: h.organization.organizationId, actorId: h.people.admin.id },
        "Attribute author",
        ["project.read", "project.definitions.manage"],
      ),
    );
    const author = await h.addMember("author", "Ari Author", "Attribute author");
    const theirs = await h.run<Uses>("list-attribute-uses", author, {
      object_id: purchase.objectId,
    });
    const mine = await usesOf({ object_id: purchase.objectId });
    // The project's definer sees every use there is: nothing is hidden from them.
    expect(theirs.items).toEqual(mine.items);
    expect(theirs.items.every((u) => u.hidden === 0)).toBe(true);
    await expect(
      h.run("list-attribute-uses", author, { object_id: h.organization.partyObjectId }),
    ).rejects.toMatchObject({ code: "not_permitted" });
  });

  /** A process attribute, and a version of the process naming it, written by `write` by hand. */
  const namedBy = async (slug: string) => {
    const attribute = await h.run<{ id: string }>("create-attribute", "admin", {
      process_id: purchase.processId,
      name: slug,
      slug,
      type: "checkbox",
    });
    const definition = {
      ...template,
      requirements: template.requirements.map((r) =>
        r.id === "legal"
          ? {
              ...r,
              appliesWhen: { any: [r.appliesWhen, { all: [{ attribute: slug, is: [true] }] }] },
            }
          : r,
      ),
    };
    return { attribute, definition };
  };
  /** Until a session of the test's database waits on a row another transaction holds. */
  const waitingOnARow = () =>
    vi.waitFor(
      async () => {
        const waiting = await h.db.execute(
          sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event IN ('tuple', 'transactionid')`,
        );
        expect(waiting.rows.length).toBeGreaterThanOrEqual(1);
      },
      // Long, since a loaded machine reaches the lock slowly; it returns as soon as one waits.
      { timeout: 60_000, interval: 50 },
    );
  const archiving = (attributeId: string) =>
    h.run("archive-attribute", "admin", { attribute_id: attributeId }).then(
      () => null,
      (e: { details?: { refusal?: { code: string } } }) => e.details?.refusal?.code ?? "other",
    );

  it("refuses an archive that waited on a save which then named the attribute (review S1)", {
    timeout: 120_000,
  }, async () => {
    const { attribute, definition } = await namedBy("raced");
    const saving = Promise.withResolvers<void>();
    const archiveWaits = Promise.withResolvers<void>();
    // A save in flight, as the review's race has it: the process row held, a new current version.
    const save = h.sql("admin", async (tx) => {
      await tx.execute(sql`INSERT INTO process_versions (id, organization_id, project_id, process_id, version_number, definition, definition_schema_version, verification_report, sentences, changes, created_by_actor_id)
        SELECT ${uuidv7()}, v.organization_id, v.project_id, v.process_id, v.version_number + 1, ${JSON.stringify(definition)}::jsonb, v.definition_schema_version, v.verification_report, v.sentences, v.changes, v.created_by_actor_id
          FROM processes p JOIN process_versions v ON v.id = p.current_version_id WHERE p.id = ${purchase.processId}`);
      await tx.execute(
        sql`UPDATE processes SET current_version_id = (SELECT id FROM process_versions WHERE process_id = ${purchase.processId} ORDER BY version_number DESC LIMIT 1) WHERE id = ${purchase.processId}`,
      );
      saving.resolve();
      await archiveWaits.promise;
    });
    await saving.promise;
    const archive = archiving(attribute.id);
    await waitingOnARow();
    archiveWaits.resolve();
    await save;
    expect(await archive).toBe("attribute-in-use");
  });

  it("makes a save wait for an archive that took the attribute first, and then find it gone (review S1)", {
    timeout: 120_000,
  }, async () => {
    const { attribute, definition } = await namedBy("gone");
    const taken = Promise.withResolvers<void>();
    const saveWaits = Promise.withResolvers<void>();
    // An archive in flight: the attribute row held and archived, not yet committed.
    const archive = h.sql("admin", async (tx) => {
      await tx.execute(sql`SELECT id FROM attributes WHERE id = ${attribute.id} FOR UPDATE`);
      await tx.execute(sql`UPDATE attributes SET archived_at = now() WHERE id = ${attribute.id}`);
      taken.resolve();
      await saveWaits.promise;
    });
    await taken.promise;
    const save = h
      .run("save-process-version", "admin", {
        project_id: purchase.projectId,
        process_id: purchase.processId,
        definition,
      })
      .then(
        () => null,
        (e: { details?: { refusal?: { code: string } } }) => e.details?.refusal?.code ?? "other",
      );
    await waitingOnARow();
    saveWaits.resolve();
    await archive;
    expect(await save).toBe("blocking-findings");
  });
});
