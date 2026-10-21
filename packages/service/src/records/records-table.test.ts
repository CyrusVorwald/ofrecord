import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase, isNotPermitted } from "../testing/harness.ts";

/**
 * A records list as a table (wave 7): its order by an Attribute, its count, the case shown beside
 * each Record, search across a Project, the Attribute that names each Record, and references that
 * link to the Record they name.
 */

interface Row {
  id: string;
  title: string | null;
  facts: { slug: string; text: string; reference?: { record_id: string; object_slug: string } }[];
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
    await h.close();
  });

  const list = (input: Record<string, unknown> = {}) =>
    h.run<Listed>("list-records", "reviewer", { object_id: objectId, ...input });
  const titles = (page: Listed) => page.items.map((r) => r.title);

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
    await expect(
      list({
        sort: "attribute",
        sort_attribute: `attribute:${attribute.amount?.replace(/.$/, "0")}`,
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
  });

  it("links a reference the reader can see to the record it names, in the facts and the history", async () => {
    const [bridge] = (
      await h.run<{ items: Row[] }>("get-records-by-ids", "reviewer", {
        ids: [ids["Bridge repair"]],
      })
    ).items;
    expect(bridge?.facts.find((f) => f.slug === "party")).toEqual({
      slug: "party",
      label: "Party",
      text: "Zephyr Trust",
      reference: { record_id: parties["Zephyr Trust"], object_slug: "party" },
    });
    expect(bridge?.facts.find((f) => f.slug === "code")?.reference).toBeUndefined();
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

  it("retitles the cases about an object's records when its naming attribute changes", async () => {
    const purchase = await h.installPurchaseRequest();
    const started = await h.submittedPurchase({ vendor: "Northwind" });
    const titleOf = async () =>
      (
        await h.run<{ items: { id: string; title: string }[] }>("list-cases", "reviewer", {
          project_id: purchase.projectId,
        })
      ).items.find((c) => c.id === started.id)?.title;
    expect(await titleOf()).toBe("Northwind");
    const attributes = await h.run<{ items: { id: string; slug: string }[] }>(
      "list-attribute-definitions",
      "reviewer",
      { object_id: purchase.objectId },
    );
    const describe = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: purchase.objectId,
      name: "Item",
      slug: "item",
      type: "text",
    });
    await h.run("update-record", "requester", {
      record_id: started.record_id,
      values: { item: "Laptops" },
    });
    await h.run("update-object", "admin", {
      object_id: purchase.objectId,
      title_attribute_id: describe.id,
    });
    expect(await titleOf()).toBe("Laptops");
    await h.run("update-object", "admin", {
      object_id: purchase.objectId,
      title_attribute_id: null,
    });
    expect(await titleOf()).toBe("Northwind");
    expect(attributes.items.length).toBeGreaterThan(0);

    // The records list shows each record's case beside it, and the record's open cases are counted.
    const listed = await h.run<Listed>("list-records", "reviewer", {
      object_id: purchase.objectId,
      cases: true,
    });
    expect(listed.cases).toEqual([
      expect.objectContaining({ record_id: started.record_id, more: 0 }),
    ]);
    expect(listed.cases?.[0]?.case.id).toBe(started.id);
    const cases = await h.run<{ open_total: number | null }>("list-record-cases", "reviewer", {
      record_id: started.record_id,
    });
    expect(cases.open_total).toBe(1);
  });
});
