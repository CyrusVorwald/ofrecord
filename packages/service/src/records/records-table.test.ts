import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotPermitted,
  untilWaiting,
} from "../testing/harness.ts";
import { retitleCases } from "./display-name.ts";

/**
 * A records list as a table (wave 7): its order by an Attribute, its count, the case shown beside
 * each Record, search across a Project, the Attribute that names each Record, and references that
 * link to the Record they name.
 */

interface Row {
  id: string;
  title: string | null;
  facts: { slug: string; text: string }[];
}
interface Listed {
  items: Row[];
  total: number | null;
  next_cursor: string | null;
  cases?: { record_id: string; case: { id: string; title: string }; more: number }[];
}

describe.skipIf(!hasDatabase())("records as a table", () => {
  let h: Harness;
  let objectId: string;
  const ids: Record<string, string> = {};
  const attribute: Record<string, string> = {};
  const parties: Record<string, string> = {};

  beforeAll(async () => {
    h = await createHarness();
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Grant",
      plural_name: "Grants",
      slug: "grant",
    });
    objectId = object.id;
    for (const [slug, type, config] of [
      ["title", "text", {}],
      ["code", "text", {}],
      ["amount", "number", {}],
      [
        "tier",
        "select",
        {
          options: [
            { id: "gold", label: "Gold" },
            { id: "bronze", label: "Bronze" },
          ],
        },
      ],
      ["party", "record_reference", { object_id: h.organization.partyObjectId }],
    ] as const) {
      const made = await h.run<{ id: string }>("create-attribute", "admin", {
        object_id: objectId,
        name: slug[0]?.toUpperCase() + slug.slice(1),
        slug,
        type,
        config,
      });
      attribute[slug] = made.id;
    }
    for (const name of ["Zephyr Trust", "Alder Fund"]) {
      const party = await h.run<{ id: string }>("create-record", "admin", {
        object_id: h.organization.partyObjectId,
        values: { name },
      });
      parties[name] = party.id;
    }
    for (const [title, code, amount, tier, party] of [
      ["Bridge repair", "B-2", 300, "bronze", "Zephyr Trust"],
      ["Arts week", "A-9", 50, "gold", "Alder Fund"],
      ["Clinic roof", "C-1", null, "gold", null],
    ] as const) {
      const made = await h.run<{ id: string }>("create-record", "admin", {
        object_id: objectId,
        values: {
          title,
          code,
          ...(amount === null ? {} : { amount }),
          tier: { option_id: tier },
          ...(party ? { party: { record_id: parties[party] } } : {}),
        },
      });
      ids[title] = made.id;
    }
  });
  afterAll(async () => {
    await h?.close();
  });

  const list = (input: Record<string, unknown> = {}) =>
    h.run<Listed>("list-records", "reviewer", { object_id: objectId, ...input });
  const titles = (page: Listed) => page.items.map((r) => r.title);

  it("orders by the last change, which a value set moves, now and as of an instant on one clock (5.5, review N5)", async () => {
    const changed = (asOf?: Date) =>
      list({ sort: "updated", direction: "desc", ...(asOf ? { as_of: asOf.toISOString() } : {}) });
    h.clock.advance(60_000);
    const before = h.clock.now();
    h.clock.advance(60_000);
    await h.run("update-record", "admin", {
      record_id: ids["Bridge repair"],
      values: { code: "B-3" },
    });
    h.clock.advance(60_000);
    await h.run("update-record", "admin", {
      record_id: ids["Arts week"],
      values: { code: "A-10" },
    });
    const now = titles(await changed());
    expect(now.slice(0, 2)).toEqual(["Arts week", "Bridge repair"]);
    expect(titles(await list({ sort: "updated", direction: "asc" })).at(-1)).toBe("Arts week");
    // As of now, the same order; as of before both changes, neither leads.
    h.clock.advance(1_000);
    expect(titles(await changed(h.clock.now()))).toEqual(now);
    expect(titles(await changed(before)).slice(0, 2)).not.toEqual(["Arts week", "Bridge repair"]);
    for (const [title, code] of [
      ["Bridge repair", "B-2"],
      ["Arts week", "A-9"],
    ] as const)
      await h.run("update-record", "admin", { record_id: ids[title], values: { code } });
  });

  it("orders by an Attribute's value either way, a record with none last, and counts them all", async () => {
    expect(titles(await list())).toEqual(["Bridge repair", "Arts week", "Clinic roof"]);
    expect((await list()).total).toBe(3);
    const by = (slug: string, direction: "asc" | "desc") =>
      list({ sort: "attribute", sort_attribute: `attribute:${attribute[slug]}`, direction }).then(
        titles,
      );
    expect(await by("amount", "asc")).toEqual(["Arts week", "Bridge repair", "Clinic roof"]);
    expect(await by("amount", "desc")).toEqual(["Bridge repair", "Arts week", "Clinic roof"]);
    expect(await by("code", "asc")).toEqual(["Arts week", "Bridge repair", "Clinic roof"]);
    // A choice by its options' order, Gold before Bronze.
    expect(await by("tier", "asc")).toEqual(["Arts week", "Clinic roof", "Bridge repair"]);
    // A reference by the name of the record it names.
    expect(await by("party", "asc")).toEqual(["Arts week", "Bridge repair", "Clinic roof"]);
    expect((await list({ direction: "desc" })).items.map((r) => r.title)).toEqual([
      "Clinic roof",
      "Arts week",
      "Bridge repair",
    ]);
    // Pages on by the same order, the count on the first page alone.
    const first = await list({
      sort: "attribute",
      sort_attribute: `attribute:${attribute.amount}`,
      limit: 2,
    });
    expect(first.total).toBe(3);
    const second = await list({
      sort: "attribute",
      sort_attribute: `attribute:${attribute.amount}`,
      limit: 2,
      cursor: first.next_cursor,
    });
    expect(titles(second)).toEqual(["Clinic roof"]);
    expect(second.total).toBeNull();
    expect((await list({ q: "r" })).total).toBe(3);
    expect((await list({ q: "roof" })).total).toBe(1);
  });

  it("keeps a reader's own display of all of an object's records, checked as the list's", async () => {
    const key = `records:${objectId}`;
    const saved = await h.run<{ view_key: string; display: Record<string, unknown> }>(
      "set-view-preference",
      "reviewer",
      {
        project_id: h.organization.projectId,
        view_key: key,
        display: {
          sort: "attribute",
          sort_attribute: `attribute:${attribute.amount}`,
          direction: "desc",
          columns: [`attribute:${attribute.code}`],
        },
      },
    );
    expect(saved.view_key).toBe(key);
    await expect(
      h.run("set-view-preference", "reviewer", {
        project_id: h.organization.projectId,
        view_key: key,
        display: { group: "process" },
      }),
    ).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message === "A list of records has no grouping.",
    );
    await expect(
      h.run("set-view-preference", "reviewer", {
        project_id: h.organization.projectId,
        view_key: `records:${h.organization.projectId}`,
        display: {},
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
  });

  it("refuses an order by an Attribute of several values or of another object", async () => {
    const refusedAt = (message: string) => (e: unknown) =>
      isServiceError(e, "invalid") &&
      e.message === message &&
      (e.details.issues as { path: string[] }[]).some((i) => i.path.join(".") === "sort_attribute");
    const orderBy = (id: string | undefined) =>
      list({ sort: "attribute", sort_attribute: `attribute:${id}` });
    for (const [name, type, config] of [
      ["Emails", "email", { is_multi_value: true }],
      ["Topics", "multi_select", { config: { options: [{ id: "roads", label: "Roads" }] } }],
    ] as const) {
      const many = await h.run<{ id: string }>("create-attribute", "admin", {
        object_id: objectId,
        name,
        slug: name.toLowerCase(),
        type,
        ...config,
      });
      await expect(orderBy(many.id)).rejects.toSatisfy(
        refusedAt(`${name} holds several values, so the list cannot order by it.`),
      );
    }
    // The Party Object's own name, and an id no Attribute has, are not this list's.
    const partyAttributes = await h.run<{ items: { id: string; slug: string }[] }>(
      "list-attribute-definitions",
      "admin",
      { object_id: h.organization.partyObjectId },
    );
    const partyName = partyAttributes.items.find((a) => a.slug === "name")?.id;
    expect(partyName).toBeDefined();
    for (const id of [partyName, randomUUID()])
      await expect(orderBy(id)).rejects.toSatisfy(refusedAt("That attribute was not found."));
  });

  it("links a reference the reader can see to the record it names, beside the rows and in the history", async () => {
    const read = await h.run<{
      items: Row[];
      links: {
        record_id: string;
        slug: string;
        reference: { record_id: string; object_slug: string };
      }[];
    }>("get-records-by-ids", "reviewer", { ids: [ids["Bridge repair"]] });
    expect(read.items[0]?.facts.find((f) => f.slug === "party")?.text).toBe("Zephyr Trust");
    expect(read.links).toEqual([
      {
        record_id: ids["Bridge repair"],
        slug: "party",
        reference: { record_id: parties["Zephyr Trust"], object_slug: "party" },
      },
    ]);
    const listed = await list();
    expect((listed as unknown as { links: unknown[] }).links).toHaveLength(2);
    const history = await h.run<{
      items: { attribute: string; reference: { record_id: string } | null }[];
    }>("get-record-history", "reviewer", { record_id: ids["Bridge repair"] });
    expect(history.items.find((v) => v.attribute === "party")?.reference?.record_id).toBe(
      parties["Zephyr Trust"],
    );
    expect(history.items.find((v) => v.attribute === "code")?.reference).toBeNull();
  });

  it("finds records by name across the project's objects and the organization's", async () => {
    const found = await h.run<{ items: { title: string; object_slug: string }[] }>(
      "search-records",
      "reviewer",
      { project_id: h.organization.projectId, q: "e" },
    );
    // Across the project's object and the organization's Party, then by name.
    expect(found.items.map((r) => [r.title, r.object_slug])).toEqual([
      ["Alder Fund", "party"],
      ["Arts week", "grant"],
      ["Bridge repair", "grant"],
      ["Zephyr Trust", "party"],
    ]);
    // The name itself first, then names that start with it, then the rest.
    const ranked = await h.run<{ items: { title: string }[] }>("search-records", "reviewer", {
      project_id: h.organization.projectId,
      q: "ARTS WEEK",
    });
    expect(ranked.items.map((r) => r.title)).toEqual(["Arts week"]);
    const party = await h.run<{ items: { title: string; object_slug: string }[] }>(
      "search-records",
      "reviewer",
      { project_id: h.organization.projectId, q: "alder", limit: 1 },
    );
    expect(party.items).toEqual([
      expect.objectContaining({ title: "Alder Fund", object_slug: "party" }),
    ]);
  });

  it("finds records in every open project the reader reads with no project named, and counts them all (RL-10)", async () => {
    const other = await h.run<{ id: string }>("create-project", "admin", {
      name: "Elsewhere",
      slug: `elsewhere-${randomUUID().slice(0, 8)}`,
    });
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: other.id,
      name: "Site",
      plural_name: "Sites",
      slug: "site",
    });
    await h.run("create-attribute", "admin", {
      object_id: object.id,
      name: "Title",
      slug: "title",
      type: "text",
    });
    await h.run("create-record", "admin", { object_id: object.id, values: { title: "Elm site" } });
    type Found = { items: { title: string; project_id: string | null }[]; total: number };
    const everywhere = await h.run<Found>("search-records", "admin", { q: "e", limit: 2 });
    expect(everywhere.items.length).toBe(2);
    expect(everywhere.total).toBe(5);
    const all = await h.run<Found>("search-records", "admin", { q: "e", limit: 50 });
    expect(all.items.find((r) => r.title === "Elm site")?.project_id).toBe(other.id);
    expect(all.items.find((r) => r.title === "Alder Fund")?.project_id).toBeNull();
    // A reader of the first project alone finds none of the other's.
    const reviewer = await h.run<Found>("search-records", "reviewer", { q: "e", limit: 50 });
    expect(reviewer.items.map((r) => r.title)).not.toContain("Elm site");
    expect(reviewer.total).toBe(4);
    // Nor in an archived project.
    await h.run("archive-project", "admin", { project_id: other.id });
    expect((await h.run<Found>("search-records", "admin", { q: "elm" })).total).toBe(0);
  });

  it("names each record by the attribute chosen, refuses one that cannot name, and goes back to the rule", async () => {
    const chosen = await h.run<{ title_attribute_id: string | null }>("update-object", "admin", {
      object_id: objectId,
      title_attribute_id: attribute.code,
    });
    expect(chosen.title_attribute_id).toBe(attribute.code);
    expect(titles(await list())).toEqual(["B-2", "A-9", "C-1"]);
    for (const wrong of [attribute.amount, attribute.tier])
      await expect(
        h.run("update-object", "admin", { object_id: objectId, title_attribute_id: wrong }),
      ).rejects.toSatisfy(
        (e) =>
          isServiceError(e, "invalid") &&
          e.message === "Only a text or a record attribute of one value can name each record.",
      );
    await expect(
      h.run("update-object", "requester", {
        object_id: objectId,
        title_attribute_id: attribute.title,
      }),
    ).rejects.toSatisfy(isNotPermitted);
    // A reference names a record by the name of the record it names.
    await h.run("update-object", "admin", {
      object_id: objectId,
      title_attribute_id: attribute.party,
    });
    expect(titles(await list())).toEqual(["Zephyr Trust", "Alder Fund", null]);
    // Archived, it names nothing, and the object goes back to the rule.
    await h.run("archive-attribute", "admin", { attribute_id: attribute.party });
    const object = (
      await h.run<{ items: { id: string; title_attribute_id: string | null }[] }>(
        "list-objects",
        "reviewer",
        { project_id: h.organization.projectId },
      )
    ).items.find((o) => o.id === objectId);
    expect(object?.title_attribute_id).toBeNull();
    expect(titles(await list())).toEqual(["Bridge repair", "Arts week", "Clinic roof"]);
  });

  it("records who changed the naming attribute, retitles each case in a job, and reads titles as named then", async () => {
    const purchase = await h.installPurchaseRequest();
    const started = await h.submittedPurchase({ vendor: "Northwind", item: "Laptops" });
    const titleOf = async (asOf?: string) =>
      asOf
        ? (
            await h.run<{ title: string }>("get-case", "reviewer", {
              project_id: purchase.projectId,
              case_id: started.id,
              as_of: asOf,
            })
          ).title
        : (
            await h.run<{ items: { id: string; title: string }[] }>("list-cases", "reviewer", {
              project_id: purchase.projectId,
            })
          ).items.find((c) => c.id === started.id)?.title;
    // The template names each request by its Item (OWN-4); the administrator names them by Vendor.
    expect(await titleOf()).toBe("Laptops");
    const vendor = (
      await h.run<{ items: { id: string; slug: string }[] }>(
        "list-attribute-definitions",
        "admin",
        { object_id: purchase.objectId },
      )
    ).items.find((a) => a.slug === "vendor");
    h.clock.advance(60_000);
    const before = h.clock.now().toISOString();
    h.clock.advance(60_000);
    await h.run("update-object", "admin", {
      object_id: purchase.objectId,
      title_attribute_id: vendor?.id,
    });
    // The request answers before any case is retitled: each is a job under its own lock.
    expect(await titleOf()).toBe("Laptops");
    await h.drain();
    expect(await titleOf()).toBe("Northwind");
    // As of an instant before the change, the case is named as it was then.
    expect(await titleOf(before)).toBe("Laptops");
    expect(await titleOf(h.clock.now().toISOString())).toBe("Northwind");
    const logged = await h.sql("admin", (tx) =>
      rows<{ kind: string; actor_id: string; detail: Record<string, unknown> }>(
        tx,
        sql`SELECT kind, actor_id, detail FROM audit_events WHERE kind = 'object.naming_changed' ORDER BY occurred_at`,
      ),
    );
    expect(logged.at(-1)).toEqual({
      kind: "object.naming_changed",
      actor_id: h.people.admin.id,
      detail: expect.objectContaining({ from: "Item", to: "Vendor", why: "chosen" }),
    });
    await h.run("update-object", "admin", {
      object_id: purchase.objectId,
      title_attribute_id: null,
    });
    await h.drain();
    // No choice, the rule names it: the first text attribute that holds a value, Item.
    expect(await titleOf()).toBe("Laptops");
  });

  it("a re-check that titled a case with the earlier naming is corrected by the naming's own job", async () => {
    const purchase = await h.installPurchaseRequest();
    const started = await h.submittedPurchase({ vendor: "Racer" });
    const item = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: purchase.objectId,
      name: "Thing",
      slug: "thing",
      type: "text",
    });
    await h.run("update-record", "requester", {
      record_id: started.record_id,
      values: { thing: "Chairs" },
    });
    await h.drain();
    // A re-check writes the title from the naming it read; the naming changes while it runs.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stale = h.sql("admin", async (tx) => {
      await retitleCases(tx, started.record_id, sql`id = ${started.id}`);
      await held;
    });
    const change = h.run("update-object", "admin", {
      object_id: purchase.objectId,
      title_attribute_id: item.id,
    });
    // The change waits for the re-check holding the object's row, then commits after it.
    await untilWaiting(h, sql`wait_event_type = 'Lock'`);
    release();
    await Promise.all([stale, change]);
    await h.drain();
    const title = (
      await h.run<{ items: { id: string; title: string }[] }>("list-cases", "reviewer", {
        project_id: purchase.projectId,
      })
    ).items.find((c) => c.id === started.id)?.title;
    expect(title).toBe("Chairs");
  });

  it("shows each record's case and what a change re-checks, never what the reader cannot read", async () => {
    const purchase = await h.installPurchaseRequest();
    const mine = await h.submittedPurchase({ vendor: "Mine" });
    // A second case on the requester's record, which only its starter and readers of all cases see.
    await h.startPurchase({
      amount: "30000",
      item: "Mine",
      vendor: "Mine",
      by: "admin",
      recordId: mine.record_id,
    });
    const listed = (person: "requester" | "reviewer") =>
      h.run<Listed>("list-records", person, { object_id: purchase.objectId, cases: true });
    const own = (await listed("requester")).cases?.find((c) => c.record_id === mine.record_id);
    expect(own?.case.id).toBe(mine.id);
    expect(own?.more).toBe(0);
    expect(
      (await listed("reviewer")).cases?.find((c) => c.record_id === mine.record_id)?.more,
    ).toBe(1);
    const rechecks = async (person: "requester" | "reviewer") =>
      (
        await h.run<{ rechecks: { any: boolean; count: number | null } }>(
          "list-record-cases",
          person,
          { record_id: mine.record_id },
        )
      ).rechecks;
    // Both open cases are re-checked; the requester, who reads one, is told no number.
    expect(await rechecks("requester")).toEqual({ any: true, count: null });
    expect(await rechecks("reviewer")).toEqual({ any: true, count: 2 });
  });

  it("a records list's case is the case list's row, its unread comments, follow and open step", async () => {
    // The requester follows it; the administrator's comment is unread to them, and its open steps
    // wait on reviewers (quality web-19, 8).
    const purchase = await h.installPurchaseRequest();
    const started = await h.submittedPurchase({ vendor: "Row Co" });
    await h.run("follow-case", "requester", {
      project_id: purchase.projectId,
      case_id: started.id,
    });
    h.clock.advance(1000);
    await h.run("create-comment", "admin", { case_id: started.id, body: "Which rows?" });
    type CaseRow = {
      id: string;
      unread_comments: number;
      summary: { open_requirements: unknown[]; following: boolean };
    };
    const fromList = (
      await h.run<{ items: CaseRow[] }>("list-cases", "requester", {
        project_id: purchase.projectId,
        limit: 200,
      })
    ).items.find((c) => c.id === started.id);
    const fromRecords = (
      await h.run<{ cases: { record_id: string; case: CaseRow }[] }>("list-records", "requester", {
        object_id: purchase.objectId,
        cases: true,
      })
    ).cases.find((c) => c.record_id === started.record_id)?.case;
    expect(fromList).toMatchObject({ unread_comments: 1, summary: { following: true } });
    expect(fromList?.summary.open_requirements.length).toBeGreaterThan(0);
    expect(fromRecords).toEqual(fromList);
  });

  it("shows each record's latest open case, else its latest, and counts the rest it can read", async () => {
    const purchase = await h.installPurchaseRequest();
    const close = (caseId: string) =>
      h.run("close-case", "admin", {
        project_id: purchase.projectId,
        case_id: caseId,
        reason: "Bought elsewhere.",
      });
    // A Record with an ended case, an older open case of the requester's, and a newer open case
    // of the administrator's, which the requester cannot read.
    const ended = await h.startPurchase<{ case: { id: string; record_id: string } }>({
      amount: "100",
      vendor: "Shown Co",
    });
    const busy = ended.case.record_id;
    await close(ended.case.id);
    h.clock.advance(1000);
    const older = await h.startPurchase<{ case: { id: string } }>({
      amount: "100",
      vendor: "Shown Co",
      recordId: busy,
    });
    h.clock.advance(1000);
    const newer = await h.startPurchase<{ case: { id: string } }>({
      amount: "100",
      vendor: "Shown Co",
      by: "admin",
      recordId: busy,
    });
    // A Record whose cases have all ended: the latest shows.
    const first = await h.startPurchase<{ case: { id: string; record_id: string } }>({
      amount: "100",
      vendor: "Ended Co",
    });
    const done = first.case.record_id;
    h.clock.advance(1000);
    const last = await h.startPurchase<{ case: { id: string } }>({
      amount: "100",
      vendor: "Ended Co",
      recordId: done,
    });
    await close(first.case.id);
    await close(last.case.id);
    const shown = async (person: "requester" | "reviewer") =>
      Object.fromEntries(
        (
          await h.run<{ cases: { record_id: string; case: { id: string }; more: number }[] }>(
            "list-records",
            person,
            { object_id: purchase.objectId, cases: true },
          )
        ).cases
          .filter((c) => c.record_id === busy || c.record_id === done)
          .map((c) => [c.record_id, { id: c.case.id, more: c.more }]),
      );
    expect(await shown("reviewer")).toEqual({
      [busy]: { id: newer.case.id, more: 2 },
      [done]: { id: last.case.id, more: 1 },
    });
    expect(await shown("requester")).toEqual({
      [busy]: { id: older.case.id, more: 1 },
      [done]: { id: last.case.id, more: 1 },
    });
  });

  it("leaves out of search and links the records the reader cannot read", async () => {
    const parent = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: objectId,
      name: "Parent",
      slug: "parent",
      type: "record_reference",
      config: { object_id: objectId },
    });
    expect(parent.id).toBeTruthy();
    const theirs = await h.run<{ id: string }>("create-record", "admin", {
      object_id: objectId,
      values: { title: "Hidden harbour" },
    });
    const own = await h.run<{ id: string }>("create-record", "requester", {
      object_id: objectId,
      values: { title: "Harbour visible" },
    });
    const found = await h.run<{ items: { id: string }[] }>("search-records", "requester", {
      project_id: h.organization.projectId,
      q: "harbour",
    });
    expect(found.items.map((r) => r.id)).toEqual([own.id]);
    // The requester's record names one they cannot read: its value is text, with no link.
    await h.run("update-record", "admin", {
      record_id: own.id,
      values: { parent: { record_id: theirs.id } },
    });
    const linkOf = async (person: "requester" | "reviewer") =>
      (
        await h.run<{ links: { slug: string; reference: { record_id: string } }[] }>(
          "get-records-by-ids",
          person,
          { ids: [own.id] },
        )
      ).links.find((l) => l.slug === "parent");
    expect(await linkOf("requester")).toBeUndefined();
    expect((await linkOf("reviewer"))?.reference.record_id).toBe(theirs.id);
  });

  it("reads one attribute's history on the server, every value however many the record holds", async () => {
    const made = await h.run<{ id: string }>("create-record", "admin", {
      object_id: objectId,
      values: { title: "Busy", code: "Z-0" },
    });
    for (let n = 1; n <= 60; n++) {
      h.clock.advance(1_000);
      await h.run("update-record", "admin", { record_id: made.id, values: { amount: n } });
    }
    const page = await h.run<{ items: { attribute: string }[] }>("get-record-history", "reviewer", {
      record_id: made.id,
      limit: 50,
    });
    expect(page.items.some((v) => v.attribute === "code")).toBe(false);
    const codes = await h.run<{ items: { attribute: string; text: string }[] }>(
      "get-record-history",
      "reviewer",
      { record_id: made.id, attribute: "code", limit: 50 },
    );
    expect(codes.items.map((v) => [v.attribute, v.text])).toEqual([["code", "Z-0"]]);
  });

  it("refuses an undo whose value someone changed since, naming who", async () => {
    const made = await h.run<{ id: string; values: Record<string, unknown> }>(
      "create-record",
      "admin",
      { object_id: objectId, values: { title: "Undo me", code: "U-1" } },
    );
    const mine = await h.run<{ values: Record<string, unknown> }>("update-record", "admin", {
      record_id: made.id,
      values: { code: "U-2" },
    });
    await h.run("update-record", "reviewer", { record_id: made.id, values: { code: "U-3" } });
    await expect(
      h.run("update-record", "admin", {
        record_id: made.id,
        values: { code: "U-1" },
        expected: { code: mine.values.code },
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "conflict") &&
        e.message === "Rowan Reviewer changed Code since. This would replace their change.",
    );
    // Held as sent, the undo applies.
    const back = await h.run<{ values: Record<string, unknown> }>("update-record", "reviewer", {
      record_id: made.id,
      values: { code: "U-2" },
      expected: { code: "U-3" },
    });
    expect(back.values.code).toBe("U-2");
  });

  it("orders by the name each record shows, accents with their letter", async () => {
    await h.run("create-record", "admin", { object_id: objectId, values: { title: "Émile fund" } });
    const names = (
      await list({ sort: "attribute", sort_attribute: `attribute:${attribute.title}` })
    ).items.map((r) => r.title);
    const sorted = [...names].sort((a, b) =>
      (a ?? "\uffff").localeCompare(b ?? "\uffff", "und", { sensitivity: "base" }),
    );
    expect(names).toEqual(sorted);
    expect(names.indexOf("Émile fund")).toBeLessThan(names.indexOf("Hidden harbour"));
  });
});
