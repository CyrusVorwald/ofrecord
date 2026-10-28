import { getTableConfig } from "drizzle-orm/pg-core";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TableName, tableNames } from "./grants.ts";
import {
  type Command,
  classPolicy,
  fileReferences,
  grantShape,
  ownerScopes,
  type PolicySpec,
  policyCommands,
  policyExtras,
  READ_ALL,
  RECORDS_ROLE,
  recordsAccess,
  recordsPolicy,
  renderPolicy,
  renderTriggers,
  tableConfig,
  tablePolicies,
} from "./policies.ts";
import { connectOwner, databaseUrl } from "./testing/connect.ts";

interface PolicyRow {
  policyname: string;
  cmd: string;
  permissive: string;
  roles: string[];
  qual: string | null;
  with_check: string | null;
}

/** How one policy differs from its rendering: its name, command, kind, and role. */
function policyMismatch(p: PolicyRow, expected: string[], records: string[]): string[] {
  const out: string[] = [];
  const role = records.includes(p.policyname) ? RECORDS_ROLE : "public";
  const command = p.policyname.slice(p.policyname.lastIndexOf("_") + 1);
  if (!expected.includes(p.policyname)) out.push(`${p.policyname} is not rendered`);
  else if (p.cmd !== command.toUpperCase()) out.push(`${p.policyname} is for ${p.cmd}`);
  if (p.permissive !== "PERMISSIVE") out.push(`${p.policyname} is ${p.permissive}`);
  if (p.roles.join() !== role) out.push(`${p.policyname} is for ${p.roles.join()}`);
  return out;
}

/**
 * The database equals the rendering in policies.ts: every migration, hand-written or pasted, is
 * compared through Postgres's own deparse, so spacing and parentheses never matter.
 *
 * Before narrowing a policy: an UPDATE policy's USING also filters `FOR UPDATE`, `FOR NO KEY
 * UPDATE`, `FOR SHARE` and `FOR KEY SHARE` locks, so on a table the service locks as the caller a
 * stricter USING hides the row from the lock's read with no error. There USING stays at row
 * visibility, and a rule on the caller's permission or on which column changes is a BEFORE UPDATE
 * trigger comparing OLD and NEW (ADR 0008, section 2).
 */
