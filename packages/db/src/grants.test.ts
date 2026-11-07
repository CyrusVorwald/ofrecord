import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tableNames } from "./grants.ts";
import { renderPrelude } from "./render.ts";
import { connectOwner, databaseUrl, templateUrl } from "./testing/connect.ts";

async function privilege(client: Client, role: string, table: string, priv: string) {
  const r = await client.query<{ ok: boolean }>("SELECT has_table_privilege($1, $2, $3) AS ok", [
    role,
    `public.${table}`,
    priv,
  ]);
  return r.rows[0]?.ok;
}

async function anyColumn(client: Client, role: string, table: string, priv: string) {
  const r = await client.query<{ ok: boolean }>(
    "SELECT has_any_column_privilege($1, $2, $3) AS ok",
    [role, `public.${table}`, priv],
  );
  return r.rows[0]?.ok;
}

/**
 * The owner's functions `ofrecord_app` may call, each reviewed (wave 6, slice F; ADR 0018,
 * section 8): the records functions judge legal holds through the one hold check and check their
 * caller themselves; the two chat lookups answer ids alone (wave 7, CMP-7).
 */
const reviewedDefiners: Record<string, string> = {
  material_held:
    "Answers only whether a legal hold covers one item, so the service can refuse a delete in the product's words.",
  dispose_transcript:
    "The disposal job's removal of an unadded transcript: the System Actor's alone, refused under a hold, recorded by id and hash.",
  dispose_deleted_notes:
    "The disposal job's removal of notes their writer deleted: the System Actor's alone, each refused under a hold, recorded by id and hash.",
  redact_transcript_segment:
    "A redaction that removes a segment's words: by a Member who attended or captured the meeting, refused under a hold.",
  read_held_material:
    "The export under a hold: a records officer's alone, of a hold in force, recording every item before it answers any.",
  meetings_due_for_disposal:
    "Which Meetings the disposal job may have something to remove from, their ids alone: the System Actor's alone.",
  case_retention:
    "What the Audit package prints of a Case's holds and removed transcripts, for whoever row security shows the Case.",
  version_draft_authors:
    "Who else keeps an unsaved draft of a definition and when they last changed it, never its words, asked once row security shows the caller the definition.",
  oauth_grace_due:
    "Which Organizations hold an OAuth refresh grace past its 30 seconds, their ids alone, to the worker alone.",
  chat_workspace_organization:
    "The Organization that added a chat tenant's live workspace, its id alone, for a link a verified platform request says was pasted there.",
  chat_account_members:
    "The Organization and Actor ids of one chat account's live identities, nothing else, for a link a verified platform request says it pasted.",
};

/** What `ofrecord_records` owns: the one hold check and every function a deletion path goes through. */
const recordsFunctions = [
  ...Object.keys(reviewedDefiners),
  "material_facets",
  "hold_ids_covering",
  "hold_spans_organization",
  "material_text",
  "keep_held_copy",
  "personal_notes_hold_guard",
  "unsent_texts_hold_delete",
  "unsent_texts_hold_update",
  "context_items_hold_update",
  "records_require_system",
  "held_items",
];

