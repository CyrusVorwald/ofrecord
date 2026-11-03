import { type SQL, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  archivedAt,
  createdAt,
  emptyTextArray,
  id,
  literals,
  sha256Hex,
  timestamptz,
  updatedAt,
} from "./columns.ts";

export const actorKinds = [
  "member",
  "external_participant",
  "agent",
  "automation",
  "api_token",
  "system",
  "check",
  "app",
] as const;
export const memberStatuses = ["invited", "active", "removed"] as const;
/** A Check's setting as a ceiling caps it, lowest first (docs/assisted-submission.md). */
export const checksCeilings = ["off", "advise", "require", "decide"] as const;
/** The holidays an Organization's working calendar skips (docs/process-definition.md, Deadlines). */
/** An Organization's meeting settings (wave 6), equal to `@ofrecord/schemas`' (meetings.ts). */
export const meetingCaptureSettings = ["off", "notes", "transcript"] as const;
export const meetingAiSettings = ["off", "on"] as const;
export const meetingAcknowledgements = ["announcement", "members_click", "all_explicit"] as const;

export const holidaySets = ["us_federal", "us_federal_dc", "none"] as const;
/** Where a Member lands on opening OfRecord (wave 7). */
export const homeViews = ["inbox", "work", "project", "view"] as const;
/** How a Member reads times: "14:05" or "2:05 pm" (wave 7, daily walkthrough D-14). */
export const timeFormats = ["24h", "12h"] as const;
/** The Member's theme: as their system says, or always light or dark (owner, 24 October). */
export const themes = ["system", "light", "dark"] as const;

export type Scoped = { organizationId: AnyPgColumn; id: AnyPgColumn };

/**
 * `created_by_actor_id` on organizations and actors, and `organizations.system_actor_id`, reference
 * actors through deferrable keys declared in `sql/constraints.sql`, so an Organization and its system
 * Actor are created in one transaction. drizzle-orm 0.45 cannot express deferrable keys.
 */
export const organizations = pgTable(
  "organizations",
  {
    id: id(),
    name: text("name").notNull(),
    /**
     * A short name for where space is short, such as who an outside participant's email is from,
     * "Kettle Basin via OfRecord" (wave 7, outside O1); the name when null.
     */
    shortName: text("short_name"),
    slug: text("slug").notNull(),
    /** The one `system` Actor; binds a session whose Actor is the System to this Organization. */
    systemActorId: uuid("system_actor_id").notNull(),
    createdAt: createdAt(),
    createdByActorId: uuid("created_by_actor_id").notNull(),
  },
  (t) => [unique("organizations_slug_unique").on(t.slug)],
);

export const actors = pgTable(
  "actors",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    kind: text("kind", { enum: actorKinds }).notNull(),
    displayName: text("display_name").notNull(),
    disabledAt: timestamptz("disabled_at"),
    createdAt: createdAt(),
    createdByActorId: uuid("created_by_actor_id").notNull(),
  },
  (t) => {
    const c = constraints("actors", t);
    return [
      c.key(),
      c.oneOf(t.kind, actorKinds),
      uniqueIndex("actors_one_system_per_organization")
        .on(t.organizationId)
        .where(sql`${t.kind} = 'system'`),
      uniqueIndex("actors_one_check_per_organization")
        .on(t.organizationId)
        .where(sql`${t.kind} = 'check'`),
      // The case search's people an open assignment names (wave 7).
      index("actors_display_name_trgm_idx").using(
        "gin",
        t.organizationId,
        t.displayName.op("gin_trgm_ops"),
      ),
    ];
  },
);

/** Every table but organizations carries these two. */
export const organizationId = () =>
  uuid("organization_id")
    .notNull()
    .references(() => organizations.id);
export const createdByActorId = () => uuid("created_by_actor_id").notNull();

type Constrained = Scoped & { createdByActorId: AnyPgColumn; projectId?: AnyPgColumn };

/** `col IN ('a', 'b')` for a CHECK constraint, its values guarded as `literals` guards them. */
const inList = (column: AnyPgColumn, values: readonly string[]) =>
  sql`${column} in (${literals(values)})`;

// Annotated so the tables that call `constraints` can be declared before these two.
const actorsTable = (): Scoped => actors;
const projectsTable = (): Scoped => projects;

