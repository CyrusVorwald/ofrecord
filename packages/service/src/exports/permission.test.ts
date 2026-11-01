import { uuidv7 } from "@ofrecord/db/ids";
import { LIST_EXPORT_SYNC_ROWS } from "@ofrecord/schemas/contracts/exports";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { refusedFor } from "../permissions.ts";
import { one, rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotPermitted,
  type PurchaseRequest,
} from "../testing/harness.ts";

/**
 * Exporting a list is a permission of its own, `project.export` (owner, 27 October): every Role
 * that reads holds it, an administrator takes it from a Role with `update-role`, and it is checked
 * on each way a list leaves OfRecord: at once, when the background builds it, and again at
 * `get-export` and `download-export`; the organization export and an insight's CSV take it too.
 */

type Role = { id: string; name: string; permissions: string[] };
type Background = { delivery: "background"; export: { id: string; status: string } };

const MAY_NOT = refusedFor["project.export"];
const refusedExport = (e: unknown) => isNotPermitted(e) && (e as Error).message === MAY_NOT;
const noLongerYours = (e: unknown) =>
  isServiceError(e, "not_found") && /no longer read or may export/.test((e as Error).message);

describe.skipIf(!hasDatabase())("the project.export permission", () => {
  let h: Harness;
  let purchase: PurchaseRequest;
  let contributor: string;
  let requesterRole: string;
  /** The reviewer's roles: Contributor, and the template's Finance and Legal. */
  let reviewerRoles: string[];

  const exportRole = (person: "admin" | "reviewer", roleId: string, on: boolean) =>
    h.run<Role>("update-role", person, {
      role_id: roleId,
      permissions: { "project.export": on },
    });
  const statusOf = (id: string) =>
    h.sql("system", (tx) =>
      one<{ status: string; failure_reason: string | null }>(
        tx,
        sql`SELECT status, failure_reason FROM exports WHERE id = ${id}`,
      ),
    );
  /** An object of the project with `n` records, made by SQL, many at once. */
  const seats = async (n: number, projectId: string | null = h.organization.projectId) => {
    const object = await h.run<{ id: string }>("create-object", "admin", {
      ...(projectId ? { project_id: projectId } : {}),
      name: "Seat",
      plural_name: "Seats",
      slug: `seat-${uuidv7().slice(-6)}`,
    });
    const ids = Array.from({ length: n }, () => uuidv7());
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO records (id, organization_id, project_id, object_id, created_by_actor_id)
            SELECT id, ${h.organization.organizationId}, ${projectId}, ${object.id}, ${h.people.admin.id}
              FROM unnest(${uuidArray(ids)}) AS id`,
      ),
    );
    return object.id;
  };

  beforeAll(async () => {
    h = await createHarness();
    purchase = await h.installPurchaseRequest();
    await h.startPurchase({ amount: "120", vendor: "Northgate", item: "Desk lamps" });
    const roles = await h.run<{ items: Role[] }>("list-roles", "admin", { limit: 100 });
    const named = (name: string) => roles.items.find((r) => r.name === name)?.id ?? "";
    contributor = named("Contributor");
    requesterRole = named("Requester");
    const grants = await h.run<{ items: { role_id: string }[] }>("list-role-grants", "admin", {
      member_id: h.people.reviewer.memberId,
    });
    reviewerRoles = [...new Set(grants.items.map((g) => g.role_id))];
  });
  /** The reviewer's every role switched, so they may export nowhere, or may again. */
  const reviewerExports = async (on: boolean) => {
    for (const role of reviewerRoles) await exportRole("admin", role, on);
  };
  afterAll(async () => {
    await h?.close();
  });
  // Each test in a window of its own, so the exports' per-minute limit counts only its own.
  beforeEach(() => {
    h?.clock.advance(61_000);
  });

  it("is held by every role that reads, and switched on a role by an administrator, recorded", async () => {
    const roles = await h.run<{ items: Role[] }>("list-roles", "admin", { limit: 100 });
    for (const role of roles.items.filter((r) => r.permissions.includes("project.read")))
      expect(role.permissions, role.name).toContain("project.export");
    const off = await exportRole("admin", contributor, false);
    expect(off.permissions).not.toContain("project.export");
    expect(off.permissions).toContain("project.read");
    // Switching it to what it is changes and records nothing.
    expect((await exportRole("admin", contributor, false)).permissions).toEqual(off.permissions);
    const on = await exportRole("admin", contributor, true);
    expect(on.permissions).toContain("project.export");
    expect(await h.auditDetails("role.updated", contributor)).toEqual([
      expect.objectContaining({
        role_name: "Contributor",
        added: [],
        removed: ["project.export"],
        permissions_after: off.permissions,
      }),
      expect.objectContaining({ role_name: "Contributor", added: ["project.export"], removed: [] }),
    ]);
  });

  it("is never taken from Admin, and only an administrator switches it", async () => {
    const roles = await h.run<{ items: Role[] }>("list-roles", "admin", { limit: 100 });
    const admin = roles.items.find((r) => r.name === "Admin")?.id ?? "";
    await expect(exportRole("admin", admin, false)).rejects.toSatisfy(
      (e: unknown) =>
        isServiceError(e, "invalid") &&
        (e as Error).message === "Admin holds every permission, so none is taken from it.",
    );
    await expect(exportRole("reviewer", contributor, false)).rejects.toSatisfy(isNotPermitted);
    // A project's administrator administers its grants, never the roles themselves (N3).
    const manager = await h.addMember("pa-roles", "Pat Manager", "Project admin");
    await expect(
      h.run("update-role", manager, {
        role_id: contributor,
        permissions: { "project.export": false },
      }),
    ).rejects.toSatisfy(isNotPermitted);
    await expect(
      h.run("update-role", "admin", {
        role_id: uuidv7(),
        permissions: { "project.export": false },
      }),
    ).rejects.toSatisfy((e: unknown) => isServiceError(e, "not_found"));
    // A role that reads nothing is told so, never a failed query (review R2-9).
    const auditor = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO roles (id, organization_id, name, permissions, created_by_actor_id)
            VALUES (${auditor}, ${h.organization.organizationId}, 'Log reader',
                    ARRAY['org.audit.read']::text[], ${h.people.admin.id})`,
      ),
    );
    await expect(exportRole("admin", auditor, true)).rejects.toSatisfy(
      (e: unknown) =>
        isServiceError(e, "invalid") &&
        (e as Error).message === "Log reader reads no project, so it has nothing to export.",
    );
  });

  it("refuses a list at once, of cases, of records, or an insight's table, without it", async () => {
    const object = await seats(3);
    await reviewerExports(false);
    try {
      await expect(
        h.run("export-cases", "reviewer", { project_id: purchase.projectId }),
      ).rejects.toSatisfy(refusedExport);
      await expect(
        h.run("export-records", "reviewer", {
          object_id: object,
          project_id: h.organization.projectId,
        }),
      ).rejects.toSatisfy(refusedExport);
      const reading = {
        project_id: purchase.projectId,
        measure: "cases",
        as_of: h.clock.now().toISOString(),
      };
      await expect(
        h.run("keep-query-run", "reviewer", { ...reading, why: "exported" }),
      ).rejects.toSatisfy(refusedExport);
      // Kept to cite or copy, the same reading is not an export.
      expect(await h.run("keep-query-run", "reviewer", { ...reading, why: "kept" })).toHaveProperty(
        "id",
      );
    } finally {
      await reviewerExports(true);
    }
    expect(
      await h.run("export-cases", "reviewer", { project_id: purchase.projectId }),
    ).toHaveProperty("delivery", "file");
  });

  it("refuses an organization's records of no project to someone who may export nowhere", async () => {
    const object = await seats(2, null);
    await exportRole("admin", requesterRole, false);
    try {
      await expect(h.run("export-records", "requester", { object_id: object })).rejects.toSatisfy(
        refusedExport,
      );
    } finally {
      await exportRole("admin", requesterRole, true);
    }
    expect(await h.run("export-records", "requester", { object_id: object })).toHaveProperty(
      "delivery",
      "file",
    );
  });

  it("fails a background export whose requester lost it before it was built, saying so", async () => {
    const big = await seats(LIST_EXPORT_SYNC_ROWS + 1);
    const asked = await h.run<Background>("export-records", "reviewer", {
      object_id: big,
      project_id: h.organization.projectId,
    });
    expect(asked.delivery).toBe("background");
    await reviewerExports(false);
    try {
      await h.drain();
    } finally {
      await reviewerExports(true);
    }
    expect(await statusOf(asked.export.id)).toEqual({
      status: "failed",
      failure_reason: "The person who asked for this export may no longer export it.",
    });
  });

  it("tells someone holding another's export link they cannot open it, never that there is none (clarity critique)", async () => {
    const big = await seats(LIST_EXPORT_SYNC_ROWS + 1);
    const asked = await h.run<Background>("export-records", "reviewer", {
      object_id: big,
      project_id: h.organization.projectId,
    });
    await h.drain();
    await expect(
      h.run("get-export", "requester", { export_id: asked.export.id }),
    ).rejects.toSatisfy(
      (e: unknown) =>
        isServiceError(e, "not_permitted") &&
        (e as Error).message === "Only the person who asked for this export can open it.",
    );
    await expect(h.run("get-export", "requester", { export_id: uuidv7() })).rejects.toSatisfy(
      (e: unknown) => isServiceError(e, "not_found"),
    );
  });

  it("refuses get and download of a ready export once its requester lost it", async () => {
    const big = await seats(LIST_EXPORT_SYNC_ROWS + 1);
    const asked = await h.run<Background>("export-records", "reviewer", {
      object_id: big,
      project_id: h.organization.projectId,
    });
    await h.drain();
    expect((await statusOf(asked.export.id))?.status).toBe("ready");
    await reviewerExports(false);
    try {
      for (const op of ["get-export", "download-export"])
        await expect(h.run(op, "reviewer", { export_id: asked.export.id })).rejects.toSatisfy(
          noLongerYours,
        );
    } finally {
      await reviewerExports(true);
    }
    expect(
      await h.run("download-export", "reviewer", { export_id: asked.export.id }),
    ).toHaveProperty("download_url");
  });

  it("leaves out of an organization export a project whose lists its requester may not export", async () => {
    const office = await h.run<{ id: string }>("create-project", "admin", {
      name: "Records office",
    });
    // Reads the office whole and makes its audit packages, but may not export from it.
    const auditor = uuidv7();
    const organizer = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO roles (id, organization_id, name, permissions, created_by_actor_id)
            VALUES (${auditor}, ${h.organization.organizationId}, 'Auditor',
                    ARRAY['project.read', 'project.cases.read_all', 'project.audit_package.generate']::text[], ${h.people.admin.id}),
                   (${organizer}, ${h.organization.organizationId}, 'Organizer',
                    ARRAY['org.manage', 'org.audit.read']::text[], ${h.people.admin.id})`,
      ),
    );
    await h.grantRole("reviewer", "Organizer", null);
    await h.grantRole("reviewer", "Auditor", office.id);
    await h.drain();
    const asked = await h.run<{ left_out: { what: string; why: string }[] }>(
      "export-organization",
      "reviewer",
      {},
    );
    expect(asked.left_out).toContainEqual({
      what: "The cases of Records office",
      why: "You may not read every case of this project, generate its audit packages, or export from it.",
    });
    const audited = await h.sql("admin", (tx) =>
      rows<{ kind: string }>(
        tx,
        sql`SELECT kind FROM audit_events WHERE kind = 'organization.exported' AND actor_id = ${h.people.reviewer.id}`,
      ),
    );
    expect(audited).toHaveLength(1);
  });

  // Final review C17: an organization export's packages leave with it, so a project its requester
  // may no longer read whole, package, or export from is left out when it is built, and named.
  it("leaves out of an organization export a project whose export its requester lost before it was built", async () => {
    await h.sql("system", (tx) =>
      tx.execute(sql`UPDATE exports SET status = 'failed', failure_reason = 'Set aside.'
                      WHERE kind = 'organization' AND status IN ('queued', 'building')`),
    );
    const packager = uuidv7();
    const organizer = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO roles (id, organization_id, name, permissions, created_by_actor_id)
            VALUES (${packager}, ${h.organization.organizationId}, ${`Packager ${packager.slice(-6)}`},
                    ARRAY['project.read', 'project.cases.read_all', 'project.audit_package.generate', 'project.export']::text[], ${h.people.admin.id}),
                   (${organizer}, ${h.organization.organizationId}, ${`Organizer ${organizer.slice(-6)}`},
                    ARRAY['org.manage', 'org.audit.read']::text[], ${h.people.admin.id})`,
      ),
    );
    for (const [role_id, project_id] of [
      [organizer, null],
      [packager, purchase.projectId],
    ] as const)
      await h.run("grant-role", "admin", {
        member_id: h.people.reviewer.memberId,
        role_id,
        project_id,
      });
    await h.drain();
    const asked = await h.run<{ id: string; left_out: { what: string }[] }>(
      "export-organization",
      "reviewer",
      {},
    );
    const project = (
      await h.run<{ items: { id: string; name: string }[] }>("list-projects", "admin", {})
    ).items.find((p) => p.id === purchase.projectId) as { name: string };
    const left = `The cases of ${project.name}`;
    expect(asked.left_out.map((l) => l.what)).not.toContain(left);
    try {
      await exportRole("admin", packager, false);
      await reviewerExports(false);
      await h.drain();
      const built = await h.sql("system", (tx) =>
        one<{ left_out: { what: string; why: string }[] }>(
          tx,
          sql`SELECT left_out FROM exports WHERE id = ${asked.id}`,
        ),
      );
      expect(built?.left_out.map((l) => l.what)).toContain(left);
      // What it left out is not held against its download (eow-c review 3).
      expect(await h.run("download-export", "reviewer", { export_id: asked.id })).toHaveProperty(
        "download_url",
      );
      // Built with the project's packages, then the export taken away: the download is refused.
      await reviewerExports(true);
      await exportRole("admin", packager, true);
      h.clock.advance(61_000);
      const again = await h.run<{ id: string }>("export-organization", "reviewer", {});
      await h.drain();
      await exportRole("admin", packager, false);
      await reviewerExports(false);
      await expect(h.run("download-export", "reviewer", { export_id: again.id })).rejects.toSatisfy(
        noLongerYours,
      );
    } finally {
      await reviewerExports(true);
    }
  });
});