describe.skipIf(!databaseUrl())("grants", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connectOwner();
  });
  afterAll(async () => {
    await client?.end();
  });

  it("classifies every table in the database", async () => {
    const r = await client.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
    );
    expect(r.rows.map((x) => x.tablename)).toEqual([...tableNames].sort());
  });

  it("creates the roles without superuser or bypass rights", async () => {
    // LOGIN is granted out of band on a deployment, so it is not asserted on a shared cluster.
    const r = await client.query<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcanlogin: boolean;
      rolinherit: boolean;
    }>(
      "SELECT rolname, rolsuper, rolbypassrls, rolcanlogin, rolinherit FROM pg_roles WHERE rolname IN ('ofrecord_app', 'ofrecord_records', 'ofrecord_sql') ORDER BY rolname",
    );
    expect(r.rows.map(({ rolcanlogin, rolinherit, ...rest }) => rest)).toEqual([
      { rolname: "ofrecord_app", rolsuper: false, rolbypassrls: false },
      { rolname: "ofrecord_records", rolsuper: false, rolbypassrls: false },
      { rolname: "ofrecord_sql", rolsuper: false, rolbypassrls: false },
    ]);
    // The records role is never signed in as and inherits nothing (DB-2).
    expect(r.rows.find((x) => x.rolname === "ofrecord_records")).toMatchObject({
      rolcanlogin: false,
      rolinherit: false,
    });
  });

  it("gives the records role the records functions alone, and no table", async () => {
    const owned = await client.query<{ proname: string }>(
      "SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proowner = 'ofrecord_records'::regrole ORDER BY 1",
    );
    expect(owned.rows.map((f) => f.proname)).toEqual([...recordsFunctions].sort());
    const tables = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_class WHERE relowner = 'ofrecord_records'::regrole",
    );
    expect(tables.rows[0]?.n).toBe(0);
    // Every definer but the two older triggers' runs as it.
    const definers = await client.query<{ proname: string; owner: string }>(
      "SELECT p.proname, pg_get_userbyid(p.proowner) AS owner FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef AND p.proowner <> 'ofrecord_records'::regrole ORDER BY 1",
    );
    // And one that only analyzes two tables, which only their owner may (records-lists R3-N1).
    expect(definers.rows.map((f) => f.proname)).toEqual([
      "analyze_record_values",
      "attributes_apply_uniqueness",
      "case_history_number",
    ]);
  });

  // PR 1 diff review N1: a role's creator holds ADMIN on it, never SET, so MEMBER asked nothing.
  it("lets a migrating role that creates the roles itself become each of them, the records role without inheritance", async () => {
    // The prelude's role blocks, run under fresh names by a creator with CREATEROLE alone, all
    // rolled back: roles are the cluster's, and these must outlive no test.
    const tag = `t${Date.now().toString(36)}`;
    const blocks = renderPrelude()
      .slice(0, renderPrelude().indexOf("GRANT USAGE ON SCHEMA"))
      .replaceAll(/ofrecord_(app|sql|records)/g, `ofrecord_$1_${tag}`);
    const creator = `ofrecord_creator_${tag}`;
    await client.query("BEGIN");
    try {
      await client.query(`CREATE ROLE ${creator} NOLOGIN CREATEROLE`);
      await client.query(`GRANT ${creator} TO CURRENT_USER WITH SET TRUE`);
      await client.query(`SET LOCAL ROLE ${creator}`);
      await client.query(blocks);
      const { rows } = await client.query<{ role: string; set: boolean; inherit: boolean }>(
        `SELECT r.rolname AS role, pg_has_role($1, r.oid, 'SET') AS set, m.inherit_option AS inherit
           FROM pg_roles r JOIN pg_auth_members m ON m.roleid = r.oid AND m.member = $1::regrole
                AND m.grantor <> 'pg_database_owner'::regrole
          WHERE r.rolname LIKE $2 AND (m.set_option OR m.inherit_option) ORDER BY 1`,
        [creator, `%_${tag}`],
      );
      expect(rows).toEqual([
        { role: `ofrecord_app_${tag}`, set: true, inherit: true },
        { role: `ofrecord_records_${tag}`, set: true, inherit: false },
        { role: `ofrecord_sql_${tag}`, set: true, inherit: true },
      ]);
    } finally {
      await client.query("ROLLBACK");
    }
  });

  // Quality sweep (db C-14): least privilege for the role every hold check runs as.
  it("lets the records role read what its functions and their policies read, and no secret", async () => {
    const readable = await client.query<{ relname: string }>(
      "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND has_any_column_privilege('ofrecord_records', c.oid, 'SELECT') ORDER BY 1",
    );
    const reads = new Set(readable.rows.map((r) => r.relname));
    for (const secret of ["sessions", "signing_secrets", "installation_tokens"])
      expect(reads.has(secret), secret).toBe(false);
    // An OAuth grant is read for its Organization and grace's end alone (review N4): no hash, no
    // sealed pair.
    const grantColumns = await client.query<{ attname: string }>(
      `SELECT a.attname FROM pg_attribute a
        WHERE a.attrelid = 'oauth_grants'::regclass AND a.attnum > 0 AND NOT a.attisdropped
          AND has_column_privilege('ofrecord_records', a.attrelid, a.attnum, 'SELECT') ORDER BY 1`,
    );
    expect(grantColumns.rows.map((r) => r.attname)).toEqual(["grace_until", "organization_id"]);
    // A chat workspace is looked up by its tenant; its sealed token stays unread.
    const token = await client.query<{ ok: boolean }>(
      "SELECT has_column_privilege('ofrecord_records', 'chat_workspaces', 'token_sealed', 'SELECT') AS ok",
    );
    expect(token.rows[0]?.ok).toBe(false);
    // Every policy that applies to it, for a command it runs, reads only what it may read too.
    const missing = await client.query<{ policy: string; reads: string }>(
      `WITH runs AS (
         SELECT c.oid, cmd FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace,
                LATERAL (VALUES ('r', 'SELECT'), ('a', 'INSERT'), ('w', 'UPDATE'), ('d', 'DELETE')) v(cmd, privilege)
          WHERE n.nspname = 'public' AND c.relkind = 'r'
            AND CASE WHEN privilege = 'DELETE' THEN has_table_privilege('ofrecord_records', c.oid, privilege)
                     ELSE has_any_column_privilege('ofrecord_records', c.oid, privilege) END
       )
       SELECT po.polname AS policy,
              d.refobjid::regclass::text || COALESCE('.' || a.attname, '') AS reads
         FROM pg_policy po
         JOIN runs ON runs.oid = po.polrelid AND (po.polcmd = runs.cmd OR po.polcmd = '*')
         JOIN pg_depend d ON d.classid = 'pg_policy'::regclass AND d.objid = po.oid AND d.refclassid = 'pg_class'::regclass
         LEFT JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid AND d.refobjsubid > 0
        WHERE (po.polroles = '{0}' OR 'ofrecord_records'::regrole = ANY(po.polroles))
          -- A policy's test of its own row's columns needs no read of them: Postgres checks column
          -- privileges on the query, not on the quals row security adds, as the records role's
          -- read of oauth_grants' two columns under its hash-lookup policy shows (review N4). A
          -- policy that reads its own table by a subquery is refused by the next test instead.
          AND NOT (d.refobjid = po.polrelid)
          AND NOT CASE WHEN d.refobjsubid > 0
                       THEN has_column_privilege('ofrecord_records', d.refobjid, d.refobjsubid::smallint, 'SELECT')
                       ELSE has_any_column_privilege('ofrecord_records', d.refobjid, 'SELECT') END
        ORDER BY 1, 2`,
    );
    expect(missing.rows).toEqual([]);
    // And every table the invoker-rights functions those policies call read, to the end of their
    // calls, which pg_depend does not follow into a body: named by FROM or JOIN, as the plan's
    // closure read them (PR 2's diff review, N3).
    const called = await client.query<{ fn: string }>(
      `WITH runs AS (
         SELECT c.oid, cmd FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace,
                LATERAL (VALUES ('r', 'SELECT'), ('a', 'INSERT'), ('w', 'UPDATE'), ('d', 'DELETE')) v(cmd, privilege)
          WHERE n.nspname = 'public' AND c.relkind = 'r'
            AND CASE WHEN privilege = 'DELETE' THEN has_table_privilege('ofrecord_records', c.oid, privilege)
                     ELSE has_any_column_privilege('ofrecord_records', c.oid, privilege) END
       )
       SELECT DISTINCT p.proname AS fn
         FROM pg_policy po
         JOIN runs ON runs.oid = po.polrelid AND (po.polcmd = runs.cmd OR po.polcmd = '*')
         JOIN pg_depend d ON d.classid = 'pg_policy'::regclass AND d.objid = po.oid AND d.refclassid = 'pg_proc'::regclass
         JOIN pg_proc p ON p.oid = d.refobjid
        WHERE (po.polroles = '{0}' OR 'ofrecord_records'::regrole = ANY(po.polroles)) AND NOT p.prosecdef`,
    );
    const bodies = new Map(
      (
        await client.query<{ fn: string; body: string }>(
          "SELECT p.proname AS fn, p.prosrc AS body FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND NOT p.prosecdef",
        )
      ).rows.map((r) => [r.fn, r.body]),
    );
    const named = tablesNamedBy(
      called.rows.map((r) => r.fn),
      bodies,
    );
    // The session functions' tables are among them, so the closure reads the bodies at all.
    expect([...named]).toEqual(expect.arrayContaining(["members", "role_grants", "projects"]));
    expect([...named].filter((t) => !reads.has(t)).sort()).toEqual([]);
  });

  // The closure above passes over a policy's own table, so a policy reading its own table by a
  // subquery is held here: under row security it would recurse into itself (the owner's delegate,
  // 2026-11-07).
  it("holds that no policy reads its own table by a subquery", async () => {
    expect(await policiesNamingOwnTable(client)).toEqual([]);
    // The check finds one when there is one, so a pattern that reads nothing fails here.
    await client.query("BEGIN");
    try {
      await client.query(
        "CREATE POLICY own_table_probe ON comments FOR SELECT USING (id IN (SELECT c.id FROM comments c))",
      );
      expect(await policiesNamingOwnTable(client)).toEqual(["comments.own_table_probe"]);
    } finally {
      await client.query("ROLLBACK");
    }
  });

  it("runs the import's ANALYZE at its own statistics target, never the caller's (records-lists R4-S1)", async () => {
    const r = await client.query<{ proconfig: string[] }>(
      "SELECT proconfig FROM pg_proc WHERE proname = 'analyze_record_values'",
    );
    expect(r.rows[0]?.proconfig).toContain("default_statistics_target=100");
    // The application calls it, twice in a row: the second skips, as the first analyzed just now.
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL ROLE ofrecord_app");
      await client.query("SET LOCAL default_statistics_target = 1");
      await client.query("SELECT analyze_record_values()");
      await client.query("SELECT analyze_record_values()");
    } finally {
      await client.query("ROLLBACK");
    }
  });

  it("lets ofrecord_app execute no definer-rights function but the reviewed records functions", async () => {
    const r = await client.query<{ proname: string; ok: boolean }>(
      "SELECT p.proname, has_function_privilege('ofrecord_app', p.oid, 'EXECUTE') AS ok FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef",
    );
    expect(r.rows.length).toBeGreaterThan(0);
    expect(
      r.rows
        .filter((f) => f.ok)
        .map((f) => f.proname)
        .sort(),
    ).toEqual(
      // And the owner's one function that only analyzes two tables (records-lists R3-N1).
      [...Object.keys(reviewedDefiners), "analyze_record_values"].sort(),
    );
  });

  // A definer, or a policy function a definer calls, resolves names through its own path; Postgres
  // searches the session's temporary schema first unless the path names it, so a temporary table
  // named `legal_holds` would answer for the real one (static review DB-1).
  it("ends every function's search path with pg_temp, so no temporary table shadows a table", async () => {
    const r = await client.query<{ fn: string; path: string | null }>(
      `SELECT p.oid::regprocedure::text AS fn,
              (SELECT c FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%') AS path
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')`,
    );
    expect(r.rows.length).toBeGreaterThan(0);
    expect(r.rows.filter((f) => f.path !== "search_path=pg_catalog, public, pg_temp")).toEqual([]);
  });

  // Asked of the migrated template: a database made from a template does not copy its privileges.
  it("lets no application role make a temporary table", async () => {
    const r = await client.query<{ role: string; temp: boolean }>(
      "SELECT r AS role, has_database_privilege(r, $1, 'TEMPORARY') AS temp FROM unnest(ARRAY['ofrecord_app', 'ofrecord_sql']) r ORDER BY r",
      [new URL(templateUrl() as string).pathname.slice(1)],
    );
    expect(r.rows).toEqual([
      { role: "ofrecord_app", temp: false },
      { role: "ofrecord_sql", temp: false },
    ]);
  });

  // A SQL function with a SET clause is planned again on every call; PL/pgSQL plans once per connection.
  it("holds no SQL-language function, so no policy plans a body per call", async () => {
    const r = await client.query<{ proname: string }>(
      "SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang WHERE n.nspname = 'public' AND l.lanname = 'sql'",
    );
    expect(r.rows.map((f) => f.proname)).toEqual([]);
  });

  it.each(tableNames)("grants ofrecord_sql nothing on %s", async (table) => {
    for (const priv of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
      expect(await privilege(client, "ofrecord_sql", table, priv)).toBe(false);
    }
    for (const priv of ["SELECT", "INSERT", "UPDATE"]) {
      expect(await anyColumn(client, "ofrecord_sql", table, priv)).toBe(false);
    }
  });
});