describe.skipIf(!databaseUrl())("policies and grants as rendered", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connectOwner();
  });
  afterAll(async () => {
    await client?.end();
  });

  const policies = async (table: string, prefix?: string) =>
    (
      await client.query<PolicyRow>(
        `SELECT policyname, cmd, permissive, roles::text[] AS roles, qual, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = $1${prefix === undefined ? "" : " AND policyname LIKE $2"} ORDER BY policyname`,
        prefix === undefined ? [table] : [table, `${prefix}%`],
      )
    ).rows;

  /**
   * How every policy on the table, whatever its name, differs from one permissive policy for
   * everyone per rendered command, named `{table}_{command}`. An extra permissive policy widens
   * access, so any policy the rendering does not name is a difference.
   */
  async function policyMismatches(table: TableName): Promise<string[]> {
    const found = await policies(table);
    const records = (recordsAccess[table]?.commands ?? []).map((c) => `${table}_records_${c}`);
    const expected = [...policyCommands(table).map((c) => `${table}_${c}`), ...records];
    const out = found.flatMap((p) => policyMismatch(p, expected, records));
    for (const name of expected) {
      if (!found.some((p) => p.policyname === name)) out.push(`${name} is missing`);
    }
    return out;
  }

  it.each(tableNames)(
    "%s carries exactly one permissive policy per rendered command",
    async (table) => {
      expect(await policyMismatches(table)).toEqual([]);
    },
  );

  it("notices a stray policy under any name", async () => {
    await client.query("BEGIN");
    try {
      await client.query(
        'CREATE POLICY allow_all ON "cases" AS RESTRICTIVE TO ofrecord_app USING (true)',
      );
      expect(await policyMismatches("cases")).toEqual([
        "allow_all is not rendered",
        "allow_all is RESTRICTIVE",
        "allow_all is for ofrecord_app",
      ]);
    } finally {
      await client.query("ROLLBACK");
    }
  });

  it.each(tableNames)("%s policies deparse as rendered", async (table) => {
    await client.query("BEGIN");
    try {
      for (const [command, spec] of Object.entries(tablePolicies(table))) {
        await client.query(
          renderPolicy(table, `render_probe_${command}`, command as never, spec).replace(/;$/, ""),
        );
      }
      for (const command of recordsAccess[table]?.commands ?? []) {
        const name = `render_probe_records_${command}`;
        await client.query(
          renderPolicy(table, name, command, recordsPolicy(command, table), RECORDS_ROLE).replace(
            /;$/,
            "",
          ),
        );
      }
      const probes = await policies(table, "render_probe_");
      const actual = (await policies(table)).filter(
        (p) => !p.policyname.startsWith("render_probe_"),
      );
      expect(probes).toHaveLength(actual.length);
      for (const probe of probes) {
        const command = probe.policyname.slice("render_probe_".length);
        const real = actual.find((p) => p.policyname === `${table}_${command}`);
        expect(real, `${table}_${command}`).toBeDefined();
        expect(real?.qual, `${table}_${command} USING`).toBe(probe.qual);
        expect(real?.with_check, `${table}_${command} WITH CHECK`).toBe(probe.with_check);
      }
    } finally {
      await client.query("ROLLBACK");
    }
  });

  it.each(tableNames)(
    "%s grants the records role reading and exactly its writes",
    async (table) => {
      const access = recordsAccess[table];
      const onTable = await client.query<{ privilege_type: string }>(
        "SELECT x.privilege_type FROM pg_class c, aclexplode(c.relacl) x WHERE c.oid = ('public.' || $1)::regclass AND x.grantee = $2::regrole",
        [table, RECORDS_ROLE],
      );
      const writes = (access?.commands ?? []).filter((c) => c === "insert" || c === "delete");
      expect(onTable.rows.map((r) => r.privilege_type).sort()).toEqual(
        ["SELECT", ...writes.map((c) => c.toUpperCase())].sort(),
      );
      const onColumns = await client.query<{ attname: string; privilege_type: string }>(
        "SELECT a.attname, x.privilege_type FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = ('public.' || $1)::regclass AND x.grantee = $2::regrole",
        [table, RECORDS_ROLE],
      );
      expect(onColumns.rows.map((r) => `${r.privilege_type} ${r.attname}`).sort()).toEqual(
        (access?.updateColumns ?? []).map((c) => `UPDATE ${c}`).sort(),
      );
    },
  );

  it.each(tableNames)("%s grants ofrecord_app exactly its shape", async (table) => {
    const shape = grantShape(table);
    const onTable = await client.query<{ privilege_type: string }>(
      "SELECT x.privilege_type FROM pg_class c, aclexplode(c.relacl) x WHERE c.oid = ('public.' || $1)::regclass AND x.grantee = 'ofrecord_app'::regrole",
      [table],
    );
    expect(onTable.rows.map((r) => r.privilege_type).sort()).toEqual([...shape.table].sort());
    const onColumns = await client.query<{ attname: string; privilege_type: string }>(
      "SELECT a.attname, x.privilege_type FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = ('public.' || $1)::regclass AND x.grantee = 'ofrecord_app'::regrole",
      [table],
    );
    expect(onColumns.rows.every((r) => r.privilege_type === "UPDATE")).toBe(true);
    expect(onColumns.rows.map((r) => r.attname).sort()).toEqual([...shape.updateColumns].sort());
  });

  it("carries exactly the rendered owner-scope, frozen-columns, and updated_at triggers, enabled", async () => {
    const r = await client.query<{ tgenabled: string; def: string }>(
      `SELECT t.tgenabled, pg_get_triggerdef(t.oid) AS def FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND NOT t.tgisinternal
          AND t.tgfoid IN ('public.enforce_owner_scope'::regproc, 'public.guard_frozen_columns'::regproc,
                          'public.set_updated_at'::regproc)`,
    );
    expect(r.rows.every((row) => row.tgenabled === "O")).toBe(true);
    expect(r.rows.map((row) => row.def.replace(/ ON public\.(\w+) /, ' ON "$1" ')).sort()).toEqual(
      tableNames
        .flatMap(renderTriggers)
        .map((s) => s.replace(/;$/, ""))
        .sort(),
    );
  });
});

