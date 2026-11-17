import { createHash } from "node:crypto";
import { attributeTypeNames } from "@ofrecord/schemas/lists";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TableName, tableNames } from "./grants.ts";
import { uuidv7 } from "./ids.ts";
import { migrate } from "./migrate.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { inHours, rowOf } from "./testing/rows.ts";
import { actingAs, insertStatement, type Queryable, type Row } from "./testing/session.ts";

describe.skipIf(!databaseUrl())("schema structure", () => {
  let client: Client;
  let fx: Fixture;
  const adminA = () => actingAs(client, fx.A.admin);
  const adminB = () => actingAs(client, fx.B.admin);
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client?.end();
  });

  it("migrated as a role that is neither superuser nor exempt from row-level security", async () => {
    const r = await client.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    expect(r.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it.each(tableNames)("%s carries the conventional columns", async (table) => {
    const cols = await client.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
      [table],
    );
    const names = cols.rows.map((c) => c.column_name);
    expect(names).toContain("id");
    expect(names).toContain("created_at");
    expect(names).toContain("created_by_actor_id");
    if (table !== "organizations") expect(names).toContain("organization_id");
  });

  it.each(tableNames)("%s forces row-level security", async (table) => {
    const rls = await client.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = ('public.' || $1)::regclass",
      [table],
    );
    expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
  });

  it("denies ofrecord_app the right to create objects in the schema", async () => {
    const r = await client.query<{ ok: boolean }>(
      "SELECT has_schema_privilege('ofrecord_app', 'public', 'CREATE') AS ok",
    );
    expect(r.rows[0]?.ok).toBe(false);
  });

  it("refuses a row whose scope differs from its owner's", async () => {
    const [p] = fx.A.projects;
    const insert = (projectId: string | null, versionId: string) =>
      adminA().insert("renditions", {
        id: uuidv7(),
        organization_id: fx.A.id,
        project_id: projectId,
        document_version_id: versionId,
        kind: "text",
        content: "x",
        created_by_actor_id: fx.A.adminActorId,
      });
    expect(await insert(null, p.documentVersionId)).toBe("23514");
    expect(await insert(p.id, p.documentVersionId)).toBe("23505");
  });

  it("refuses a notice or a link whose Project differs from its Assignment's, and a notice not by the System", async () => {
    const [p, other] = fx.B.projects;
    const notice = (projectId: string) =>
      actingAs(client, fx.B.system).insert(
        "notifications",
        rowOf.notification(fx.B, p, { project_id: projectId }),
      );
    const link = (projectId: string) =>
      adminB().insert("magic_links", rowOf.magicLink(fx.B, p, { project_id: projectId }));
    expect(await notice(other.id)).toBe("23514");
    expect(await link(other.id)).toBe("23514");
    expect(await notice(p.id)).toBeNull();
    expect(await link(p.id)).toBeNull();
    expect(await adminB().insert("notifications", rowOf.notification(fx.B, p))).toBe("42501");
  });

  it("clears a notice's staged message as it is sent or dropped (db C-16)", async () => {
    const [p] = fx.B.projects;
    const system = actingAs(client, fx.B.system);
    const staged = rowOf.notification(fx.B, p, {
      created_by_actor_id: fx.B.systemActorId,
      sealed_message: "sealed",
    });
    expect(await system.insert("notifications", staged)).toBeNull();
    const set = system.updater("notifications", staged.id as string);
    expect(await set("sent_at = now()")).toBe("23514");
    expect(await set("dropped_at = now(), drop_reason = 'closed'")).toBe("23514");
    expect(await set("sent_at = now(), sealed_message = null")).toBeNull();
  });

  it("stores a SHA-256 only as 64 lowercase hex digits (db A-6)", async () => {
    const [p] = fx.B.projects;
    const link = (tokenHash: string) =>
      adminB().insert("magic_links", rowOf.magicLink(fx.B, p, { token_hash: tokenHash }));
    const digest = createHash("sha256").update("a link's secret").digest();
    expect(await link(digest.toString("base64url"))).toBe("23514");
    expect(await link(digest.toString("hex").toUpperCase())).toBe("23514");
    expect(await link(digest.toString("hex"))).toBeNull();
  });

  it("takes a domain instant from its writer, never the database clock (db A-11)", async () => {
    const [p] = fx.B.projects;
    const event = fx.rows.find((r) => r.table === "events" && r.projectId === p.id);
    const without = (row: Record<string, unknown>, column: string) =>
      Object.fromEntries(Object.entries(row).filter(([k]) => k !== column));
    const system = actingAs(client, fx.B.system);
    const eventRow = { ...event?.values, id: uuidv7() };
    expect(await system.insert("events", without(eventRow, "occurred_at"))).toBe("23502");
    const notice = rowOf.notification(fx.B, p, { created_by_actor_id: fx.B.systemActorId });
    expect(await system.insert("notifications", without(notice, "send_after"))).toBe("23502");
    expect(await system.insert("notifications", notice)).toBeNull();
  });

  it("asks an Installation's writer for its Projects, with no default its own check refuses (db A-12)", async () => {
    const installation = fx.rows.find(
      (r) => r.table === "installations" && r.organizationId === fx.B.id,
    );
    const id = uuidv7();
    const row = Object.fromEntries(
      Object.entries({
        ...installation?.values,
        id,
        slug: `another-${id}`,
        client_id: `client-${id}`,
      }).filter(([k]) => k !== "project_ids"),
    );
    expect(await adminB().insert("installations", row)).toBe("23502");
  });

  it("holds an Organization's calendar and reminders to what the contract takes (db A-14)", async () => {
    const settings = fx.rows.find(
      (r) => r.table === "organization_settings" && r.organizationId === fx.B.id,
    );
    const set = adminB().updater("organization_settings", settings?.id as string);
    expect(await set("calendar_working_days = '{7}'")).toBe("23514");
    expect(await set("calendar_working_days = '{}'")).toBe("23514");
    expect(await set("calendar_time_zone = ''")).toBe("23514");
    const reminders = (first: number, every: number, warn: number, max: number) =>
      set(
        `reminder_first_after_days = ${first}, reminder_every_days = ${every}, reminder_warn_before_days = ${warn}, reminder_max = ${max}`,
      );
    expect(await reminders(0, 1, 0, 0)).toBe("23514");
    expect(await reminders(1, 366, 0, 0)).toBe("23514");
    expect(await reminders(1, 1, -1, 0)).toBe("23514");
    expect(await reminders(1, 1, 0, 21)).toBe("23514");
    expect(await reminders(365, 365, 365, 20)).toBeNull();
    expect(await set("calendar_working_days = '{0,6}', calendar_time_zone = 'UTC'")).toBeNull();
  });

  it("asks each failure's writer whether it is permanent, and never so for a link left unopened (db D-10)", async () => {
    const without = (row: Record<string, unknown>, column: string) =>
      Object.fromEntries(Object.entries(row).filter(([k]) => k !== column));
    const system = actingAs(client, fx.B.system);
    const failure = fx.rows.find(
      (r) =>
        r.table === "delivery_failures" &&
        r.organizationId === fx.B.id &&
        r.values.failure === "bounced",
    );
    const bounced = { ...failure?.values, id: uuidv7(), failure: "blocked", said: "" };
    expect(await system.insert("delivery_failures", without(bounced, "permanent"))).toBe("23502");
    const unopened = fx.rows.find(
      (r) =>
        r.table === "delivery_failures" &&
        r.organizationId === fx.B.id &&
        r.values.failure === "unopened",
    );
    const again = { ...unopened?.values, id: uuidv7(), permanent: true };
    expect(await system.insert("delivery_failures", again)).toBe("23514");
    const address = fx.rows.find(
      (r) => r.table === "email_addresses" && r.organizationId === fx.B.id,
    );
    const another = {
      ...address?.values,
      id: uuidv7(),
      address: `another-${uuidv7()}@example.test`,
    };
    expect(await system.insert("email_addresses", without(another, "permanent"))).toBe("23502");
  });

  it("keys a person's inbox state of a case by that case, and of their reminders by none (db D-12)", async () => {
    const [p, other] = fx.B.projects;
    const projectOf = (caseId: string | null) =>
      fx.B.projects.find((x) => x.caseId === caseId)?.id ?? null;
    const state = (caseId: string | null, groupKey: string) =>
      adminB().insert("inbox_states", {
        id: uuidv7(),
        organization_id: fx.B.id,
        project_id: projectOf(caseId),
        case_id: caseId,
        group_key: groupKey,
        actor_id: fx.B.adminActorId,
        read_through: new Date(),
        created_by_actor_id: fx.B.adminActorId,
      });
    expect(await state(p.caseId, `case:${uuidv7()}`)).toBe("23514");
    expect(await state(null, `case:${uuidv7()}`)).toBe("23514");
    expect(await state(other.caseId, `notice:${uuidv7()}`)).toBe("23514");
    expect(await state(null, `reminders:${fx.B.adminActorId}`)).toBeNull();
    expect(await state(null, `notice:${uuidv7()}`)).toBeNull();
  });

  it("keys an inbox group, a list and an unsent reply by the one UUID rule (quality schemas D-6)", async () => {
    const [p] = fx.B.projects;
    const actor = fx.B.adminActorId;
    const NIL = "00000000-0000-0000-0000-000000000000";
    const v7 = uuidv7();
    // Version 0, all dashes, and the variant nibble `c`: what any 36 hex-and-dash characters took.
    // An upper-case id was refused already, since the old class held no A-F; it stays as a guard.
    const bad = [
      "00000000-0000-0000-0000-000000000001",
      "-".repeat(36),
      `${v7.slice(0, 19)}c${v7.slice(20)}`,
      uuidv7().toUpperCase(),
    ];
    const keys: { table: TableName; check: string; row: (id: string) => Row }[] = [
      ...["notice", "reminders"].map((kind) => ({
        table: "inbox_states" as const,
        check: "inbox_states_group_key_check",
        // No case, so the group's own check is the one that can refuse it, not the case's.
        row: (id: string) => ({
          id: uuidv7(),
          organization_id: fx.B.id,
          project_id: null,
          case_id: null,
          group_key: `${kind}:${id}`,
          actor_id: actor,
          read_through: new Date(),
          created_by_actor_id: actor,
        }),
      })),
      ...["view", "records"].map((kind) => ({
        table: "view_preferences" as const,
        check: "view_preferences_view_key_check",
        row: (id: string) => ({
          id: uuidv7(),
          organization_id: fx.B.id,
          project_id: p.id,
          actor_id: actor,
          view_key: `${kind}:${id}`,
          created_by_actor_id: actor,
        }),
      })),
      {
        table: "unsent_texts",
        check: "unsent_texts_place_check",
        row: (id: string) => ({
          id: uuidv7(),
          organization_id: fx.B.id,
          actor_id: actor,
          project_id: p.id,
          case_id: p.caseId,
          place: `reply:${id}`,
          body: "",
          client_at: new Date(),
          created_by_actor_id: actor,
        }),
      },
    ];
    for (const { table, check, row } of keys) {
      for (const id of bad) {
        const { text, values } = insertStatement(table, row(id));
        expect(await adminB().error(text, values), `${table} ${id}`).toContain(check);
      }
      for (const id of [uuidv7(), NIL]) expect(await adminB().insert(table, row(id))).toBeNull();
    }
  });

  it("checks an Attribute's type in the contract's order (quality schemas D-6)", async () => {
    const { def } = await client
      .query<{ def: string }>(
        "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'attributes_type_check'",
      )
      .then((r) => r.rows[0] ?? { def: "" });
    expect([...def.matchAll(/'([^']*)'/g)].map((m) => m[1])).toEqual([...attributeTypeNames]);
  });

  it("stores why no one is able to act on a Requirement exactly while no one is (db K-2)", async () => {
    const [p] = fx.B.projects;
    const set = actingAs(client, fx.B.system).updater("case_requirements", p.caseRequirementId);
    expect(await set(`no_one_able_cause = '{"kind": "no_one"}'`)).toBe("23514");
    expect(await set("no_one_able_since = now()")).toBe("23514");
    expect(
      await set(`no_one_able_since = now(), no_one_able_cause = '{"kind": "no_one"}'`),
    ).toBeNull();
    expect(await set("no_one_able_since = null, no_one_able_cause = null")).toBeNull();
  });

  it("names the Object of every View of records (service I-17)", async () => {
    const view = fx.rows.find(
      (r) => r.table === "views" && r.organizationId === fx.B.id && r.values.target === "cases",
    );
    const row = (objectId: string | null) => ({
      ...view?.values,
      id: uuidv7(),
      name: `Records ${uuidv7()}`,
      target: "records",
      process_id: null,
      object_id: objectId,
    });
    expect(await adminB().insert("views", row(null))).toBe("23514");
    expect(await adminB().insert("views", row(fx.B.partyObjectId))).toBeNull();
  });

  it("keeps one signing secret without an end per webhook and per Installation (service D-15)", async () => {
    const secrets = fx.rows.filter(
      (r) => r.table === "signing_secrets" && r.organizationId === fx.B.id,
    );
    for (const owner of ["webhook_id", "installation_id"]) {
      const live = secrets.find((r) => r.values[owner] != null);
      const another = { ...live?.values, id: uuidv7(), hint: "wxyz" };
      expect(await adminB().insert("signing_secrets", another)).toBe("23505");
      const ending = { ...another, id: uuidv7(), expires_at: inHours(24) };
      expect(await adminB().insert("signing_secrets", ending)).toBeNull();
    }
  });

  it("refuses an Audit package or an upload whose Project differs from its Case's or Document's", async () => {
    const [p, other] = fx.B.projects;
    const pkg = (projectId: string) =>
      adminB().insert("audit_packages", rowOf.auditPackage(fx.B, p, { project_id: projectId }));
    const upload = (projectId: string | null, documentId: string | null) =>
      adminB().insert(
        "pending_uploads",
        rowOf.pendingUpload(fx.B, p, { project_id: projectId, document_id: documentId }),
      );
    expect(await pkg(other.id)).toBe("23514");
    expect(await pkg(p.id)).toBeNull();
    expect(await upload(other.id, p.documentId)).toBe("23514");
    expect(await upload(null, p.documentId)).toBe("23514");
    expect(await upload(p.id, p.documentId)).toBeNull();
    // An emailed upload names no Document yet, so it has no owner to match.
    expect(await upload(other.id, null)).toBeNull();
  });

  describe("every owner of a row, and the Case and Record it copies (db C-8)", () => {
    it("refuses a Meeting's tie to a Case of another Project", async () => {
      const [p, other] = fx.B.projects;
      const meeting = fx.rows.find((r) => r.table === "meetings" && r.projectId === p.id);
      if (!meeting) throw new Error("no Meeting in B's first Project");
      const tie = (caseId: string) =>
        actingAs(client, fx.B.system).insert("meeting_cases", {
          id: uuidv7(),
          organization_id: fx.B.id,
          project_id: p.id,
          meeting_id: meeting.id,
          case_id: caseId,
          created_by_actor_id: fx.B.systemActorId,
        });
      expect(await tie(other.caseId)).toBe("23514");
    });

    it("refuses a delivery failure naming another Case's Assignment", async () => {
      const [p, other] = fx.B.projects;
      const failure = (caseId: string) =>
        actingAs(client, fx.B.system).insert("delivery_failures", {
          id: uuidv7(),
          organization_id: fx.B.id,
          project_id: p.id,
          case_id: caseId,
          assignment_id: p.assignmentId,
          // An unopened link, which names no notice, of someone with no other.
          actor_id: fx.B.systemActorId,
          failure: "unopened",
          permanent: false,
          occurred_at: new Date(),
          created_by_actor_id: fx.B.systemActorId,
        });
      const elsewhere = fx.rows.find(
        (r) => r.table === "cases" && r.projectId === p.id && r.id !== p.caseId,
      );
      if (!elsewhere) throw new Error("no second Case in B's first Project");
      expect(await failure(elsewhere.id)).toBe("23514");
      expect(await failure(other.caseId)).toBe("23514");
      expect(await failure(p.caseId)).toBeNull();
    });

    it("refuses a notice whose Case is not its Assignment's", async () => {
      const [p] = fx.B.projects;
      const elsewhere = fx.rows.find(
        (r) => r.table === "cases" && r.projectId === p.id && r.id !== p.caseId,
      );
      if (!elsewhere) throw new Error("no second Case in B's first Project");
      const notice = (caseId: string) =>
        actingAs(client, fx.B.system).insert(
          "notifications",
          rowOf.notification(fx.B, p, { case_id: caseId }),
        );
      expect(await notice(elsewhere.id)).toBe("23514");
      expect(await notice(p.caseId)).toBeNull();
    });

    it("refuses Evidence, or an open of a cited Version, naming another Project's Document, and takes the Organization's (the owner's delegate, 2026-11-07)", async () => {
      const [p, other] = fx.B.projects;
      const system = actingAs(client, fx.B.system);
      type Statement = { state(text: string, values: unknown[]): Promise<string | null> };
      const statement = (table: TableName, row: Record<string, unknown>) => {
        const { text, values } = insertStatement(table, row);
        return [text, values] as const;
      };
      // A statement inside an open transaction, its failure undone to a savepoint.
      const saved = async (c: Queryable, text: string, values: unknown[]) => {
        await c.query("SAVEPOINT cite");
        try {
          await c.query(text, values);
          return null;
        } catch (error) {
          await c.query("ROLLBACK TO SAVEPOINT cite");
          return (error as { code?: string }).code ?? "unknown";
        }
      };
      const cite = (q: Statement, documentId: string, documentVersionId: string) =>
        q.state(
          ...statement("evidence", {
            id: uuidv7(),
            organization_id: fx.B.id,
            project_id: p.id,
            case_id: p.caseId,
            case_requirement_id: p.caseRequirementId,
            kind: "document",
            document_id: documentId,
            document_version_id: documentVersionId,
            channel: "web",
            history_id: p.startHistoryId,
            created_by_actor_id: fx.B.systemActorId,
          }),
        );
      const open = (q: Statement, documentId: string, documentVersionId: string) =>
        q.state(
          ...statement("case_opens", {
            id: uuidv7(),
            organization_id: fx.B.id,
            project_id: p.id,
            case_id: p.caseId,
            actor_id: fx.B.adminActorId,
            document_id: documentId,
            document_version_id: documentVersionId,
            channel: "web",
            opened_at: new Date(),
            created_by_actor_id: fx.B.systemActorId,
          }),
        );
      expect(await cite(system, other.documentId, other.documentVersionId)).toBe("23514");
      expect(await open(system, other.documentId, other.documentVersionId)).toBe("23514");
      // An Organization's own Document, in no Project, made and cited in one transaction undone.
      await system.tx(
        async (c) => {
          const documentId = uuidv7();
          const versionId = uuidv7();
          const base = { organization_id: fx.B.id, created_by_actor_id: fx.B.systemActorId };
          await c.query(
            ...statement("documents", {
              id: documentId,
              document_type_slug: fx.B.documentTypeSlug,
              name: "Organization quote",
              ...base,
            }),
          );
          await c.query(
            ...statement("document_versions", {
              id: versionId,
              document_id: documentId,
              version_number: 1,
              file_id: p.fileId,
              original_name: "quote.pdf",
              status: "received",
              source: "upload",
              channel: "web",
              ...base,
            }),
          );
          const inside = { state: (text: string, values: unknown[]) => saved(c, text, values) };
          expect(await cite(inside, documentId, versionId)).toBeNull();
          expect(await open(inside, documentId, versionId)).toBeNull();
        },
        { commit: false },
      );
    });

    // Each new owner by its own row, and the Record a row copies (review N7). The owner-scope
    // trigger runs before every other check, so its message names what it refused.
    const refusal = (as: "system" | "admin", table: TableName, row: Record<string, unknown>) => {
      const { text, values } = insertStatement(table, row);
      return actingAs(client, as === "system" ? fx.B.system : fx.B.admin).error(text, values);
    };
    const secondCase = (projectId: string) => {
      const found = fx.rows.find(
        (r) =>
          r.table === "cases" &&
          r.projectId === projectId &&
          r.id !== fx.B.projects.find((q) => q.id === projectId)?.caseId,
      );
      if (!found) throw new Error("no second Case in the Project");
      return found.id;
    };

    it("refuses an assignment notice about another Case than its Assignment's", async () => {
      const [p] = fx.B.projects;
      expect(
        await refusal("system", "assignment_notices", {
          id: uuidv7(),
          organization_id: fx.B.id,
          project_id: p.id,
          case_id: secondCase(p.id),
          assignment_id: p.assignmentId,
          channel: "email",
          sent_at: new Date(),
          created_by_actor_id: fx.B.systemActorId,
        }),
      ).toBe("This row must be about the same case as its assignment.");
    });

    it("refuses a chat card about another Case than its Assignment's, and a press about another than its card's", async () => {
      const [p] = fx.B.projects;
      const card = fx.rows.find((r) => r.table === "chat_cards" && r.projectId === p.id);
      if (!card) throw new Error("no chat card in B's first Project");
      expect(
        await refusal("system", "chat_cards", {
          ...card.values,
          id: uuidv7(),
          case_id: secondCase(p.id),
          message_id: "2",
        }),
      ).toBe("This row must be about the same case as its assignment.");
      expect(
        await refusal("system", "chat_interactions", {
          id: uuidv7(),
          organization_id: fx.B.id,
          project_id: p.id,
          case_id: secondCase(p.id),
          chat_card_id: card.id,
          platform: "teams",
          interaction_id: `press-${uuidv7()}`,
          actor_id: fx.B.adminActorId,
          outcome: "Approve",
          created_by_actor_id: fx.B.systemActorId,
        }),
      ).toBe("This row must be about the same case as its card.");
    });

    it("refuses a comment version about another Record than its comment's", async () => {
      const [p] = fx.B.projects;
      const commentId = uuidv7();
      expect(
        await adminB().insert(
          "comments",
          rowOf.comment(fx.B, p, { id: commentId, case_id: null, record_id: p.recordId }),
        ),
      ).toBeNull();
      const otherRecord = uuidv7();
      expect(
        await adminB().insert("records", {
          id: otherRecord,
          organization_id: fx.B.id,
          project_id: p.id,
          object_id: p.objectId,
          created_by_actor_id: fx.B.adminActorId,
        }),
      ).toBeNull();
      expect(
        await refusal("admin", "comment_versions", {
          id: uuidv7(),
          organization_id: fx.B.id,
          project_id: p.id,
          comment_id: commentId,
          record_id: otherRecord,
          body: "x",
          created_by_actor_id: fx.B.adminActorId,
        }),
      ).toBe("This row must be about the same record as its comment.");
    });
  });

  describe("an owner that may be the Organization's (db D-3)", () => {
    const view = (projectId: string, subject: Record<string, string>) =>
      adminB().insert("views", {
        id: uuidv7(),
        organization_id: fx.B.id,
        project_id: projectId,
        name: "A view",
        definition: {},
        definition_schema_version: 1,
        owner_actor_id: fx.B.adminActorId,
        created_by_actor_id: fx.B.adminActorId,
        ...subject,
      });

    it("refuses a View naming another Project's Process or Object, and lets one list an Organization Object", async () => {
      const [p, other] = fx.B.projects;
      expect(await view(other.id, { target: "cases", process_id: p.processId })).toBe("23514");
      expect(await view(other.id, { target: "records", object_id: p.objectId })).toBe("23514");
      expect(await view(p.id, { target: "cases", process_id: p.processId })).toBeNull();
      expect(await view(p.id, { target: "records", object_id: p.objectId })).toBeNull();
      expect(await view(other.id, { target: "records", object_id: fx.B.partyObjectId })).toBeNull();
    });

    it("refuses a naming of an Object in another Project than the Object's", async () => {
      const [p, other] = fx.B.projects;
      const naming = (projectId: string | null, objectId: string) =>
        adminB().insert("object_namings", {
          id: uuidv7(),
          organization_id: fx.B.id,
          project_id: projectId,
          object_id: objectId,
          active_from: new Date(),
          created_by_actor_id: fx.B.adminActorId,
        });
      expect(await naming(other.id, p.objectId)).toBe("23514");
      expect(await naming(p.id, fx.B.partyObjectId)).toBe("23514");
      expect(await naming(p.id, p.objectId)).toBe("23505");
    });
  });

  describe("an Object's naming history (db D-4)", () => {
    const attributeOf = (objectId: string) =>
      fx.rows.find((r) => r.table === "attributes" && r.values.object_id === objectId)
        ?.id as string;
    const naming = (objectId: string, attributeId: string | null, closed = false) => {
      const at = new Date();
      return adminB().insert("object_namings", {
        id: uuidv7(),
        organization_id: fx.B.id,
        project_id: fx.rows.find((r) => r.id === objectId)?.projectId ?? null,
        object_id: objectId,
        attribute_id: attributeId,
        active_from: at,
        active_until: closed ? at : null,
        created_by_actor_id: fx.B.adminActorId,
      });
    };

    it("holds one naming in force per Object", async () => {
      const [p] = fx.B.projects;
      expect(await naming(p.objectId, attributeOf(p.objectId))).toBe("23505");
      expect(await naming(p.objectId, attributeOf(p.objectId), true)).toBeNull();
    });

    it("names an Object's Records only by one of its own Attributes", async () => {
      const [p, other] = fx.B.projects;
      expect(await naming(p.objectId, attributeOf(other.objectId), true)).toBe("23503");
      expect(await naming(p.objectId, attributeOf(fx.B.partyObjectId), true)).toBe("23503");
    });
  });

  it("treats an owner the session cannot see as not found", async () => {
    const [a] = fx.A.projects;
    const [b] = fx.B.projects;
    const { text, values } = insertStatement(
      "comments",
      rowOf.comment(fx.B, b, { case_id: a.caseId }),
    );
    expect(await adminB().error(text, values)).toBe(
      "The case this row belongs to cannot be found.",
    );
  });

  it("keeps a page's Meeting one of its own Organization's", async () => {
    const [p] = fx.A.projects;
    const page = (meetingId: string | null) =>
      adminA().insert("pages", {
        id: uuidv7(),
        organization_id: fx.A.id,
        project_id: p.id,
        case_id: p.caseId,
        kind: "minutes",
        title: "Minutes",
        meeting_id: meetingId,
        created_by_actor_id: fx.A.adminActorId,
      });
    const elsewhere = fx.rows.find((r) => r.table === "meetings" && r.organizationId === fx.B.id);
    expect(elsewhere).toBeDefined();
    expect(await page(uuidv7())).toBe("23503");
    expect(await page(elsewhere?.id as string)).toBe("23503");
    expect(await page(null)).toBeNull();
  });

  it("numbers history without gaps, keeps the Case's version current, and holds its run record", async () => {
    const [p] = fx.A.projects;
    const append = (sequence: number, extra: Record<string, unknown> = {}) =>
      adminA().insert("case_history", {
        id: uuidv7(),
        organization_id: fx.A.id,
        project_id: p.id,
        case_id: p.caseId,
        process_version_id: p.processVersionId,
        sequence,
        command: "reevaluate",
        actor_id: fx.A.adminActorId,
        subject_actor_id: fx.A.adminActorId,
        authority: "system",
        channel: "system",
        requirement_statuses_before: {},
        requirement_statuses_after: {},
        stages_after: [],
        created_by_actor_id: fx.A.adminActorId,
        occurred_at: new Date(),
        ...extra,
      });
    const version = async () =>
      (
        await adminA().one<{ version: string }>("SELECT version FROM cases WHERE id = $1", [
          p.caseId,
        ])
      ).version;
    expect(await version()).toBe("2");
    expect(await append(4)).toBe("23514");
    expect(await append(2)).toBe("23514");
    expect(await append(3)).toBeNull();
    expect(await version()).toBe("3");
    // Overrides are a list, and the Actor whose session ran the command is one of the Organization's.
    expect(await append(4, { check_overrides: { reason_kind: "other" } })).toBe("23514");
    expect(await append(4, { subject_actor_id: uuidv7() })).toBe("23503");
  });

  it("stores a check run that could not run for one of its reasons, refused among them", async () => {
    const run = (reason: string) =>
      adminA().insert(
        "check_runs",
        rowOf.checkRun(fx.A, fx.A.projects[0], { unavailable_reason: reason }),
      );
    expect(await run("refused")).toBeNull();
    expect(await run("declined")).toBe("23514");
  });

  it("allows one system Actor per Organization", async () => {
    expect(
      await adminA().insert("actors", {
        id: uuidv7(),
        organization_id: fx.A.id,
        kind: "system",
        display_name: "Second",
        created_by_actor_id: fx.A.adminActorId,
      }),
    ).toBe("23505");
  });

  it("closes an Assignment exactly when it is no longer open (service A-2c)", async () => {
    const [p] = fx.B.projects;
    const set = actingAs(client, fx.B.system).updater("assignments", p.assignmentId);
    expect(await set("closed_at = now()")).toBe("23514");
    expect(await set("status = 'cancelled'")).toBe("23514");
    expect(await set("status = 'cancelled', closed_at = now()")).toBeNull();
  });

  it("keeps one actor grant in force per Actor, Project, and permission (db A-3)", async () => {
    const [, other] = fx.B.projects;
    const system = actingAs(client, fx.B.system);
    const grant = () => ({
      id: uuidv7(),
      organization_id: fx.B.id,
      actor_id: fx.B.checkActorId,
      permission: "project.assignments.complete",
      project_id: other.id,
      created_by_actor_id: fx.B.systemActorId,
    });
    const first = grant();
    expect(await system.insert("actor_grants", first)).toBeNull();
    expect(await system.insert("actor_grants", grant())).toBe("23505");
    expect(await system.updater("actor_grants", first.id)("revoked_at = now()")).toBeNull();
    expect(await system.insert("actor_grants", grant())).toBeNull();
  });

  it("keeps one Member per identity and one grant in force per Member, Role, and Project", async () => {
    const idp = await adminA().one<{ idp_issuer: string; idp_subject: string }>(
      "SELECT idp_issuer, idp_subject FROM members WHERE id = $1",
      [fx.A.adminMemberId],
    );
    const actorId = uuidv7();
    const base = { organization_id: fx.A.id, created_by_actor_id: fx.A.adminActorId };
    expect(
      await adminA().insert("actors", {
        id: actorId,
        kind: "member",
        display_name: "Twin",
        ...base,
      }),
    ).toBeNull();
    expect(
      await adminA().insert("members", {
        id: uuidv7(),
        actor_id: actorId,
        email: "t@x",
        ...idp,
        ...base,
      }),
    ).toBe("23505");
    // The Admin's seeded grant is Organization-wide, so a second one differs only by a null Project.
    expect(
      await adminA().insert("role_grants", {
        id: uuidv7(),
        member_id: fx.A.adminMemberId,
        role_id: fx.A.adminRoleId,
        project_id: null,
        ...base,
      }),
    ).toBe("23505");
  });

  it.each([
    ["policies", {}],
    ["objects", { plural_name: "Twins" }],
    ["forms", {}],
  ] as const)("keeps an Organization-level %s slug unique", async (table, extra) => {
    const row = () => ({
      id: uuidv7(),
      organization_id: fx.A.id,
      project_id: null,
      name: "Twin",
      slug: `twin-${table}`,
      created_by_actor_id: fx.A.adminActorId,
      ...extra,
    });
    expect(await adminA().insert(table, row())).toBeNull();
    expect(await adminA().insert(table, row())).toBe("23505");
  });

  it("scopes a history idempotency key to its Actor", async () => {
    const p = fx.B.projects[1];
    const { version } = await adminB().one<{ version: string }>(
      "SELECT version FROM cases WHERE id = $1",
      [p.caseId],
    );
    let sequence = Number(version);
    const append = (actorId: string) =>
      adminB().insert("case_history", {
        id: uuidv7(),
        organization_id: fx.B.id,
        project_id: p.id,
        case_id: p.caseId,
        process_version_id: p.processVersionId,
        sequence: ++sequence,
        command: "reevaluate",
        actor_id: actorId,
        subject_actor_id: actorId,
        authority: "system",
        channel: "system",
        idempotency_key: "same-key",
        requirement_statuses_before: {},
        requirement_statuses_after: {},
        stages_after: [],
        created_by_actor_id: fx.B.adminActorId,
        occurred_at: new Date(),
      });
    expect(await append(fx.B.adminActorId)).toBeNull();
    expect(await append(fx.B.systemActorId)).toBeNull();
    expect(await append(fx.B.adminActorId)).toBe("23505");
  });

  it("applies the migrations again without change", async () => {
    await expect(migrate(databaseUrl() as string)).resolves.toBeUndefined();
  });
});