/**
 * The tables named after FROM or JOIN in the bodies of `roots`, and of every function in `bodies`
 * they call, to the end of their calls: what pg_depend does not follow into a function.
 */
/**
 * The policies whose own condition, USING or WITH CHECK, names their own table after FROM or JOIN,
 * as `table.policy`. A policy's reads through a function are not followed: Postgres refuses such a
 * policy at the first query, as it recurses.
 */
async function policiesNamingOwnTable(client: Client): Promise<string[]> {
  const policies = await client.query<{ tbl: string; policy: string; text: string }>(
    `SELECT c.relname AS tbl, po.polname AS policy,
            concat_ws(' ', pg_get_expr(po.polqual, po.polrelid), pg_get_expr(po.polwithcheck, po.polrelid)) AS text
       FROM pg_policy po JOIN pg_class c ON c.oid = po.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' ORDER BY 1, 2`,
  );
  return policies.rows
    .filter((p) =>
      [...p.text.matchAll(/\b(?:FROM|JOIN)\s+(?:public\.)?"?([a-z_]+)"?/gi)].some(
        (m) => (m[1] ?? "").toLowerCase() === p.tbl,
      ),
    )
    .map((p) => `${p.tbl}.${p.policy}`);
}

function tablesNamedBy(roots: string[], bodies: Map<string, string>): Set<string> {
  const tables = new Set<string>(tableNames);
  const named = new Set<string>();
  const seen = new Set<string>();
  const queue = [...roots];
  const words = (body: string, pattern: RegExp) =>
    [...body.matchAll(pattern)].map((m) => (m[1] ?? "").toLowerCase());
  for (let fn = queue.pop(); fn !== undefined; fn = queue.pop()) {
    if (seen.has(fn)) continue;
    seen.add(fn);
    const body = bodies.get(fn) ?? "";
    for (const t of words(body, /\b(?:FROM|JOIN)\s+(?:public\.)?"?([a-z_]+)"?/gi))
      if (tables.has(t)) named.add(t);
    queue.push(...words(body, /\b([a-z_]+)\s*\(/gi).filter((f) => bodies.has(f)));
  }
  return named;
}
