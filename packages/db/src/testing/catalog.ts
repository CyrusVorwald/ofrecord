import type { PoolClient } from "pg";

/**
 * Everything the migrations make that a database could differ by, one line per object, each naming
 * its object, sorted: the catalog test compares two databases' lists. Columns are named, never
 * numbered, and dropped ones left out, so a column a later migration appended equals one Drizzle
 * declares mid-table. Internal triggers, whose names carry OIDs, are left out; the foreign keys
 * they serve are compared as constraints. Classes OfRecord has none of (default privileges, rules,
 * event triggers, types, extended statistics, publications, comments) are listed too, so they stay
 * empty. Roles belong to the cluster: two databases on one cluster always agree on them, so only a
 * comparison across clusters proves them.
 */
export async function catalogOf(client: Pick<PoolClient, "query">): Promise<string[]> {
  const lines: string[] = [];
  for (const [kind, sql] of QUERIES) {
    const { rows } = await client.query<{ line: string }>(sql);
    for (const r of rows) lines.push(`${kind} ${r.line}`);
  }
  return lines.sort();
}

/** Where two catalogs differ: the lines only `a` has, prefixed `-`, and only `b` has, `+`. */
export function catalogDiff(a: readonly string[], b: readonly string[]): string[] {
  const inA = new Set(a);
  const inB = new Set(b);
  return [
    ...a.filter((l) => !inB.has(l)).map((l) => `- ${l}`),
    ...b.filter((l) => !inA.has(l)).map((l) => `+ ${l}`),
  ];
}

/** The project's schemas: not the system's, nor `drizzle`, where the migrator keeps its journal. */
const PROJECT =
  "n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast', 'drizzle') AND n.nspname NOT LIKE 'pg_temp%' AND n.nspname NOT LIKE 'pg_toast_temp%'";
/** Project objects: not an extension's, which the extension's version already names. */
const NOT_EXTENSION = (oid: string, catalog: string) =>
  `NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = '${catalog}'::regclass AND d.objid = ${oid} AND d.deptype = 'e')`;
/** The drizzle schema's own bookkeeping, which records when each migration ran. */
const NOT_JOURNAL = "c.relname NOT LIKE '__drizzle_migrations%'";

