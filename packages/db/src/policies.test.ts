import { getTableConfig } from "drizzle-orm/pg-core";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TableName, tableNames } from "./grants.ts";
import {
  type Command,
  classPolicy,
  columnsOf,
  eventSubjectRules,
  fileReferences,
  grantShape,
  ownerScopes,
  type PolicySpec,
  policyCommands,
  policyExtras,
  READ_ALL,
  RECORDS_ROLE,
  recordsAccess,
  recordsReads,
  SCOPE_READERS,
  tableConfig,
  tablePolicies,
} from "./policies.ts";
import { connectOwner, databaseUrl } from "./testing/connect.ts";
import { subjectRuledKinds } from "./testing/oracle.ts";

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
 * The migrated database holds what grants.ts and policies.ts declare, read from the declarations
 * themselves, not through the renderer: catalog.test.ts compares the migrations with the rendering,
 * so a fault in the renderer would pass it on both sides. Every policy is one permissive policy per
 * declared command, `TO public`, or `TO ofrecord_records` for the records role's; a policy under any
 * other name, a `sql/` file's included, is refused; and each role holds exactly its declared grants.
 */
describe.skipIf(!databaseUrl())("policies and grants as declared", () => {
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

  it.each(tableNames)(
    "%s grants the records role exactly the reads and writes it declares",
    async (table) => {
      const access = recordsAccess[table];
      // What `recordsReads` lists, whole or by the lookup's columns (db C-14), and nothing else.
      const reads = recordsReads.includes(table);
      const onTable = await client.query<{ privilege_type: string }>(
        "SELECT x.privilege_type FROM pg_class c, aclexplode(c.relacl) x WHERE c.oid = ('public.' || $1)::regclass AND x.grantee = $2::regrole",
        [table, RECORDS_ROLE],
      );
      const writes = (access?.commands ?? []).filter((c) => c === "insert" || c === "delete");
      expect(onTable.rows.map((r) => r.privilege_type).sort()).toEqual(
        [
          ...(reads && !access?.readColumns ? ["SELECT"] : []),
          ...writes.map((c) => c.toUpperCase()),
        ].sort(),
      );
      const onColumns = await client.query<{ attname: string; privilege_type: string }>(
        "SELECT a.attname, x.privilege_type FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = ('public.' || $1)::regclass AND x.grantee = $2::regrole",
        [table, RECORDS_ROLE],
      );
      expect(onColumns.rows.map((r) => `${r.privilege_type} ${r.attname}`).sort()).toEqual(
        [
          ...(reads ? (access?.readColumns ?? []).map((c) => `SELECT ${c}`) : []),
          ...(access?.updateColumns ?? []).map((c) => `UPDATE ${c}`),
        ].sort(),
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
});

/**
 * The parentheses' depth after each character of `s`, or null inside a string literal: a quote
 * opens or closes one, so `''`, its escaped quote, closes and reopens it, and nothing inside one is
 * a parenthesis or a joiner (PR 3 review N1).
 */
function depths(s: string): (number | null)[] {
  const out: (number | null)[] = [];
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "'") quoted = !quoted;
    else if (!quoted && s[i] === "(") depth++;
    else if (!quoted && s[i] === ")") depth--;
    out.push(quoted || s[i] === "'" ? null : depth);
  }
  return out;
}

/** The top-level branches of a condition joined by `joiner`, outer parentheses removed. */
function split(condition: string, joiner: " OR " | " AND "): string[] {
  const unwrap = (s: string): string => {
    const closed = depths(s).some((d, i) => d === 0 && i < s.length - 1);
    return !closed && s.startsWith("(") ? unwrap(s.slice(1, -1)) : s;
  };
  const at = depths(condition);
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < condition.length; i++) {
    if (at[i] === 0 && condition.startsWith(joiner, i)) {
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

/**
 * The top-level branches of `extra` that do not narrow `original`, its class's condition: a branch
 * kept, a kept branch narrowed as `(...) AND (kept)`, the read_all branch beside the Project
 * branch, whose Projects are among the visible ones, or a branch with a conjunct whose own branches
 * each narrow, as a rule written once before its scopes is, all narrow.
 */
function addedBranches(extra: string, original: string | undefined): string[] {
  const branches = split(extra, " OR ");
  // The whole extra narrowed as `(...) AND (class)`; AND binds tighter than OR, so only when it is
  // one branch: `WIDE OR x AND (class)` ends the same way and widens.
  if (original !== undefined && branches.length === 1 && extra.endsWith(` AND (${original})`))
    return [];
  const kept = original === undefined ? [] : split(original, " OR ");
  const narrows = (b: string): boolean =>
    kept.some((k) => b === k || b.endsWith(` AND (${k})`)) ||
    (b === READ_ALL && kept.includes(PROJECTS_BRANCH)) ||
    split(b, " AND ").some((c) => {
      const inner = split(c, " OR ");
      return inner.length > 1 && inner.every(narrows);
    });
  return branches.filter((b) => !narrows(b));
}

/** Extras that widen access for a bound session, each reviewed. */
const reviewedWidenings: Record<string, string> = {
  "organizations.update":
    "The self class updates nothing; the home Organization is found at home and renamed only by whoever manages it, in the new row's check, so a refused rename raises instead of matching no row (wave 7, SA-8; owner, 2026-11-07).",
  "roles.update":
    "The organization class updates nothing; a Role is found at home and its export switched only by whoever manages the Organization, in the new row's check, so a refused change raises instead of matching no row, the trigger keeping every other permission (owner, 27 October and 2026-11-07).",
  "organization_settings.update":
    "The organization class updates nothing; an Organization's settings are found at home, as the home class finds a row, and written only by whoever manages it, in the new row's check, so a refused change raises instead of matching no row (db C-4).",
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
  "view_favorites.delete":
    "The home class deletes nothing; a reader removes their own favorite View by deleting its row, and the System Actor removes every reader's of a View deleted or made private (wave 6).",
  "view_subscriptions.delete":
    "The home class deletes nothing; a reader unsubscribes from a View by deleting its row, and the System Actor removes every reader's of a View deleted or made private (wave 6).",
  "view_favorites.select":
    "The System Actor reads every reader's favorite of a View it removes, deleted or made private (wave 6).",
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

  it("tells a narrowing from a widening that ends as one does (db B-10)", () => {
    expect(addedBranches("x AND (HOME)", "HOME")).toEqual([]);
    expect(addedBranches("(x) AND (a OR b)", "a OR b")).toEqual([]);
    expect(addedBranches("(s) AND ((a) OR (y AND (b)))", "a OR b")).toEqual([]);
    // AND binds tighter than OR: this is WIDE, or x at home.
    expect(addedBranches("WIDE OR x AND (HOME)", "HOME")).toEqual(["WIDE"]);
    // A parenthesis or a joiner inside a string literal, its quote escaped or not, is text.
    expect(addedBranches("t LIKE '(%' OR WIDE OR x AND (HOME)", "HOME")).toEqual([
      "t LIKE '(%'",
      "WIDE",
    ]);
    expect(split("t = 'it''s (a OR b' OR u", " OR ")).toEqual(["t = 'it''s (a OR b'", "u"]);
    expect(addedBranches("(s) AND (a OR WIDE)", "a OR b")).toEqual(["(s) AND (a OR WIDE)"]);
  });

  it.each(extras)(
    "%s narrows its class or adds branches for unbound or worker sessions only",
    (name, table, command, spec) => {
      if (name in reviewedWidenings) return;
      const base: PolicySpec = classPolicy(table)[command as Command] ?? {};
      for (const key of ["using", "check"] as const) {
        const extra = spec[key];
        if (extra === undefined) continue;
        expect(
          addedBranches(extra, base[key]).filter((b) => !unboundOrWorker(b)),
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

describe("the columns a guard names (review S4)", () => {
  it("refuses a frozen or set-once column the table lacks, rather than guarding nothing", () => {
    expect(() => columnsOf("pages", ["document_idd"], "setOnce")).toThrow(
      "grants.ts names pages.document_idd in setOnce, a column pages lacks.",
    );
    expect(() => columnsOf("attribute_values", ["enforced_unique", "uniq"], "freeze")).toThrow(
      "grants.ts names attribute_values.uniq in freeze, a column attribute_values lacks.",
    );
    expect(columnsOf("pages", ["document_id"], "setOnce")).toEqual(["document_id"]);
  });
});

describe("policy text", () => {
  /** Every policy for everyone, as rendered, by `{table}.{command}`. */
  const rendered = tableNames.flatMap((table) =>
    Object.entries(tablePolicies(table)).map(
      ([command, spec]) =>
        [`${table}.${command}`, `${spec.using ?? ""} ${spec.check ?? ""}`] as const,
    ),
  );

  it("reads through its subject's rule exactly the event kinds the oracle does (ADR 0011)", () => {
    const ruled = eventSubjectRules
      .filter(([, condition]) => condition !== SCOPE_READERS)
      .map(([kind]) => kind);
    expect([...ruled].sort()).toEqual([...subjectRuledKinds].sort());
  });

  it("reads the grant tables only through the session functions", () => {
    // Who holds what is decided once, in sql/session.sql, so a fix there reaches every policy.
    expect(
      rendered.filter(([, text]) => /\brole_grants\b/.test(text)).map(([name]) => name),
    ).toEqual([]);
  });
});

/** Why a row's reference to another Project-scoped row is not one of its owners. */
const WITHIN_CASE =
  "another row of the row's own Case, written by the engine under the Case's lock";
const COPIED = "copied from its owner, which the owner scope compares (db C-8)";
const CURRENT = "its own current Version or head, one the Version's owner scope ties to it";
const EARLIER = "an earlier Version or revision of the same definition or page, which owns both";
const VERSION = "the Version of the Process or Form its owner names, written by the engine";
const ORGANIZATION =
  "may be the Organization's, in no Project; not yet an owner marked or_organization (a later step), so the database does not match its Project";
const ATTENDEE = "an attendee of the row's own Meeting, which owns both";
const OWN_DRAFT = "its owner's Draft, which may be about no Case, read only by its owner";
const MEETING = "a Meeting of the row's Organization, which may be about other Cases too";
const CITED = "a Document or Version the row cites, read under the writer's own policies";

/**
 * Every key from a Project-scoped table to another that is not an owner in `ownerScopes`, with its
 * reason (db D-3). Read from Drizzle's foreign keys, so a new key is either an owner or a reviewed
 * line here.
 */
const notOwners: Record<string, string> = {
  "object_namings.attribute_id": ORGANIZATION,
  "attribute_archive_periods.attribute_id": ORGANIZATION,
  "attribute_values.attribute_id":
    "may be the Organization's; held per statement by attribute_values_check_scope, which a row trigger would repeat",
  "attribute_values.history_id": WITHIN_CASE,
  "import_jobs.object_id": ORGANIZATION,
  "processes.object_id": ORGANIZATION,
  "processes.current_version_id": CURRENT,
  "process_versions.restored_from_version_id": EARLIER,
  "cases.process_version_id": VERSION,
  "cases.record_id": ORGANIZATION,
  "cases.intake_form_response_id": "the response that started it, written by start-case with it",
  "case_requirements.created_by_history_id": WITHIN_CASE,
  "case_requirements.closed_by_history_id": WITHIN_CASE,
  "assignments.case_requirement_id": WITHIN_CASE,
  "assignments.completed_by_history_id": WITHIN_CASE,
  "documents.current_version_id": CURRENT,
  "forms.current_version_id": CURRENT,
  "form_versions.restored_from_version_id": EARLIER,
  "form_responses.form_version_id": VERSION,
  "evidence.case_requirement_id": WITHIN_CASE,
  "evidence.document_id": CITED,
  "evidence.document_version_id": CITED,
  "evidence.form_response_id": WITHIN_CASE,
  "evidence.supersedes_evidence_id": WITHIN_CASE,
  "evidence.history_id": WITHIN_CASE,
  "policies.current_version_id": CURRENT,
  "policy_versions.restored_from_version_id": EARLIER,
  "case_history.process_version_id": VERSION,
  "delivery_failures.notification_id": "the notice of its own Assignment, written by the System",
  "decisions.case_requirement_id": WITHIN_CASE,
  "decisions.history_id": WITHIN_CASE,
  "decisions.superseded_by_history_id": WITHIN_CASE,
  "decisions.reconfirms_decision_id": WITHIN_CASE,
  "check_runs.process_version_id": VERSION,
  "check_runs.case_requirement_id": WITHIN_CASE,
  "check_runs.decision_id": WITHIN_CASE,
  "audit_package_cases.audit_package_id": "its package, written by the package's own job with it",
  "audit_package_renewals.audit_package_id":
    "its package, appended by the renewal job, which reads the package first",
  "comments.parent_comment_id": "the thread it replies to, which the service reads on its Case",
  "comment_versions.case_id": COPIED,
  "comment_versions.record_id": COPIED,
  "comment_resolutions.case_id": COPIED,
  "comment_resolutions.record_id": COPIED,
  "view_tabs.process_id": "the Process a pinned tab names, read in its View's Project",
  "view_tabs.record_id": ORGANIZATION,
  "draft_outcomes.draft_id": OWN_DRAFT,
  "query_runs.replays_run_id": "an earlier run of the same reader, read under their policies",
  "case_briefs.draft_id": OWN_DRAFT,
  "case_briefs.meeting_id": MEETING,
  "case_briefs.source_meeting_id": MEETING,
  "case_opens.assignment_id": WITHIN_CASE,
  "case_opens.document_id": CITED,
  "case_opens.document_version_id": CITED,
  "pages.head_revision_id": CURRENT,
  "pages.document_id": "the Document a page froze into, made by the freeze in the page's Project",
  "pages.meeting_id": MEETING,
  "page_revisions.case_id": COPIED,
  "page_revisions.base_revision_id": EARLIER,
  "page_revisions.restored_from_revision_id": EARLIER,
  "page_revisions.draft_id": OWN_DRAFT,
  "context_items.author_party_id": ORGANIZATION,
  "context_links.context_item_id":
    "a second person's tie names an item they cannot read yet, whose id is its key's",
  "meeting_consent_events.attendee_id": ATTENDEE,
  "transcript_segments.excluded_attendee_id": ATTENDEE,
};

describe("owner scopes", () => {
  it("makes every key between Project-scoped tables an owner or a reviewed exception (db D-3)", () => {
    const scoped = (t: string) =>
      tableConfig(t as TableName).columns.some((c) => c.name === "project_id");
    const keys = tableNames.filter(scoped).flatMap((table) =>
      tableConfig(table)
        .foreignKeys.map((fk) => fk.reference())
        .filter((r) => scoped(getTableConfig(r.foreignTable).name))
        .flatMap((r) => r.columns.map((c) => c.name).filter((c) => c !== "organization_id"))
        .map((column) => ({ table, column })),
    );
    const owned = ({ table, column }: { table: TableName; column: string }) =>
      ownerScopes[table]?.some(([c]) => c === column) ?? false;
    expect(keys.length).toBeGreaterThan(100);
    expect(
      keys
        .filter((k) => !owned(k))
        .map(({ table, column }) => `${table}.${column}`)
        .sort(),
    ).toEqual(Object.keys(notOwners).sort());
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
