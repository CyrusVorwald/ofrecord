import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
    await h.close();
  });

  it("records the request, makes each project's packages, waits for them, and assembles one ZIP", async () => {
    const asked = await h.run<Export>("export-organization", "admin", {
      include_file_content: false,
    });
    expect(asked).toMatchObject({ kind: "organization", status: "building", left_out: [] });
    expect(await h.auditDetails("organization.exported", asked.id)).toEqual([
      { export_id: asked.id, include_file_content: false },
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
    // Nothing anyone typed and has not sent, in any file.
    expect(entries.every((e) => !text(e.data).includes(PRIVATE_WORDS))).toBe(true);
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
    h.clock.advance(8 * DAY);
    await h.drain();
    expect((await get(mine.id)).status).toBe("expired");
    expect(h.ports.storage.objects.has(key)).toBe(false);
    expect(await h.auditDetails("export.expired", mine.id)).toHaveLength(1);
    await expect(h.run("download-export", "admin", { export_id: mine.id })).rejects.toSatisfy(
      refusedWith("export-not-ready"),
    );
  });

  it("gives the same bytes for the same records at the same instant", () => {
    const input = {
      exportId: "0190a000-0000-7000-8000-000000000001",
      kind: "organization" as const,
      asOf: new Date("2026-10-21T12:00:00Z"),
      organization: { id: "o", name: "Example", slug: "example" },
      requestedBy: { actor_id: "a", display_name: "Avery Admin" },
      filters: {},
      counts: { members: 1 },
      leftOut: [],
    };
    const entries = () => [
      { path: "members.csv", data: new TextEncoder().encode("Name\r\n") },
      { path: "audit-log.csv", data: new TextEncoder().encode("when\r\n") },
    ];
    const first = assembleZip({ ...input, entries: entries() });
    const second = assembleZip({ ...input, entries: entries().reverse() });
    expect(Buffer.from(second.zip).equals(Buffer.from(first.zip))).toBe(true);
  });
});