const QUERIES: readonly (readonly [string, string])[] = [
  [
    "schema",
    `SELECT n.nspname || ' owner=' || pg_get_userbyid(n.nspowner) || ' acl=' || coalesce(n.nspacl::text, '') AS line
       FROM pg_namespace n WHERE ${PROJECT}`,
  ],
  [
    "database",
    `SELECT 'acl=' || coalesce(datacl::text, '') AS line FROM pg_database WHERE datname = current_database()
     UNION ALL
     SELECT 'setting role=' || coalesce(pg_get_userbyid(s.setrole), '') || ' ' || array_to_string(s.setconfig, ',')
       FROM pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase WHERE d.datname = current_database()`,
  ],
  [
    "extension",
    `SELECT e.extname || ' ' || e.extversion || ' schema=' || n.nspname AS line
       FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace`,
  ],
  [
    "relation",
    `SELECT n.nspname || '.' || c.relname || ' kind=' || c.relkind::text || ' rls=' || c.relrowsecurity
            || ' force=' || c.relforcerowsecurity || ' persistence=' || c.relpersistence::text
            || ' options=' || coalesce(c.reloptions::text, '') || ' owner=' || pg_get_userbyid(c.relowner)
            || ' acl=' || coalesce(c.relacl::text, '') AS line
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${PROJECT} AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f') AND ${NOT_JOURNAL}`,
  ],
  [
    "column",
    `SELECT n.nspname || '.' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
            || ' notnull=' || a.attnotnull || ' default=' || coalesce(pg_get_expr(ad.adbin, ad.adrelid), '')
            || ' generated=' || a.attgenerated::text || ' identity=' || a.attidentity::text
            || ' collation=' || coalesce(co.collname, '') || ' statistics=' || coalesce(a.attstattarget::text, '')
            || ' acl=' || coalesce(a.attacl::text, '') AS line
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
       LEFT JOIN pg_collation co ON co.oid = a.attcollation AND a.attcollation <> 0 AND co.collname <> 'default'
      WHERE ${PROJECT} AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND a.attnum > 0 AND NOT a.attisdropped AND ${NOT_JOURNAL}`,
  ],
  [
    "constraint",
    `SELECT n.nspname || '.' || c.relname || '.' || co.conname || ' ' || pg_get_constraintdef(co.oid) AS line
       FROM pg_constraint co JOIN pg_class c ON c.oid = co.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${PROJECT} AND ${NOT_JOURNAL}`,
  ],
  [
    "index",
    `SELECT pg_get_indexdef(i.indexrelid) AS line
       FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${PROJECT} AND ${NOT_JOURNAL}`,
  ],
  [
    "sequence",
    `SELECT n.nspname || '.' || c.relname || ' ' || format_type(s.seqtypid, NULL) || ' start=' || s.seqstart
            || ' increment=' || s.seqincrement || ' min=' || s.seqmin || ' max=' || s.seqmax
            || ' cache=' || s.seqcache || ' cycle=' || s.seqcycle AS line
       FROM pg_sequence s JOIN pg_class c ON c.oid = s.seqrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${PROJECT} AND ${NOT_JOURNAL}`,
  ],
  [
    "policy",
    `SELECT schemaname || '.' || tablename || '.' || policyname || ' ' || cmd || ' ' || permissive
            || ' to=' || array_to_string(roles, ',') || ' using=' || coalesce(qual, '')
            || ' check=' || coalesce(with_check, '') AS line
       FROM pg_policies`,
  ],
  [
    "function",
    `SELECT p.oid::regprocedure::text || ' owner=' || pg_get_userbyid(p.proowner) || ' acl=' || coalesce(p.proacl::text, '')
            || E'\\n' || pg_get_functiondef(p.oid) AS line
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE ${PROJECT} AND p.prokind IN ('f', 'p') AND ${NOT_EXTENSION("p.oid", "pg_proc")}`,
  ],
  [
    "trigger",
    `SELECT c.relname || '.' || t.tgname || ' enabled=' || t.tgenabled::text || ' ' || pg_get_triggerdef(t.oid) AS line
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${PROJECT} AND NOT t.tgisinternal`,
  ],
  [
    "view",
    `SELECT n.nspname || '.' || c.relname || E'\\n' || pg_get_viewdef(c.oid) AS line
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${PROJECT} AND c.relkind IN ('v', 'm')`,
  ],
  [
    "rule",
    `SELECT r.schemaname || '.' || r.tablename || '.' || r.rulename || ' ' || r.definition AS line
       FROM pg_rules r WHERE r.schemaname NOT IN ('pg_catalog', 'information_schema')`,
  ],
  [
    "type",
    `SELECT n.nspname || '.' || t.typname || ' kind=' || t.typtype::text AS line
       FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE ${PROJECT} AND (t.typtype IN ('e', 'd', 'r', 'm')
            OR (t.typtype = 'c' AND (SELECT relkind FROM pg_class WHERE oid = t.typrelid) = 'c'))
        AND ${NOT_EXTENSION("t.oid", "pg_type")}`,
  ],
  [
    "statistics",
    `SELECT n.nspname || '.' || s.stxname AS line
       FROM pg_statistic_ext s JOIN pg_namespace n ON n.oid = s.stxnamespace WHERE ${PROJECT}`,
  ],
  ["event-trigger", "SELECT evtname || ' ' || evtevent AS line FROM pg_event_trigger"],
  ["publication", "SELECT pubname AS line FROM pg_publication"],
  [
    "default-acl",
    `SELECT pg_get_userbyid(defaclrole) || ' ' || coalesce(defaclnamespace::regnamespace::text, '') || ' '
            || defaclobjtype::text || ' ' || defaclacl::text AS line FROM pg_default_acl`,
  ],
  [
    "comment",
    `SELECT pg_describe_object(d.classoid, d.objoid, d.objsubid) || ' ' || d.description AS line
       FROM pg_description d
      WHERE (d.classoid = 'pg_class'::regclass AND d.objoid IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${PROJECT}))
         OR (d.classoid = 'pg_proc'::regclass AND d.objoid IN (SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE ${PROJECT} AND ${NOT_EXTENSION("p.oid", "pg_proc")}))`,
  ],
  [
    "role",
    `SELECT rolname || ' super=' || rolsuper || ' inherit=' || rolinherit || ' createrole=' || rolcreaterole
            || ' createdb=' || rolcreatedb || ' login=' || rolcanlogin || ' bypassrls=' || rolbypassrls AS line
       FROM pg_roles WHERE rolname LIKE 'ofrecord\\_%'`,
  ],
  [
    "membership",
    `SELECT r.rolname || ' to ' || m.rolname || ' by ' || pg_get_userbyid(am.grantor)
            || ' admin=' || am.admin_option || ' inherit=' || am.inherit_option || ' set=' || am.set_option AS line
       FROM pg_auth_members am JOIN pg_roles r ON r.oid = am.roleid JOIN pg_roles m ON m.oid = am.member
      WHERE r.rolname LIKE 'ofrecord\\_%'`,
  ],
];
