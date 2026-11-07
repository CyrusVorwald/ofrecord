import { uuidv7 } from "@ofrecord/db/ids";
import { formatDate } from "@ofrecord/engine";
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
import { zipEntries } from "../testing/zip-entries.ts";
import { writeArchive } from "./assemble.ts";
import { auditLogCsv, organizationFiles } from "./contents.ts";
import { exportLimits } from "./limits.ts";

/**
 * A zone far from UTC, so a day from `now` there is another day than UTC's: 14 hours ahead late in
 * UTC's day, 11 behind early in it.
 */
const farZone = (now: Date) =>
  now.getUTCHours() >= 12 ? "Pacific/Kiritimati" : "Pacific/Pago_Pago";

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
    const zone = farZone(h.clock.now());
    await h.run("update-notification-preferences", "admin", {
      time_zone: zone,
      time_zone_chosen: true,
    });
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
    const entries = zipEntries(zip);
    const paths = entries.map((e) => e.path);
    // Written as it is made, the manifest last, once every file's hash is known.
    expect(paths.at(-1)).toBe("manifest.json");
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
    const manifest = JSON.parse(text(entries.at(-1)?.data)) as {
      export_id: string;
      files: { path: string; sha256: string }[];
      packages: { package_hash: string; case_numbers: number[] }[];
      never_exported: unknown[];
    };
    expect(manifest.export_id).toBe(asked.id);
    expect(manifest.files.map((f) => f.path)).toEqual(paths.slice(0, -1).sort());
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
    // Its last day on the recipient's clock, the day the app shows, never UTC's (clarity critique).
    const expires = new Date(ready.expires_at ?? 0);
    expect(formatDate(expires, zone)).not.toBe(formatDate(expires));
    expect(mail?.text).toContain(`until ${formatDate(expires, zone)}.`);
    // In the Inbox in its own words, with its kind (second review S3).
    const inbox = await h.run<{
      items: { main: { reason: string; export: { id: string; kind: string } | null } }[];
    }>("list-inbox", "admin", { kinds: ["export_ready"] });
    const row = inbox.items.find((r) => r.main.export?.id === asked.id);
    expect(row?.main).toMatchObject({
      reason: `Your export of everything Org ${h.slug} holds is ready.`,
      export: { id: asked.id, kind: "organization" },
    });
  });

  it("keeps an organization export's notice stored before the Inbox said what was exported out of it", async () => {
    const id = uuidv7();
    await h.sql("system", (tx) =>
      tx.execute(
        sql`INSERT INTO notifications (id, organization_id, actor_id, kind, key, detail, send_after, created_by_actor_id)
            VALUES (${uuidv7()}, ${h.organization.organizationId}, ${h.people.admin.id}, 'export_ready',
                    ${`export_ready:${id}`}, ${JSON.stringify({ export_id: id, what: "organization", until: "2026-11-01T00:00:00Z" })}::jsonb,
                    now(), ${h.people.admin.id})`,
      ),
    );
    const inbox = await h.run<{ items: { main: { export: { id: string } | null } }[] }>(
      "list-inbox",
      "admin",
      { kinds: ["export_ready"] },
    );
    expect(inbox.items.some((r) => r.main.export?.id === id)).toBe(false);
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
    const paths = zipEntries(await bytesOf(asked.id)).map((e) => e.path);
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
    const zip = async () => {
      const out: Uint8Array[] = [];
      await writeArchive(
        async (chunk) => {
          out.push(chunk);
        },
        {
          exportId: "0190a000-0000-7000-8000-000000000001",
          kind: "organization",
          asOf,
          organization: { id: "o", name: "Example", slug: "example" },
          requestedBy: { actor_id: "a", display_name: "Avery Admin" },
          filters: {},
        },
        (into) =>
          h.sql("admin", (tx) =>
            organizationFiles(
              tx,
              {
                asOf,
                permissions: {
                  organization: new Set(["org.records.manage"]),
                } as unknown as EffectivePermissions,
                everyProject: true,
              },
              into,
            ),
          ),
      );
      return new Uint8Array(Buffer.concat(out));
    };
    const first = await zip();
    h.clock.advance(60_000);
    await h.run("create-project", "admin", { name: "Made later still" });
    const second = await zip();
    const differ = zipEntries(first)
      .filter((e, i) => !Buffer.from(e.data).equals(Buffer.from(zipEntries(second)[i]?.data ?? [])))
      .map((e) => e.path);
    expect(differ).toEqual([]);
    expect(Buffer.from(second).equals(Buffer.from(first))).toBe(true);
    const projects = text(zipEntries(first).find((e) => e.path === "projects.csv")?.data);
    expect(projects).not.toContain("Made later");
  });

  /**
   * Runtime audit R2-6: the export read every package whole and built the ZIP in memory before it
   * checked its size. Now it streams to storage, and the limit counts the archive as it is written.
   */
  describe("written straight to storage", () => {
    const storage = () => h.ports.storage;
    /** The package ZIPs stored while `run` runs, by key, and the limit set just above their sum. */
    const packagesDuring = async (
      run: () => Promise<unknown>,
      options: { headroom?: number; keys?: string[] } = {},
    ) => {
      const put = storage().put;
      const { headroom, keys = [] } = options;
      let sum = 0;
      storage().put = async (key, body, type) => {
        // A package's ZIP is reserved in its Project, the export's in none; both are streamed.
        const [reserved] = await h.sql("system", (tx) =>
          rows<{ project_id: string | null }>(
            tx,
            sql`SELECT project_id FROM pending_uploads WHERE storage_key = ${key}`,
          ),
        );
        if (type !== "application/zip" || !reserved?.project_id) return put(key, body, type);
        const bytes =
          body instanceof Uint8Array
            ? body
            : new Uint8Array(await new Response(body).arrayBuffer());
        keys.push(key);
        sum += bytes.byteLength;
        if (headroom !== undefined) exportLimits.bytes = sum + headroom;
        return put(key, bytes, type);
      };
      try {
        await run();
      } finally {
        storage().put = put;
      }
      return keys;
    };
    const exportZips = (before: Set<string>, packages: string[]) =>
      [...storage().objects.entries()]
        .filter(
          ([key, o]) =>
            !before.has(key) && !packages.includes(key) && o.contentType === "application/zip",
        )
        .map(([key]) => key);

    it("fails an export that passes the limit while writing its records, before reading any package", async () => {
      // Records enough to outweigh the packages: the old code never counted them.
      await h.sql("admin", (tx) =>
        tx.execute(sql`INSERT INTO records (id, organization_id, object_id, created_at, created_by_actor_id)
              SELECT gen_random_uuid(), ${h.organization.organizationId}, (SELECT id FROM objects ORDER BY id LIMIT 1),
                     now() - interval '1 minute', ${h.people.admin.id}
                FROM generate_series(1, 10000)`),
      );
      // Room for the whole audit log as text, which the old code counted, and not for the records.
      const log = { events: 0 };
      let logBytes = 0;
      await h.sql("admin", async (tx) => {
        for await (const page of auditLogCsv(tx, { until: new Date(Date.UTC(2100, 0)) }, log))
          logBytes += page.byteLength;
      });
      const before = new Set(storage().objects.keys());
      const read = storage().read;
      const keysRead: string[] = [];
      storage().read = async (key) => {
        keysRead.push(key);
        return read(key);
      };
      let asked: Export | undefined;
      let packages: string[] = [];
      try {
        packages = await packagesDuring(
          async () => {
            asked = await h.run<Export>("export-organization", "admin", {});
            await h.drain();
          },
          { headroom: logBytes + 20_000 },
        );
      } finally {
        storage().read = read;
        exportLimits.bytes = MAX_EXPORT_BYTES;
      }
      expect(packages.length).toBeGreaterThan(0);
      expect(await get(asked?.id ?? "")).toMatchObject({
        status: "failed",
        failure_reason:
          "The export is larger than 1 GB. Export again without the files cited as evidence.",
      });
      expect(keysRead.filter((k) => packages.includes(k))).toEqual([]);
      expect(exportZips(before, packages)).toEqual([]);
    });

    it("hands storage the export as a stream of small chunks, never as one buffer", async () => {
      const put = storage().put;
      const streamed: { key: string; largest: number }[] = [];
      storage().put = async (key, body, type) => {
        if (body instanceof Uint8Array) return put(key, body, type);
        const entry = { key, largest: 0 };
        streamed.push(entry);
        const counted = body.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, out) {
              entry.largest = Math.max(entry.largest, chunk.byteLength);
              out.enqueue(chunk);
            },
          }),
        );
        return put(key, counted, type);
      };
      let asked: Export | undefined;
      try {
        asked = await h.run<Export>("export-organization", "admin", {});
        await h.drain();
      } finally {
        storage().put = put;
      }
      expect((await get(asked?.id ?? "")).status).toBe("ready");
      const key = await fileOf(asked?.id ?? "");
      const mine = streamed.find((s) => s.key === key);
      expect(mine).toBeDefined();
      expect(mine?.largest).toBeLessThanOrEqual(1024 * 1024);
    });

    it("fails the attempt when a package's stored bytes change between its two reads, storing nothing", async () => {
      const before = new Set(storage().objects.keys());
      const read = storage().read;
      const packages: string[] = [];
      const reads = new Map<string, number>();
      storage().read = async (key) => {
        const body = await read(key);
        if (!body || !packages.includes(key)) return body;
        const n = (reads.get(key) ?? 0) + 1;
        reads.set(key, n);
        if (n % 2 === 1) return body;
        // The same length, one byte different: a size check alone would pass it.
        const bytes = new Uint8Array(await new Response(body).arrayBuffer());
        bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
        return new Blob([bytes]).stream();
      };
      let asked: Export | undefined;
      try {
        await packagesDuring(
          async () => {
            asked = await h.run<Export>("export-organization", "admin", {});
            await h.drain();
          },
          { keys: packages },
        );
      } finally {
        storage().read = read;
      }
      expect(reads.size).toBeGreaterThan(0);
      expect((await get(asked?.id ?? "")).status).toBe("building");
      expect(exportZips(before, packages)).toEqual([]);
      const [job] = await h.sql("system", (tx) =>
        rows<{ last_error: string | null }>(
          tx,
          sql`SELECT last_error FROM jobs WHERE kind = 'assemble-export' AND payload->>'export_id' = ${asked?.id ?? ""}`,
        ),
      );
      expect(job?.last_error).toMatch(/changed while the archive was written/);
      // Read as stored again, the next attempt builds it.
      h.clock.advance(60 * 60 * 1000);
      await h.drain();
      expect((await get(asked?.id ?? "")).status).toBe("ready");
    });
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

  it("announces the export's request and each status the job writes to its requester and an auditor, and to no other member (A-5)", async () => {
    /** The statuses of `export.changed` about the export that a person reads, in order. */
    const told = (person: "admin" | "reviewer" | "requester", id: string) =>
      h
        .sql(person, (tx) =>
          rows<{ status: string }>(
            tx,
            sql`SELECT payload->>'status' AS status FROM events
                 WHERE type = 'export.changed' AND subject_id = ${id} ORDER BY sequence`,
          ),
        )
        .then((found) => found.map((e) => e.status));
    const made = await h.run<Export>("export-organization", "admin", {});
    await h.drain();
    expect((await get(made.id)).status).toBe("ready");
    h.clock.advance(8 * DAY);
    await h.drain();
    expect((await get(made.id)).status).toBe("expired");
    expect(await told("admin", made.id)).toEqual(["building", "ready", "expired"]);
    // The reviewer audits the Organization, so reads every export; the requester does not.
    expect(await told("reviewer", made.id)).toEqual(["building", "ready", "expired"]);
    expect(await told("requester", made.id)).toEqual([]);
    exportLimits.bytes = 10;
    try {
      const failed = await h.run<Export>("export-organization", "admin", {});
      await h.drain();
      expect(await told("admin", failed.id)).toEqual(["building", "failed"]);
      expect(await told("requester", failed.id)).toEqual([]);
    } finally {
      exportLimits.bytes = MAX_EXPORT_BYTES;
    }
  });
});
