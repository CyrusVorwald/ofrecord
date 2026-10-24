import { uuidv7 } from "@ofrecord/db/ids";
import { MAX_EXPORT_BYTES } from "@ofrecord/schemas/contracts/exports";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EffectivePermissions } from "../permissions.ts";
import { rows } from "../session/index.ts";
import { readZip } from "../testing/audit-scenario.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotFound,
  isNotPermitted,
  refusedWith,
} from "../testing/harness.ts";
import { assembleZip } from "./assemble.ts";
import { organizationFiles } from "./contents.ts";
import { exportLimits } from "./limits.ts";

type Export = {
  id: string;
  kind: string;
  status: string;
  counts: Record<string, number>;
  left_out: { what: string; why: string }[];
  sha256: string | null;
  size_bytes: number | null;
  expires_at: string | null;
  failure_reason: string | null;
  requested_by_actor_id: string;
};

const DAY = 24 * 60 * 60 * 1000;
const PRIVATE_WORDS = "words no export may carry 7f3a";

/**
 * The organization export (wave 7, SET-X6; DECISIONS.md, the organization export): asked for and
 * recorded before anything is read, every project its requester reads whole as audit packages made
 * under their session, assembled in the background into one ZIP whose manifest names every file
 * with its SHA-256, emailed when ready, downloaded by its requester alone, and removed after 7 days.
 */