describe.skipIf(!hasDatabase())("a bulk export a role may not make", () => {
  let h: Harness;
  let purchase: PurchaseRequest;
  beforeAll(async () => {
    h = await createHarness();
    purchase = await h.installPurchaseRequest();
    await h.startPurchase({ amount: "120", vendor: "Northgate", item: "Desk lamps" });
    await h.startPurchase({ amount: "90", vendor: "Pinecrest", item: "Chairs" });
  });
  afterAll(async () => {
    await h?.close();
  });
  beforeEach(() => {
    h?.clock.advance(61_000);
  });

  /** A role that reads every case of a project but may not export from it. */
  const readerRole = async () => {
    const id = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO roles (id, organization_id, name, permissions, created_by_actor_id)
            VALUES (${id}, ${h.organization.organizationId}, ${`Reader ${id.slice(-6)}`},
                    ARRAY['project.read', 'project.cases.read_all', 'project.audit_package.generate']::text[], ${h.people.admin.id})`,
      ),
    );
    return id;
  };

  it("asks for an audit package of a list only with export too, and of one case without it (review S1)", async () => {
    const member = await h.addMember("s1-auditor", "Ari Auditor", "Viewer");
    const memberId = (
      await h.sql("admin", (tx) =>
        one<{ id: string }>(tx, sql`SELECT id FROM members WHERE actor_id = ${member.actor.id}`),
      )
    )?.id;
    // Viewer across the organization exports; this one reads the project under a role that does not.
    const grants = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM role_grants WHERE member_id = ${memberId} AND revoked_at IS NULL`,
      ),
    );
    for (const g of grants) await h.run("revoke-role", "admin", { role_grant_id: g.id });
    await h.run("grant-role", "admin", {
      member_id: memberId,
      role_id: await readerRole(),
      project_id: purchase.projectId,
    });
    const listed = await h.run<{ items: { id: string }[] }>("list-cases", member, {
      project_id: purchase.projectId,
    });
    const [first, second] = listed.items.map((c) => c.id);
    for (const input of [
      { filter: { final_state: "active" } },
      { case_ids: [first as string, second as string] },
    ])
      await expect(
        h.run("generate-cases-audit-package", member, { project_id: purchase.projectId, ...input }),
      ).rejects.toSatisfy(refusedExport);
    expect(
      await h.run("generate-cases-audit-package", member, {
        project_id: purchase.projectId,
        case_ids: [first as string],
      }),
    ).toHaveProperty("id");
  });

  it("re-checks a package of a list when it is built and when it is read (review R2-8)", async () => {
    const member = await h.addMember("r28-auditor", "Avi Auditor", "Viewer");
    const memberId = (
      await h.sql("admin", (tx) =>
        one<{ id: string }>(tx, sql`SELECT id FROM members WHERE actor_id = ${member.actor.id}`),
      )
    )?.id;
    const grants = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM role_grants WHERE member_id = ${memberId} AND revoked_at IS NULL`,
      ),
    );
    for (const g of grants) await h.run("revoke-role", "admin", { role_grant_id: g.id });
    // Reads, generates, and exports, until its export is taken away.
    const role = await readerRole();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE roles SET permissions = array_append(permissions, 'project.export') WHERE id = ${role}`,
      ),
    );
    await h.run("grant-role", "admin", {
      member_id: memberId,
      role_id: role,
      project_id: purchase.projectId,
    });
    const asked = await h.run<{ id: string }>("generate-cases-audit-package", member, {
      project_id: purchase.projectId,
      filter: { final_state: "active" },
    });
    await h.run("update-role", "admin", {
      role_id: role,
      permissions: { "project.export": false },
    });
    await h.drain();
    const built = await h.sql("system", (tx) =>
      one<{ status: string; failure_reason: string | null }>(
        tx,
        sql`SELECT status, failure_reason FROM audit_packages WHERE id = ${asked.id}`,
      ),
    );
    expect(built).toEqual({
      status: "failed",
      failure_reason:
        "The person who asked for this package may no longer export from this project.",
    });
    await expect(
      h.run("get-audit-package", member, {
        project_id: purchase.projectId,
        audit_package_id: asked.id,
      }),
    ).rejects.toSatisfy(refusedExport);
  });

  // Final review C16: a filter that matches one case still makes a bulk package, which its build
  // and its read check export for again, as one of several cases.
  it("re-checks a filter's package of one case as a package of a list", async () => {
    const member = await h.addMember("c16-auditor", "Cy Auditor", "Viewer");
    const memberId = (
      await h.sql("admin", (tx) =>
        one<{ id: string }>(tx, sql`SELECT id FROM members WHERE actor_id = ${member.actor.id}`),
      )
    )?.id;
    const grants = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM role_grants WHERE member_id = ${memberId} AND revoked_at IS NULL`,
      ),
    );
    for (const g of grants) await h.run("revoke-role", "admin", { role_grant_id: g.id });
    const role = await readerRole();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE roles SET permissions = array_append(permissions, 'project.export') WHERE id = ${role}`,
      ),
    );
    await h.run("grant-role", "admin", {
      member_id: memberId,
      role_id: role,
      project_id: purchase.projectId,
    });
    const listed = await h.run<{ items: { id: string; record_id: string }[] }>(
      "list-cases",
      member,
      { project_id: purchase.projectId },
    );
    const only = listed.items[0] as { id: string; record_id: string };
    const asked = await h.run<{ id: string; case_id: string | null }>(
      "generate-cases-audit-package",
      member,
      { project_id: purchase.projectId, filter: { party_record_id: only.record_id } },
    );
    expect(asked.case_id).toBe(only.id);
    await h.run("update-role", "admin", {
      role_id: role,
      permissions: { "project.export": false },
    });
    await h.drain();
    const built = await h.sql("system", (tx) =>
      one<{ status: string }>(tx, sql`SELECT status FROM audit_packages WHERE id = ${asked.id}`),
    );
    expect(built?.status).toBe("failed");
    await expect(
      h.run("get-audit-package", member, {
        project_id: purchase.projectId,
        audit_package_id: asked.id,
      }),
    ).rejects.toSatisfy(refusedExport);
  });

  it("leaves out and names a project whose records its requester may not export, said when asked, never failed later (review S2)", async () => {
    const other = await h.run<{ id: string; name: string }>("create-project", "admin", {
      name: "Grants office",
    });
    // Exports in Purchasing (Contributor), reads Grants office under a role that may not export.
    const member = await h.addMember("s2-reader", "Sam Reader", "Contributor");
    const memberId = (
      await h.sql("admin", (tx) =>
        one<{ id: string }>(tx, sql`SELECT id FROM members WHERE actor_id = ${member.actor.id}`),
      )
    )?.id;
    await h.run("grant-role", "admin", {
      member_id: memberId,
      role_id: await readerRole(),
      project_id: other.id,
    });
    // An object of Grants office, its list asked for with no project, as a link may name it.
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: other.id,
      name: "Desk",
      plural_name: "Desks",
      slug: `desk-${uuidv7().slice(-6)}`,
    });
    const ids = Array.from({ length: 2 }, () => uuidv7());
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO records (id, organization_id, project_id, object_id, created_by_actor_id)
            SELECT id, ${h.organization.organizationId}, ${other.id}, ${object.id}, ${h.people.admin.id}
              FROM unnest(${uuidArray(ids)}) AS id`,
      ),
    );
    const answer = await h.run<{ delivery: string; count: number; left_out: unknown[] }>(
      "export-records",
      member,
      { object_id: object.id },
    );
    expect(answer).toMatchObject({
      delivery: "file",
      count: 0,
      left_out: [
        {
          what: "The desks of Grants office",
          why: "Your role does not let you export from this project.",
        },
      ],
    });
    expect((await h.auditDetails("records.exported", object.id)).at(-1)).toMatchObject({
      left_out: [{ what: "The desks of Grants office" }],
    });
  });
});