/** The top-level branches of a condition joined by `joiner`, outer parentheses removed. */
function split(condition: string, joiner: " OR " | " AND "): string[] {
  const unwrap = (s: string): string => {
    let depth = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "(") depth++;
      else if (s[i] === ")") depth--;
      if (depth === 0 && i < s.length - 1) return s;
    }
    return s.startsWith("(") ? unwrap(s.slice(1, -1)) : s;
  };
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < condition.length; i++) {
    if (condition[i] === "(") depth++;
    else if (condition[i] === ")") depth--;
    else if (depth === 0 && condition.startsWith(joiner, i)) {
      out.push(unwrap(condition.slice(start, i)));
      start = i + joiner.length;
    }
  }
  out.push(unwrap(condition.slice(start)));
  return out;
}

const PROJECTS_BRANCH = "project_id = ANY((SELECT visible_project_ids())::uuid[])";

/**
 * A branch only an unbound session or the worker can satisfy, or none (`false`, what only the
 * records role's own policy opens); `split` unwraps the worker test.
 */
const unboundOrWorker = (branch: string) =>
  split(branch, " AND ").some(
    (c) =>
      c === "false" || c === "(SELECT app_actor_id()) IS NULL" || c === "SELECT app_is_worker()",
  );

/** Extras that widen access for a bound session, each reviewed. */
const reviewedWidenings: Record<string, string> = {
  "organizations.update":
    "The self class updates nothing; whoever manages the home Organization renames it, and no one else (wave 7, SA-8).",
  "roles.update":
    "The organization class updates nothing; whoever manages the home Organization switches export on its Roles, the trigger keeping every other permission (owner, 27 October).",
  "organization_settings.update":
    "The organization class updates nothing; an Organization updates its own settings, as the home class does.",
  "role_grants.select":
    "A session reads its own Member's grants, which its visible Projects come from.",
  "permission_modes.delete":
    "The home class deletes nothing; a layer clears its mode for a channel by deleting its row, under the same condition it reads it by.",
  "join_domains.delete":
    "The home class deletes nothing; whoever manages the Organization removes a domain people join by (owner, 22 October).",
  "unsent_texts.delete":
    "The home class deletes nothing; a person deletes their own unsent words, as sending or clearing them does (wave 4).",
  "view_preferences.delete":
    "The home class deletes nothing; a reader resets their own display of a list by deleting its row, under the condition they read it by (wave 6).",
  "case_reminders.delete":
    "The home class deletes nothing; a Member removes their own reminder about a Case by deleting its row, and the System Actor deletes it when its time comes (wave 7, IW-7).",
  "view_favourites.delete":
    "The home class deletes nothing; a reader removes their own favourite View by deleting its row, and the System Actor removes every reader's of a View deleted or made private (wave 6).",
  "view_subscriptions.delete":
    "The home class deletes nothing; a reader unsubscribes from a View by deleting its row, and the System Actor removes every reader's of a View deleted or made private (wave 6).",
  "view_favourites.select":
    "The System Actor reads every reader's favourite of a View it removes, deleted or made private (wave 6).",
  "import_jobs.select":
    "Narrows the class to an import's importer, the System Actor, and those who may import and read every record (wave 7, review B4), and adds the worker, which empties and deletes old imports.",
  "import_jobs.update":
    "Narrows the class as import_jobs.select does, and adds the worker, which empties an applied import's copy of its file once its Undo is over (wave 7, review S7).",
  "view_subscriptions.select":
    "The System Actor reads every subscription to a View, to judge each change against it (wave 6).",
  "view_tabs.delete":
    "The project class deletes nothing; unpinning a View deletes its tab, by whoever may share a View (wave 6).",
  "idempotency_keys.delete":
    "The home class deletes nothing; an Organization deletes its in-flight and expired responses.",
  "project_audit_watches.delete":
    "The project class deletes nothing; turning a single audit watch off deletes its row, by whoever manages the Project.",
  "actors.update":
    "An External Participant's Actor is disabled and brought back in its home Organization, an App's is disabled by an administrator, and a Member renames only their own (2; wave 7).",
  "pending_uploads.select":
    "The System Actor reads back the upload it reserved for an External Participant (2).",
  "pending_uploads.insert":
    "The System Actor reserves an External Participant's upload under its own session (2).",
  "pending_uploads.update":
    "The System Actor confirms the upload it reserved for an External Participant (2).",
  "check_runs.insert":
    "The System Actor writes the Check runs of an External Participant's upload, recorded as theirs, under its own session (2).",
  "audit_packages.select":
    "A package's requester reads it in a visible Project whatever Cases they read; a package of several has no own-Case branch.",
};