describe.skipIf(!hasDatabase())("organization export", () => {
  let h: Harness;
  let financeId: string;

  const get = (id: string, person: "admin" | "reviewer" = "admin") =>
    h.run<Export>("get-export", person, { export_id: id });
  const fileOf = async (id: string) => {
    const [found] = await h.sql("system", (tx) =>
      rows<{ storage_key: string }>(
        tx,
        sql`SELECT f.storage_key FROM exports x JOIN files f ON f.id = x.file_id WHERE x.id = ${id}`,
      ),
    );
    return found?.storage_key ?? "";
  };
  const bytesOf = async (id: string) => {
    const stored = h.ports.storage.objects.get(await fileOf(id));
    if (!stored) throw new Error("The export is not in storage.");
    return stored.bytes;
  };
  const text = (data: Uint8Array | undefined) => new TextDecoder().decode(data);

  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    const started = await h.startPurchase({ amount: "300", vendor: "Northwind Traders" });
    await h.startPurchase({ amount: "900", vendor: "Contoso" });
    // Someone's unsent words, which no export holds.
    await h.run("save-unsent-text", "requester", {
      place: "comment",
      case_id: started.case.id,
      body: PRIVATE_WORDS,
    });
    financeId = (await h.run<{ id: string }>("create-project", "admin", { name: "Finance office" }))
      .id;
    // An exporter who reads Purchasing whole but not Finance office.
    const roleId = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO roles (id, organization_id, name, permissions, created_by_actor_id)
            VALUES (${roleId}, ${h.organization.organizationId}, 'Exporter',
                    ARRAY['org.manage', 'org.audit.read']::text[], ${h.people.admin.id})`,
      ),
    );
    await h.grantRole("reviewer", "Exporter", null);
    await h.grantRole("reviewer", "Viewer");
    await h.drain();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("records the request, makes each project's packages, waits for them, and assembles one ZIP", async () => {
    const asked = await h.run<Export>("export-organization", "admin", {
      include_file_content: true,
    });
    expect(asked).toMatchObject({ kind: "organization", status: "building", left_out: [] });
    expect(await h.auditDetails("organization.exported", asked.id)).toEqual([
      { export_id: asked.id, include_file_content: true },
    ]);
    // One at a time.
    await expect(h.run("export-organization", "admin", {})).rejects.toSatisfy(
      refusedWith("export-in-progress"),
    );
    const packages = await h.sql("admin", (tx) =>
      rows<{ status: string; created_by_actor_id: string }>(
        tx,
        sql`SELECT status, created_by_actor_id FROM audit_packages WHERE export_id = ${asked.id}`,
      ),
    );
    // Purchasing's two cases in one package, made as the requester; Finance office has none.
    expect(packages).toEqual([{ status: "queued", created_by_actor_id: h.people.admin.id }]);
    await h.drain();
    const ready = await get(asked.id);
    expect(ready).toMatchObject({ status: "ready", counts: { packages: 1, cases: 2 } });
    expect(new Date(ready.expires_at ?? 0).getTime() - h.clock.now().getTime()).toBeGreaterThan(
      6 * DAY,
    );
    const zip = await bytesOf(asked.id);
    expect(ready.size_bytes).toBe(zip.byteLength);
    const entries = readZip(zip);
    const paths = entries.map((e) => e.path);
    expect(paths[0]).toBe("manifest.json");
    expect(paths.slice(1)).toEqual([...paths.slice(1)].sort());
    expect(paths).toEqual(
      expect.arrayContaining([
        "organization.json",
        "members.csv",
        "roles.csv",
        "role-grants.csv",
        "projects.csv",
        "definitions/processes.json",
        "records.json",
        "imports.json",
        "audit-log.csv",
        "legal-holds.json",
        "packages/purchasing/cases-1-2.zip",
      ]),
    );
    const manifest = JSON.parse(text(entries[0]?.data)) as {
      export_id: string;
      files: { path: string; sha256: string }[];
      packages: { package_hash: string; case_numbers: number[] }[];
      never_exported: unknown[];
    };
    expect(manifest.export_id).toBe(asked.id);
    expect(manifest.files.map((f) => f.path)).toEqual(paths.slice(1));
    expect(manifest.packages).toEqual([
      expect.objectContaining({ case_numbers: [1, 2], package_hash: expect.any(String) }),
    ]);
    expect(manifest.never_exported.length).toBeGreaterThan(0);
    // Nothing anyone typed and has not sent, in any file, the packages' own files included.
    const nested = entries.flatMap((e) => (e.path.endsWith(".zip") ? readZip(e.data) : [e]));
    expect(nested.length).toBeGreaterThan(entries.length);
    expect(nested.some((e) => e.path === "package.json")).toBe(true);
    expect(nested.every((e) => !text(e.data).includes(PRIVATE_WORDS))).toBe(true);
    // The emailed link opens the exports page through sign-in, never the file.
    const [mail] = await h
      .mailTo("admin")
      .then((all) => all.filter((m) => m.subject.endsWith("is ready")));
    expect(mail?.text).toContain("return_to=%2Fsettings%2Fexports");
  });

  it("leaves out a project its requester may not read whole, and the records with it", async () => {
    const asked = await h.run<Export>("export-organization", "reviewer", {});
    expect(asked.left_out).toEqual([
      expect.objectContaining({ what: "The cases of Finance office" }),
    ]);
    await h.drain();
    const ready = await get(asked.id, "reviewer");
    expect(ready.status).toBe("ready");
    expect(ready.left_out.map((l) => l.what)).toEqual([
      "The cases of Finance office",
      "Records",
      "Legal holds",
    ]);
    const paths = readZip(await bytesOf(asked.id)).map((e) => e.path);
    expect(paths).not.toContain("records.json");
    expect(paths).not.toContain("legal-holds.json");
    expect(financeId).toBeTruthy();
  });

  it("is downloaded by its requester alone, each download recorded, until it expires", async () => {
    const list = await h.run<{ items: Export[] }>("list-exports", "admin", {});
    // Newest first: the reviewer's, then the admin's.
    expect(list.items.map((e) => e.requested_by_actor_id)).toEqual([
      h.people.reviewer.id,
      h.people.admin.id,
    ]);
    const mine = list.items[1];
    if (!mine) throw new Error("no ready export");
    const link = await h.run<{ download_url: string }>("download-export", "admin", {
      export_id: mine.id,
    });
    expect(link.download_url).toBeTruthy();
    expect(await h.auditDetails("export.downloaded", mine.id)).toHaveLength(1);
    await expect(h.run("download-export", "reviewer", { export_id: mine.id })).rejects.toSatisfy(
      isNotFound,
    );
    await expect(h.run("list-exports", "requester", {})).rejects.toSatisfy(isNotPermitted);
    const key = await fileOf(mine.id);
    // A delete that fails leaves the export ready, and the expiry tries again.
    const storage = h.ports.storage;
    const remove = storage.delete;
    storage.delete = async () => {
      throw new Error("Storage is away.");
    };
    h.clock.advance(8 * DAY);
    await h.drain();
    expect((await get(mine.id)).status).toBe("ready");
    expect(storage.objects.has(key)).toBe(true);
    storage.delete = remove;
    h.clock.advance(2 * 60 * 60 * 1000);
    await h.drain();
    expect((await get(mine.id)).status).toBe("expired");
    expect(h.ports.storage.objects.has(key)).toBe(false);
    expect(await h.auditDetails("export.expired", mine.id)).toHaveLength(1);
    await expect(h.run("download-export", "admin", { export_id: mine.id })).rejects.toSatisfy(
      refusedWith("export-not-ready"),
    );
  });

  it("gives the same bytes for the same records at the same instant, whatever came after it", async () => {
    // The instant by the database's clock, which stamps each row as it is made.
    const [{ at }] = (await h.sql("system", (tx) =>
      rows<{ at: Date }>(tx, sql`SELECT clock_timestamp() AS at`),
    )) as [{ at: Date }];
    const asOf = new Date(at);
    // A project made after the instant is left out of what is as of it.
    await h.run("create-project", "admin", { name: "Made later" });
    const files = () =>
      h.sql("admin", (tx) =>
        organizationFiles(tx, {
          asOf,
          permissions: {
            organization: new Set(["org.records.manage"]),
          } as unknown as EffectivePermissions,
          everyProject: true,
          budget: 1e9,
        }),
      );
    const zip = async () =>
      assembleZip({
        exportId: "0190a000-0000-7000-8000-000000000001",
        kind: "organization",
        asOf,
        organization: { id: "o", name: "Example", slug: "example" },
        requestedBy: { actor_id: "a", display_name: "Avery Admin" },
        filters: {},
        counts: {},
        leftOut: [],
        entries: (await files()).entries,
      }).zip;
    const first = await zip();
    h.clock.advance(60_000);
    await h.run("create-project", "admin", { name: "Made later still" });
    const second = await zip();
    const differ = readZip(first)
      .filter((e, i) => !Buffer.from(e.data).equals(Buffer.from(readZip(second)[i]?.data ?? [])))
      .map((e) => e.path);
    expect(differ).toEqual([]);
    expect(Buffer.from(second).equals(Buffer.from(first))).toBe(true);
    const projects = text(readZip(first).find((e) => e.path === "projects.csv")?.data);
    expect(projects).not.toContain("Made later");
  });

  it("fails an export over the limit before reading its packages, and tells whoever asked", async () => {
    exportLimits.bytes = 10;
    try {
      const asked = await h.run<Export>("export-organization", "admin", {});
      await h.drain();
      const failed = await get(asked.id);
      expect(failed).toMatchObject({
        status: "failed",
        failure_reason:
          "The export is larger than 1 GB. Export again without the files cited as evidence.",
      });
      const told = (await h.mailTo("admin")).filter((m) =>
        m.text.includes("Your export could not be built."),
      );
      expect(told.length).toBeGreaterThan(0);
    } finally {
      exportLimits.bytes = MAX_EXPORT_BYTES;
    }
  });

  it("refuses the second of two organization exports asked for at once", async () => {
    const results = await Promise.allSettled([
      h.run<Export>("export-organization", "admin", {}),
      h.run<Export>("export-organization", "admin", {}),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refusedWith("export-in-progress")(refused.reason)).toBe(true);
    await h.drain();
  });

  it("fails an export whose packages are not ready within a day, and tells whoever asked", async () => {
    const asked = await h.run<Export>("export-organization", "admin", {});
    // The worker never builds its packages: they stay queued past the day.
    await h.sql("system", (tx) =>
      tx.execute(sql`UPDATE jobs SET run_at = now() + interval '30 days'
                      WHERE kind = 'generate-audit-package' AND completed_at IS NULL`),
    );
    h.clock.advance(DAY + 60_000);
    await h.drain();
    expect(await get(asked.id)).toMatchObject({
      status: "failed",
      failure_reason: "Its audit packages were not all ready within a day. Ask for a new one.",
    });
  });

  it("records the System, not whoever asked, as who built an export", async () => {
    const [built] = await h.sql("system", (tx) =>
      rows<{ actor_id: string | null; affected_actor_id: string | null }>(
        tx,
        sql`SELECT actor_id, affected_actor_id FROM audit_events WHERE kind = 'export.ready' ORDER BY id LIMIT 1`,
      ),
    );
    expect(built).toEqual({ actor_id: null, affected_actor_id: h.people.admin.id });
  });
});