/**
 * The constraint builders of one table, named `{table}_{column}_fk`, `{table}_{suffix}_check`,
 * `{table}_{columns}_idx`, and `{table}_{columns}_unique`; a name outside these is written raw.
 *
 * Every reference between rows is a composite key on the Organization axis, so a row can never
 * name another Organization's Actor, Record, File, or history entry: foreign-key checks bypass
 * row-level security, and a single-column key would accept an invisible parent. `key()` is the
 * `(organization_id, id)` key the references target; `scoped()` is that key, the creator
 * reference, and the Project reference when the table has `project_id`.
 */
export function constraints<T extends Constrained>(table: string, t: T) {
  const names = (cols: AnyPgColumn[]) => cols.map((c) => c.name).join("_");
  /** Composite reference to `parent`; `target` names a parent column other than `id`. */
  const ref = <P extends Scoped>(
    column: AnyPgColumn,
    parent: () => P,
    options: { name?: string; target?: (p: P) => AnyPgColumn } = {},
  ) =>
    foreignKey({
      name: `${table}_${options.name ?? column.name}_fk`,
      columns: [t.organizationId, column],
      foreignColumns: [
        parent().organizationId,
        options.target ? options.target(parent()) : parent().id,
      ],
    });
  const key = () => unique(`${table}_organization_id_id_unique`).on(t.organizationId, t.id);
  const createdBy = () => ref(t.createdByActorId, actorsTable);
  /** `project_id` may be nullable. */
  const project = () => {
    if (!t.projectId) throw new Error(`${table} has no project_id`);
    return ref(t.projectId, projectsTable, { name: "project" });
  };
  return {
    key,
    ref,
    actor: (column: AnyPgColumn, name?: string) =>
      ref(column, actorsTable, name === undefined ? {} : { name }),
    oneOf: (column: AnyPgColumn, values: readonly string[]) =>
      check(`${table}_${column.name}_check`, inList(column, values)),
    /** `column in (...values)`, for a CHECK that says more than the column's own list. */
    within: inList,
    check: (suffix: string, expr: SQL) => check(`${table}_${suffix}_check`, expr),
    /** The column holds a SHA-256 in lowercase hex, or null (db A-6). */
    sha256: (column: AnyPgColumn) => check(`${table}_${column.name}_check`, sha256Hex(column)),
    index: (...cols: [AnyPgColumn, ...AnyPgColumn[]]) =>
      index(`${table}_${names(cols)}_idx`).on(...cols),
    unique: (...cols: [AnyPgColumn, ...AnyPgColumn[]]) =>
      unique(`${table}_${names(cols)}_unique`).on(...cols),
    uniqueIndex: (...cols: [AnyPgColumn, ...AnyPgColumn[]]) =>
      uniqueIndex(`${table}_${names(cols)}_unique`).on(...cols),
    scoped: () => [key(), createdBy(), ...(t.projectId ? [project()] : [])],
  };
}

/**
 * An Organization's settings (A): one row at most, written the first time one is set. A null
 * setting, like no row, means the deployment's default for it. `profile_ceiling_seen` is the
 * profile's check ceiling the Organization was last told of, which the System records. The working
 * calendar (wave 4) is its time zone, its working days of the week (0 Sunday to 6 Saturday), its
 * holidays, and its own closed days, set when the Organization is made (owner, 22 October).
 */