describe("policy extras", () => {
  const extras = Object.entries(policyExtras).flatMap(([table, commands]) =>
    Object.entries(commands ?? {}).map(
      ([command, spec]) => [`${table}.${command}`, table as TableName, command, spec] as const,
    ),
  );

  it("tells branches apart at the top level only", () => {
    expect(split("((a OR b) AND (c)) OR d", " OR ")).toEqual(["(a OR b) AND (c)", "d"]);
    expect(split("a OR (b OR c) OR (d AND e)", " OR ")).toEqual(["a", "b OR c", "d AND e"]);
    expect(split("(a) AND (b)", " AND ")).toEqual(["a", "b"]);
    expect(unboundOrWorker("(SELECT app_is_worker()) AND expires_at < now()")).toBe(true);
    expect(unboundOrWorker("(SELECT app_actor_id()) IS NULL AND x = y")).toBe(true);
    expect(unboundOrWorker("organization_id = (SELECT session_organization_id())")).toBe(false);
  });

  it.each(extras)(
    "%s narrows its class or adds branches for unbound or worker sessions only",
    (name, table, command, spec) => {
      if (name in reviewedWidenings) return;
      const base: PolicySpec = classPolicy(table)[command as Command] ?? {};
      for (const key of ["using", "check"] as const) {
        const extra = spec[key];
        const original = base[key];
        if (extra === undefined) continue;
        if (original !== undefined && extra.endsWith(` AND (${original})`)) continue;
        const kept = original === undefined ? [] : split(original, " OR ");
        // A branch kept, a kept branch narrowed as `(...) AND (kept)`, or the read_all branch
        // beside the Project branch, whose Projects are among the visible ones.
        const narrows = (b: string) =>
          kept.some((k) => b === k || b.endsWith(` AND (${k})`)) ||
          (b === READ_ALL && kept.includes(PROJECTS_BRANCH));
        const added = split(extra, " OR ").filter((b) => !narrows(b));
        expect(
          added.filter((b) => !unboundOrWorker(b)),
          `${name} ${key}`,
        ).toEqual([]);
      }
    },
  );

  it.each(Object.keys(policyExtras) as TableName[])(
    "%s overrides only commands it carries a policy for",
    (table) => {
      const commands = policyCommands(table);
      for (const command of Object.keys(policyExtras[table] ?? {})) {
        expect(commands, `${table} ${command}`).toContain(command);
      }
    },
  );

  it("reviews only widenings that exist", () => {
    const names = new Set<string>(extras.map(([name]) => name));
    expect(Object.keys(reviewedWidenings).filter((n) => !names.has(n))).toEqual([]);
  });
});

describe("owner scopes", () => {
  it("scopes every Project-scoped table that names a Case, Assignment, Record, or Document", () => {
    const owners = ["case_id", "assignment_id", "record_id", "document_id", "document_version_id"];
    const cols = (t: TableName) => tableConfig(t).columns.map((c) => c.name);
    const scoped = tableNames.filter(
      (t) => cols(t).includes("project_id") && cols(t).some((c) => owners.includes(c)),
    );
    expect(scoped).toEqual(expect.arrayContaining(["assignments", "magic_links", "notifications"]));
    expect(scoped.filter((t) => !ownerScopes[t])).toEqual([]);
  });
});

describe("file references", () => {
  it("names every table with a key to files", () => {
    const referencing = tableNames.flatMap((table) =>
      tableConfig(table)
        .foreignKeys.map((fk) => fk.reference())
        .filter((r) => getTableConfig(r.foreignTable).name === "files")
        .map((r) => `${table}.${r.columns.map((c) => c.name).join(",")}`),
    );
    expect(referencing.sort()).toEqual(
      fileReferences.map((t) => `${t}.organization_id,file_id`).sort(),
    );
  });
});
