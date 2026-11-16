import { formatInstant } from "@ofrecord/engine";
import { pdfTextOf } from "@ofrecord/ports/testing";
import { AuditBundle, type getAuditPackage } from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { eventsAfter } from "../events.ts";
import { ensureRole } from "../organization/writes.ts";
import { type BoundSession, rows } from "../session/index.ts";
import {
  packageFiles,
  packageOf,
  storedPackage,
  unresolvedIds,
  unsealed,
  uuidsIn,
} from "../testing/audit-scenario.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  isNotFound,
  type Person,
  untilWaiting,
} from "../testing/harness.ts";

type PackageRow = z.infer<typeof getAuditPackage.output>;

const MINUTE = 60_000;

/**
 * An Audit package over several Cases of one Project (docs/audit-package.md, Inputs; core depth
 * plan, C7b): named by id or by a `list-cases` filter, read Case by Case in id order, and read by
 * its requester and the holders of read_all only.
 */
describe.skipIf(!hasDatabase())("audit packages of several cases", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  /** Two of the requester's cases, in id order, the second started a minute after the first. */
  let mine: { id: string; number: number; started: Date; record_id: string }[];
  /** A case the Admin started, which the requester does not read. */
  let theirs: string;

  const ask = (input: Record<string, unknown>, person: Person = "requester") =>
    h.run<PackageRow>("generate-cases-audit-package", person, { project_id: projectId, ...input });
  const get = (id: string, person: Person = "requester") =>
    h.run<PackageRow>("get-audit-package", person, { project_id: projectId, audit_package_id: id });
  const text = (data: Uint8Array | undefined) => new TextDecoder().decode(data);

  beforeAll(async () => {
    h = await createHarness();
    const installed = await h.installPurchaseRequest();
    projectId = installed.projectId;
    processId = installed.processId;
    // The requester may generate a package but reads only their own cases.
    await h.sql("admin", (tx) =>
      ensureRole(
        tx,
        { organizationId: h.organization.organizationId, actorId: h.people.admin.id },
        "Package requester",
        ["project.read", "project.audit_package.generate"],
      ),
    );
    await h.grantRole("requester", "Package requester");
    await h.grantRole("approver", "Viewer");
    const started = [];
    for (const vendor of ["Northwind Traders", "Contoso"]) {
      const c = (await h.startPurchase({ amount: "300", vendor })).case;
      started.push({ ...c, started: new Date(c.started_at) });
      h.clock.advance(MINUTE);
    }
    mine = started.sort((a, b) => byCodeUnit(a.id, b.id));
    theirs = (await h.startPurchase({ amount: "300", vendor: "Fabrikam", by: "admin" })).case.id;
    h.clock.advance(MINUTE);
    await h.drain();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("packages two cases by id, read in id order, under a combined cover and index, with no raw id in its text", async () => {
    const asked = await ask({ case_ids: [mine[1]?.id, mine[0]?.id] });
    expect(asked).toMatchObject({ case_id: null, status: "queued" });
    await h.drain();
    const ready = await get(asked.id);
    const [project] = await h.sql("admin", (tx) =>
      rows<{ slug: string }>(tx, sql`SELECT slug FROM projects WHERE id = ${projectId}`),
    );
    const stamp = new Date(ready.as_of).toISOString().slice(0, 19).replace("T", "-");
    expect(ready).toMatchObject({
      status: "ready",
      file: { original_name: `project-${project?.slug}-audit-${stamp.replaceAll(":", "")}.zip` },
    });
    const files = await packageFiles(h, ready.file_id);
    const bundle = AuditBundle.parse(JSON.parse(text(files.get("package.json"))));
    const ids = mine.map((c) => c.id);
    expect(bundle.cases.map((c) => c.id)).toEqual(ids);
    expect(bundle.filter).toEqual({ case_ids: ids, list_cases: null, tree: null, chosen_at: null });
    const placed = await h.sql("admin", (tx) =>
      rows<{ case_id: string; position: number }>(
        tx,
        sql`SELECT case_id, position FROM audit_package_cases WHERE audit_package_id = ${asked.id} ORDER BY position`,
      ),
    );
    expect(placed).toEqual(ids.map((case_id, position) => ({ case_id, position })));
    expect(unresolvedIds(bundle)).toEqual([]);
    expect(text(files.get("csv/cases.csv")).trim().split("\r\n")).toHaveLength(3);

    const html = h.ports.staticPdf.lastHtml ?? "";
    // Only each Case's id and its Decisions' ids, each beside what it names, reach the document.
    const printed = new Set(bundle.cases.flatMap((c) => [c.id, ...c.decisions.map((d) => d.id)]));
    const others = (t: string) => uuidsIn(t).filter((id) => !printed.has(id));
    expect(others(html)).toEqual([]);
    const pdf = (await pdfTextOf(files.get("package.pdf") as Uint8Array)).join(" ");
    expect(others(pdf)).toEqual([]);
    for (const c of bundle.cases) expect(html).toContain(`Case id ${c.id}`);
    const [first, second] = mine;
    expect(html).toContain(`<title>Audit package, ${bundle.project.name}, 2 cases</title>`);
    expect(html).toContain("<dt>Chosen</dt><dd>By case number</dd>");
    expect(html).toContain("<h2>Index</h2>");
    // Each case's sections in id order, each heading led by its number, and Integrity once.
    const headings = [...html.matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(headings.slice(0, 3)).toEqual([
      "Index",
      `Case ${first?.number} · 2. Summary`,
      `Case ${first?.number} · 3. Timeline`,
    ]);
    expect(headings.indexOf(`Case ${second?.number} · 2. Summary`)).toBeGreaterThan(
      headings.indexOf(`Case ${first?.number} · 10. Shares and comments`),
    );
    expect(headings.at(-1)).toBe("12. Integrity");
    expect(headings.filter((t) => t?.endsWith("Integrity"))).toHaveLength(1);
  });

  it("resolves a filter when asked, and records each term with what it names", async () => {
    const asked = await ask({ filter: { process_id: processId, final_state: "active" } }, "admin");
    await h.drain();
    const files = await packageFiles(h, (await get(asked.id, "admin")).file_id);
    const bundle = AuditBundle.parse(JSON.parse(text(files.get("package.json"))));
    expect(bundle.filter.list_cases).toEqual([
      { field: "process_id", value: processId, text: "Process is Purchase request" },
      { field: "final_state", value: "active", text: "State is Active" },
    ]);
    expect(unresolvedIds(bundle)).toEqual([]);
    expect(h.ports.staticPdf.lastHtml).toContain("Process is Purchase request<br>State is Active");
    // The filter was judged when the package was asked for, and the package says when.
    expect(bundle.filter.chosen_at).toBe(new Date(asked.created_at).toISOString());
    expect(h.ports.staticPdf.lastHtml).toContain("<dt>Chosen at</dt>");

    expect((await failure(ask({ filter: { final_state: "rejected" } }, "admin"))).message).toBe(
      "No cases match this filter.",
    );
    for (const wrong of [{ case_ids: [theirs], filter: { final_state: "active" } }, {}])
      expect((await failure(ask(wrong, "admin"))).details.issues).toEqual([
        { path: [], code: "invalid_value", message: "Name the cases or a filter, not both." },
      ]);
  });

  it("judges a relative date in a filter at the instant the package is asked for, whenever it is made", async () => {
    const asked = await ask(
      { filter: { filter: { field: "started", op: "after", value: "-P30D" } } },
      "admin",
    );
    const day = new Date(h.clock.now().getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
    // Made three days later, the package still holds the Cases chosen when it was asked for.
    h.clock.advance(3 * 86_400_000);
    await h.drain();
    const bundle = AuditBundle.parse(
      JSON.parse(
        text((await packageFiles(h, (await get(asked.id, "admin")).file_id)).get("package.json")),
      ),
    );
    expect(bundle.cases.length).toBeGreaterThan(0);
    expect(bundle.filter.chosen_at).toBe(new Date(asked.created_at).toISOString());
    const words = new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).format(new Date(`${day}T00:00:00Z`));
    expect(bundle.filter.list_cases).toEqual([]);
    expect(bundle.filter.tree?.text).toBe(`Started after 30 days ago · ${words}`);
  });

  it("records the tree that chose the cases as a tree, its attributes by id, with its sentence (quality B-10)", async () => {
    const tree = {
      and: [
        { field: "attribute:amount", op: "more_than", value: 100 },
        { field: "started", op: "after", value: "-P30D" },
      ],
    };
    const asked = await ask({ filter: { final_state: "active", filter: tree } }, "admin");
    await h.drain();
    const files = await packageFiles(h, (await get(asked.id, "admin")).file_id);
    const bundle = AuditBundle.parse(JSON.parse(text(files.get("package.json"))));
    const [amount] = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM attributes WHERE slug = 'amount' AND project_id = ${projectId}`,
      ),
    );
    expect(bundle.filter.list_cases).toEqual([
      { field: "final_state", value: "active", text: "State is Active" },
    ]);
    expect(bundle.filter.tree?.filter).toEqual({
      and: [{ ...tree.and[0], field: `attribute:${amount?.id}` }, tree.and[1]],
    });
    expect(bundle.filter.tree?.text).toMatch(/^Amount more than 100 and Started after 30 days ago/);
    expect(bundle.filter.tree?.me).toBeNull();
    expect(unresolvedIds(bundle)).toEqual([]);
    expect(h.ports.staticPdf.lastHtml).toContain(`State is Active<br>${bundle.filter.tree?.text}`);
  });

  it('keeps the tree\'s "me" as typed and records who it was, whom its sentence names (owner, PR 6 review)', async () => {
    const admin = h.people.admin;
    const tree = {
      or: [
        { field: "started_by", op: "any_of", value: ["me", admin.id] },
        { field: "started", op: "after", value: "-P30D" },
      ],
    };
    const asked = await ask({ filter: { filter: tree } }, "admin");
    await h.drain();
    const files = await packageFiles(h, (await get(asked.id, "admin")).file_id);
    const bundle = AuditBundle.parse(JSON.parse(text(files.get("package.json"))));
    expect(bundle.filter.tree?.filter).toEqual(tree);
    expect(bundle.filter.tree?.me).toEqual({ id: admin.id, name: admin.displayName });
    expect(bundle.filter.tree?.text).toMatch(new RegExp(`^Started by is ${admin.displayName} or `));
    expect(bundle.filter.tree?.text).not.toMatch(/\bme\b/);
    expect(bundle.filter.tree?.text?.split(admin.displayName)).toHaveLength(2);
    expect(JSON.parse(text(files.get("manifest.json"))).generated_by.actor_id).toBe(admin.id);
    expect(unresolvedIds(bundle)).toEqual([]);
    expect(h.ports.staticPdf.lastHtml).toContain(bundle.filter.tree?.text);

    // Following is the requester's own, so a tree that follows names them too.
    const following = await ask(
      { filter: { filter: { or: [{ field: "following", op: "is", value: true }, tree.or[1]] } } },
      "admin",
    );
    await h.drain();
    const followed = AuditBundle.parse(
      JSON.parse(
        text(
          (await packageFiles(h, (await get(following.id, "admin")).file_id)).get("package.json"),
        ),
      ),
    );
    expect(followed.filter.tree?.me).toEqual({ id: admin.id, name: admin.displayName });
    expect(followed.filter.tree?.text).toMatch(new RegExp(`^Followed by ${admin.displayName} or `));
  });

  it("gives one case asked for by id on either path the same package", async () => {
    const at = { as_of: new Date(h.clock.now()).toISOString() };
    const one = await h.run<PackageRow>("generate-audit-package", "requester", {
      project_id: projectId,
      case_id: mine[0]?.id,
      ...at,
    });
    const several = await ask({ case_ids: [mine[0]?.id], ...at });
    await h.drain();
    const [a, b] = [await get(one.id), await get(several.id)];
    expect(b).toMatchObject({ case_id: mine[0]?.id, package_hash: a.package_hash });
    expect(unsealed(await storedPackage(h, b.file_id))).toEqual(
      unsealed(await storedPackage(h, a.file_id)),
    );
  });

  it("names a filter's record by its object, and prints the filter on a one-case cover", async () => {
    const recordId = mine[0]?.record_id;
    const asked = await ask({ filter: { party_record_id: recordId } });
    expect(asked.case_id).toBe(mine[0]?.id);
    await h.drain();
    const files = await packageFiles(h, (await get(asked.id)).file_id);
    const bundle = AuditBundle.parse(JSON.parse(text(files.get("package.json"))));
    const [object] = await h.sql("admin", (tx) =>
      rows<{ name: string }>(
        tx,
        sql`SELECT o.name FROM records r JOIN objects o ON o.id = r.object_id WHERE r.id = ${recordId}`,
      ),
    );
    expect(object?.name).toBeDefined();
    const term = `Party is ${bundle.cases[0]?.record.display_name}`;
    expect(bundle.filter.list_cases).toEqual([
      { field: "party_record_id", value: recordId, text: term },
    ]);
    expect(h.ports.staticPdf.lastHtml).toContain(`<dt>Chosen</dt><dd>${term}</dd>`);
  });

  it("a requester without read_all reads their own package and no other", async () => {
    const own = await ask({ case_ids: mine.map((c) => c.id) });
    const admins = await ask({ case_ids: mine.map((c) => c.id) }, "admin");
    await h.drain();
    expect((await get(own.id)).status).toBe("ready");
    // A package of several is read by its requester and holders of read_all, not by the readers of its cases.
    await expect(get(admins.id)).rejects.toSatisfy(isNotFound);
    expect((await get(admins.id, "approver")).status).toBe("ready");
    expect((await get(own.id, "approver")).status).toBe("ready");
    const listed = await h.run<{ items: PackageRow[] }>("list-audit-packages", "requester", {
      project_id: projectId,
      limit: 200,
    });
    expect(listed.items.map((p) => p.id)).toContain(own.id);
    expect(listed.items.map((p) => p.id)).not.toContain(admins.id);
  });

  it("refuses a named case the requester cannot read as not found", async () => {
    await expect(ask({ case_ids: [mine[0]?.id, theirs] })).rejects.toSatisfy(isNotFound);
  });

  it("refuses an as_of before a named case started, naming it", async () => {
    const [first, second] = mine.toSorted((a, b) => a.started.getTime() - b.started.getTime());
    const between = new Date((first?.started.getTime() ?? 0) + 1000);
    expect(
      (await failure(ask({ case_ids: mine.map((c) => c.id), as_of: between.toISOString() })))
        .message,
    ).toBe(
      `Choose a time after Case ${second?.number} started on ${formatInstant(second?.started as Date)}.`,
    );
  });

  it("reads each case in its own transaction, so a case read earlier is not locked while a later one waits", async () => {
    const [first, second] = mine;
    // Asked before the writer takes its lock, since the request reads the cases.
    const asked = await ask({ case_ids: mine.map((c) => c.id) }, "admin");
    const held = Promise.withResolvers<void>();
    const isLocked = Promise.withResolvers<void>();
    // A writer holds the later case, so the job waits on it after reading the earlier one.
    const holding = h.sql("admin", async (tx) => {
      await tx.execute(sql`SELECT 1 FROM cases WHERE id = ${second?.id} FOR UPDATE`);
      isLocked.resolve();
      await held.promise;
    });
    await isLocked.promise;
    const job = h.drain();
    await untilWaiting(h, sql`wait_event_type = 'Lock'`);
    const earlier = await h
      .sql("admin", (tx) =>
        tx.execute(sql`SELECT 1 FROM cases WHERE id = ${first?.id} FOR UPDATE NOWAIT`),
      )
      .then(
        () => "free",
        (e: unknown) => String((e as { cause?: { code?: string } }).cause?.code ?? e),
      );
    held.resolve();
    await Promise.all([holding, job]);
    expect(earlier).toBe("free");
    expect((await get(asked.id, "admin")).status).toBe("ready");
  });

  it("lists in each case's Actors the names that case's decisions recorded", async () => {
    const before = await h.purchaseToApproval();
    const restore = await h.updateActor(h.people.reviewer.id, { display_name: "Rowan Reed" });
    const after = await h.purchaseToApproval();
    await ask({ case_ids: [before.case.id, after.case.id] });
    await h.drain();
    const html = h.ports.staticPdf.lastHtml ?? "";
    const actorsOf = (number: number) =>
      html.match(new RegExp(`<h2>Case ${number} · 7\\. Actors</h2>[\\s\\S]*?</section>`))?.[0];
    expect(actorsOf(before.case.number)).toContain(
      "<tr><td>Rowan Reed</td><td>Rowan Reviewer</td>",
    );
    expect(actorsOf(after.case.number)).toContain("<tr><td>Rowan Reed</td><td>Same</td>");
    await restore();
  });

  it("shows a package of several's events to its readers only", async () => {
    const ids = mine.map((c) => c.id);
    const ready = await ask({ case_ids: ids });
    await h.drain();
    const failing = await ask({ case_ids: ids });
    await h.revokeGrants("requester", { role: "Package requester" });
    await h.drain();
    await h.grantRole("requester", "Package requester");
    // A Member of the Project who reads none of its cases.
    const member = await h.addMember("sam", "Sam Sample", "Package requester");
    const eventsOf = async ({ session }: { session: BoundSession }) =>
      (await eventsAfter(h.db, session, null))
        .filter((e) => [ready.id, failing.id].includes(e.message.subject_id))
        .map((e) => e.message.type);
    expect(await eventsOf(h.caller("requester"))).toEqual([
      "audit_package.generated",
      "audit_package.failed",
    ]);
    expect(await eventsOf(member)).toEqual([]);
  });

  // Last, since it adds a hundred cases.
  it("refuses a filter that matches more than 100 cases", async () => {
    await h.sql("admin", async (tx) => {
      // Every column but the generated ones, which the database writes itself.
      const columns = (
        await rows<{ column_name: string }>(
          tx,
          sql`SELECT column_name FROM information_schema.columns
               WHERE table_name = 'cases' AND is_generated = 'NEVER' ORDER BY ordinal_position`,
        )
      ).map((c) => `"${c.column_name}"`);
      const list = sql.raw(columns.join(", "));
      const from = sql.raw(columns.map((c) => `r.${c}`).join(", "));
      await tx.execute(
        sql`INSERT INTO cases (${list}) SELECT ${from}
              FROM cases c, generate_series(1, 101) g,
                   jsonb_populate_record(NULL::cases, to_jsonb(c) || jsonb_build_object('id', gen_random_uuid(), 'number', 1000 + g)) r
             WHERE c.id = ${theirs}`,
      );
    });
    expect((await failure(ask({ filter: { process_id: processId } }, "admin"))).message).toBe(
      "A package covers at most 100 cases. Narrow the filter.",
    );
  });

  it("words each flat term as the case list does, whose follows included and a start day on or after", async () => {
    // Quality K-3 and K-18: one wording for the list and the package, and Following says whose.
    const from = new Date(mine[0]?.started.getTime() ?? 0);
    const { files } = await packageOf(h, "generate-cases-audit-package", "requester", {
      project_id: projectId,
      ...{
        filter: { following: true, overdue: false, started_from: from.toISOString() },
      },
    });
    const bundle = AuditBundle.parse(JSON.parse(text(files.get("package.json"))));
    expect(bundle.filter.list_cases?.map((t) => t.text)).toEqual([
      "Overdue is no",
      `Followed by ${h.people.requester.displayName}`,
      `Started on or after ${formatInstant(from)}`,
    ]);
  });

  it("names a Stage the Process has since removed by the version that had it", async () => {
    // Quality K-3: the package's own namer read only the current version and printed the raw id.
    await h.reviseProcess((definition) => ({
      ...definition,
      stages: definition.stages?.filter((st) => st.id !== "review"),
    }));
    const { files } = await packageOf(h, "generate-cases-audit-package", "requester", {
      project_id: projectId,
      ...{ filter: { stage_id: "review" } },
    });
    const bundle = AuditBundle.parse(JSON.parse(text(files.get("package.json"))));
    expect(bundle.filter.list_cases?.map((t) => t.text)).toEqual(["Stage is Review"]);
  });
});