export const organizationSettings = pgTable(
  "organization_settings",
  {
    id: id(),
    organizationId: organizationId(),
    checksCeiling: text("checks_ceiling", { enum: checksCeilings }),
    profileCeilingSeen: text("profile_ceiling_seen", { enum: checksCeilings }),
    /**
     * The working calendar, set when the Organization is made from its creator's time zone, Monday
     * to Friday, and the zone's country's holidays (owner, 22 October); never unset.
     */
    calendarTimeZone: text("calendar_time_zone").notNull().default("UTC"),
    calendarWorkingDays: smallint("calendar_working_days")
      .array()
      .notNull()
      .default(sql`'{1,2,3,4,5}'::smallint[]`),
    calendarHolidays: text("calendar_holidays", { enum: holidaySets }).notNull().default("none"),
    /** The Organization's own closed days besides the holidays, sorted, once each (wave 4). */
    calendarClosedDays: date("calendar_closed_days", { mode: "string" })
      .array()
      .notNull()
      .default(sql`'{}'::date[]`),
    /** The default reminders, set together or not at all; null, the deployment's (wave 4). */
    reminderFirstAfterDays: integer("reminder_first_after_days"),
    reminderEveryDays: integer("reminder_every_days"),
    reminderWarnBeforeDays: integer("reminder_warn_before_days"),
    reminderMax: integer("reminder_max"),
    /**
     * The meeting settings (wave 6; ADR 0018, section 6), each null until set, then the deployment's
     * default: capture, the assistant in meetings, the capture rules, the notice's text, and how
     * Members acknowledge.
     */
    meetingCapture: text("meeting_capture", { enum: meetingCaptureSettings }),
    meetingAi: text("meeting_ai", { enum: meetingAiSettings }),
    meetingCaptureRules: jsonb("meeting_capture_rules"),
    meetingNoticeText: text("meeting_notice_text"),
    meetingAcknowledgement: text("meeting_acknowledgement", { enum: meetingAcknowledgements }),
    /**
     * Whether the assistant serves the Organization (ADR 0013, section 2; wave 6), under the
     * deployment's text adapter as a ceiling; null, the profile's shape decides.
     */
    assistantEnabled: boolean("assistant_enabled"),
    /**
     * Whether people may connect their own calendar, read only (ADR 0018, section 9); null, the
     * shape decides: on in SaaS and dev, off in a boundary until an administrator turns it on.
     */
    calendarReading: boolean("calendar_reading"),
    /**
     * The Microsoft tenant whose Teams meetings, messages, and mail OfRecord's app reads for the
     * Organization, claimed only through its administrator's consent and a sign-in to that tenant
     * (static review SB-1; docs/deployment-profiles.md, Microsoft 365 context and search), never
     * typed; one Organization's at a time across the deployment. Null, the profile's own tenant, or none.
     */
    teamsTenantId: text("teams_tenant_id"),
    /** When and by whom the tenant was claimed, and the nonce of the consent that claimed it, used once. */
    teamsTenantClaimedAt: timestamptz("teams_tenant_claimed_at"),
    teamsTenantClaimedByActorId: uuid("teams_tenant_claimed_by_actor_id"),
    teamsTenantStateNonce: text("teams_tenant_state_nonce"),
    /**
     * The Case mailbox (ADR 0014, section 7): a shared mailbox in the Organization's Microsoft
     * tenant that people forward or copy mail to, `<local>+<project>-<number>@<domain>` naming a
     * Case; null, none. The app reads it with access the tenant's administrator scoped to it.
     */
    caseMailbox: text("case_mailbox"),
    /**
     * A government body (wave 6, slice F): set at setup, from a .gov or .mil administrator or by the
     * operator of an assisted install, and never changed by the Organization. Capture stays off for
     * one until legal holds work, as in every boundary shape.
     */
    governmentEntity: boolean("government_entity").notNull().default(false),
    /** Where a Member who chose none lands (wave 7), as `members.home_view`; null, the Inbox. */
    defaultHomeView: text("default_home_view", { enum: homeViews }),
    defaultHomeViewTargetId: uuid("default_home_view_target_id"),
    /**
     * Self-serve sign-up (wave 7, OWN-2; docs/security.md, Self-serve sign-up): the sealed sign-up
     * that made the Organization, once only, and the keys its limits count, the identity
     * (issuer and subject), the mailbox (lowercased, a `+tag` and a Gmail address's dots removed),
     * and the email domain, the last null for a public mailbox service. Null for an operator's.
     * Written once, never updated, and read across Organizations only by the worker's setting.
     */
    signUpId: uuid("sign_up_id"),
    signUpIdentity: text("sign_up_identity"),
    signUpMailbox: text("sign_up_mailbox"),
    signUpDomain: text("sign_up_domain"),
    /**
     * The role people who join by their address's domain are granted across the organization
     * (owner, 22 October; `join_domains`); null until an administrator chooses one.
     */
    joinRoleId: uuid("join_role_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("organization_settings", t);
    return [
      ...c.scoped(),
      c.unique(t.organizationId),
      c.unique(t.signUpId),
      c.ref(t.joinRoleId, (): Scoped => roles),
      c.check(
        "sign_up",
        sql`(${t.signUpId} IS NULL) = (${t.signUpIdentity} IS NULL) AND (${t.signUpId} IS NULL) = (${t.signUpMailbox} IS NULL)`,
      ),
      c.oneOf(t.checksCeiling, checksCeilings),
      c.oneOf(t.profileCeilingSeen, checksCeilings),
      c.oneOf(t.calendarHolidays, holidaySets),
      c.oneOf(t.meetingCapture, meetingCaptureSettings),
      c.oneOf(t.meetingAi, meetingAiSettings),
      c.oneOf(t.meetingAcknowledgement, meetingAcknowledgements),
      c.oneOf(t.defaultHomeView, homeViews),
      c.check(
        "default_home_view_target",
        sql`(${t.defaultHomeView} IN ('project', 'view')) = (${t.defaultHomeViewTargetId} IS NOT NULL)`,
      ),
      c.check("meeting_notice_length", sql`length(${t.meetingNoticeText}) <= 2000`),
      // The working calendar and the reminders, as the contract takes them (db A-14).
      c.check(
        "calendar_working_days",
        sql`${t.calendarWorkingDays} <@ '{0,1,2,3,4,5,6}'::smallint[] and cardinality(${t.calendarWorkingDays}) between 1 and 7`,
      ),
      c.check("calendar_time_zone", sql`length(${t.calendarTimeZone}) between 1 and 64`),
      c.check(
        "reminders",
        sql`${t.reminderFirstAfterDays} between 1 and 365 and ${t.reminderEveryDays} between 1 and 365 and ${t.reminderWarnBeforeDays} between 0 and 365 and ${t.reminderMax} between 0 and 20`,
      ),
      c.check("case_mailbox", sql`${t.caseMailbox} ~ '^[a-z0-9._%-]{1,64}@[a-z0-9.-]{1,253}$'`),
      c.check(
        "teams_tenant",
        sql`${t.teamsTenantId} ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`,
      ),
      c.check(
        "teams_tenant_claim",
        sql`(${t.teamsTenantId} IS NULL) = (${t.teamsTenantClaimedAt} IS NULL) AND (${t.teamsTenantId} IS NULL) = (${t.teamsTenantClaimedByActorId} IS NULL)`,
      ),
      // One Organization claims a tenant at a time, across the deployment, as one claims a Slack
      // workspace; row security does not hide another's claim from the index.
      uniqueIndex("organization_settings_teams_tenant_unique")
        .on(t.teamsTenantId)
        .where(sql`${t.teamsTenantId} IS NOT NULL`),
      c.unique(t.teamsTenantStateNonce),
      c.actor(t.teamsTenantClaimedByActorId),
      check(
        "organization_settings_reminders_together",
        sql`num_nulls(${t.reminderFirstAfterDays}, ${t.reminderEveryDays}, ${t.reminderWarnBeforeDays}, ${t.reminderMax}) IN (0, 4)`,
      ),
    ];
  },
);

export const projects = pgTable(
  "projects",
  {
    id: id(),
    organizationId: organizationId(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    nextCaseNumber: integer("next_case_number").notNull().default(1),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("projects", t);
    return [...c.scoped(), c.unique(t.organizationId, t.slug)];
  },
);

export const members = pgTable(
  "members",
  {
    id: id(),
    organizationId: organizationId(),
    actorId: uuid("actor_id").notNull(),
    email: text("email").notNull(),
    idpIssuer: text("idp_issuer").notNull(),
    idpSubject: text("idp_subject").notNull(),
    status: text("status", { enum: memberStatuses }).notNull().default("invited"),
    /**
     * The Member's IANA time zone, as their browser reports it, by which the daily summary comes at
     * 08:00 their time; null until a browser reports one, read as UTC.
     */
    timeZone: text("time_zone"),
    /**
     * Whether the Member chose `time_zone` on Profile, which every time shown then follows;
     * false, it is the zone their browser reported, and times follow the device (wave 7, review S6).
     */
    timeZoneChosen: boolean("time_zone_chosen").notNull().default(false),
    /**
     * Where the Member lands on opening OfRecord (wave 7): `inbox`, `work`, a Project's cases
     * (`project`), or a saved case View (`view`), the last two naming their target; null, the
     * Organization's default.
     */
    homeView: text("home_view", { enum: homeViews }),
    homeViewTargetId: uuid("home_view_target_id"),
    /** When the Member last looked at My work, which marks what is new or changed since (wave 7). */
    workSeenAt: timestamptz("work_seen_at"),
    /**
     * Whether the page's single-character keys (j, k, c, g then i, [, ?) act for the Member; off,
     * only keys held with Ctrl, Cmd, or Alt do (WCAG 2.1.4, interaction standard KB-7; wave 7).
     */
    singleKeyShortcuts: boolean("single_key_shortcuts").notNull().default(true),
    /** How the Member reads times, "24h" or "12h" (wave 7, daily walkthrough D-14). */
    timeFormat: text("time_format", { enum: timeFormats }).notNull().default("24h"),
    /** The Member's theme, `system` following their system's dark setting (owner, 24 October). */
    theme: text("theme", { enum: themes }).notNull().default("system"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("members", t);
    return [
      ...c.scoped(),
      c.actor(t.actorId),
      c.oneOf(t.status, memberStatuses),
      c.check("time_zone", sql`length(${t.timeZone}) between 1 and 64`),
      c.oneOf(t.homeView, homeViews),
      c.oneOf(t.timeFormat, timeFormats),
      c.oneOf(t.theme, themes),
      c.check(
        "home_view_target",
        sql`(${t.homeView} IN ('project', 'view')) = (${t.homeViewTargetId} IS NOT NULL)`,
      ),
      c.unique(t.actorId),
      unique("members_organization_id_idp_unique").on(t.organizationId, t.idpIssuer, t.idpSubject),
      // One active or invited member per address (review B2): a join or an invitation finds them by it.
      uniqueIndex("members_organization_id_email_unique")
        .on(t.organizationId, sql`lower(${t.email})`)
        .where(sql`${t.status} IN ('active', 'invited')`),
    ];
  },
);

export const joinMethods = ["address", "dns"] as const;

/**
 * Joining by email domain (owner, 22 October; review B1 and S2): a domain anyone signing in with a
 * verified address at it may join, granted `organization_settings.join_role_id`, once verified,
 * by the TXT record `ofrecord-domain-verification=<dns_token>` at the domain or, for a domain on no
 * public list, by the adding administrator's own verified address there, as Linear proves an
 * allowed domain by an address at it and claims one by a TXT record. A verified domain belongs to
 * one organization alone; one waiting for its record holds nothing.
 */
export const joinDomains = pgTable(
  "join_domains",
  {
    id: id(),
    organizationId: organizationId(),
    domain: text("domain").notNull(),
    /** The value of the TXT record that proves the domain, random, shown to the administrator. */
    dnsToken: text("dns_token").notNull(),
    verifiedBy: text("verified_by", { enum: joinMethods }),
    verifiedAt: timestamptz("verified_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("join_domains", t);
    return [
      ...c.scoped(),
      c.unique(t.organizationId, t.domain),
      c.oneOf(t.verifiedBy, joinMethods),
      c.check("domain", sql`${t.domain} = lower(${t.domain}) AND ${t.domain} LIKE '%.%'`),
      c.check("verified", sql`(${t.verifiedBy} IS NULL) = (${t.verifiedAt} IS NULL)`),
      uniqueIndex("join_domains_domain_verified_unique")
        .on(t.domain)
        .where(sql`${t.verifiedAt} IS NOT NULL`),
    ];
  },
);

export const roles = pgTable(
  "roles",
  {
    id: id(),
    organizationId: organizationId(),
    name: text("name").notNull(),
    permissions: text("permissions").array().notNull().default(emptyTextArray),
    isBuiltin: boolean("is_builtin").notNull().default(false),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("roles", t);
    return [...c.scoped(), c.unique(t.organizationId, t.name)];
  },
);

export const roleGrants = pgTable(
  "role_grants",
  {
    id: id(),
    /** The Organization granted in: the Member's own, or (Phase 2) an owned descendant. */
    organizationId: organizationId(),
    memberId: uuid("member_id").notNull(),
    roleId: uuid("role_id").notNull(),
    /** Null means Organization-wide. */
    projectId: uuid("project_id"),
    revokedAt: timestamptz("revoked_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("role_grants", t);
    return [
      ...c.scoped(),
      c.ref(t.memberId, (): Scoped => members),
      c.ref(t.roleId, (): Scoped => roles),
      // One grant in force per Member, Role, and Project: a partial unique index with NULLS NOT
      // DISTINCT, which Drizzle cannot say, so sql/constraints.sql declares it.
      c.index(t.roleId),
    ];
  },
);

/**
 * A permission held by the Check Actor in one Project (A), the only Actor that is not a Member and
 * holds one. Append-only but for `revoked_at`, set once, as a Role grant is revoked.
 */
export const actorGrants = pgTable(
  "actor_grants",
  {
    id: id(),
    /** The Organization granted in: the Actor's own. */
    organizationId: organizationId(),
    actorId: uuid("actor_id").notNull(),
    permission: text("permission").notNull(),
    projectId: uuid("project_id").notNull(),
    revokedAt: timestamptz("revoked_at"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("actor_grants", t);
    return [
      ...c.scoped(),
      c.actor(t.actorId),
      // One grant in force per Actor, Project, and permission, as a Role grant (db A-3); its
      // leading column serves the reads by Actor.
      uniqueIndex("actor_grants_live_unique")
        .on(t.actorId, t.projectId, t.permission)
        .where(sql`${t.revokedAt} is null`),
    ];
  },
);
