import {
  administers,
  isMember,
  mayDelegate,
  mayRun,
  type Session,
  setsPermissions,
} from "@/lib/session";

/**
 * The settings' sections, each a page of its own under the area's navigation: its path, who sees
 * it, the group it is listed under, the reader's own settings apart from the workspace's, and the
 * words the command palette finds it by. The sections listed, the area's guard, where `/settings`
 * opens, and the palette's settings all read this one map.
 */
export const SETTINGS_SECTIONS = {
  Members: {
    path: "/settings/members",
    sees: administers,
    keywords: ["people", "invite", "roles", "grant", "remove"],
  },
  Projects: {
    path: "/settings/projects",
    sees: administers,
    keywords: ["new project", "processes", "templates", "archive", "forms", "policies"],
  },
  Organization: {
    path: "/settings/organization",
    sees: administers,
    keywords: ["checks", "ceiling", "calendar", "holidays", "time zone", "tenant"],
  },
  Apps: {
    path: "/settings/apps",
    sees: (s: Session) => mayRun(s, "install-app"),
    keywords: ["install", "integrations", "scopes", "teams", "slack"],
  },
  Permissions: {
    path: "/settings/permissions",
    sees: setsPermissions,
    keywords: ["roles", "access", "who can"],
  },
  // Records officers' (wave 6, slice F; ADR 0018, section 8).
  "Legal holds": {
    path: "/settings/holds",
    sees: (s: Session) => mayRun(s, "list-legal-holds"),
    keywords: ["hold", "records", "custodian", "retention"],
  },
  Notifications: {
    path: "/settings/notifications",
    sees: isMember,
    account: true,
    keywords: ["email", "daily summary", "mentions", "time zone"],
  },
  // OfRecord's own meetings are paused; the page shows only where a deployment turns them on.
  Calendar: {
    path: "/settings/calendar",
    sees: isMember,
    account: true,
    native: true,
    keywords: ["meetings", "google", "outlook"],
  },
  Delegations: {
    path: "/settings/delegations",
    sees: mayDelegate,
    account: true,
    keywords: ["delegate", "away", "leave", "on behalf"],
  },
  // A Member's own; an administrator reads every one there too (ADR 0014).
  Webhooks: {
    path: "/settings/webhooks",
    sees: isMember,
    account: true,
    keywords: ["webhook", "events", "deliveries", "signing secret"],
  },
  // The reader's own accounts a case searches and reads as them (wave 6, slice K2).
  "Connected accounts": {
    path: "/settings/accounts",
    sees: isMember,
    account: true,
    keywords: ["microsoft", "google", "outlook", "sharepoint", "connect"],
  },
  "Connected clients": {
    path: "/settings/connections",
    sees: isMember,
    account: true,
    keywords: ["mcp", "oauth", "claude", "disconnect"],
  },
} as const;
export type SettingsSection = keyof typeof SETTINGS_SECTIONS;

export const ALL_SECTIONS = Object.keys(SETTINGS_SECTIONS) as SettingsSection[];

/** The sections the reader sees, Calendar only where `native` meetings are on. */
export const sectionsFor = (session: Session, native = false) =>
  ALL_SECTIONS.filter(
    (s) => SETTINGS_SECTIONS[s].sees(session) && (native || !("native" in SETTINGS_SECTIONS[s])),
  );

/** The first section the reader sees, which `/settings` opens. */
export const firstSection = (session: Session) =>
  SETTINGS_SECTIONS[sectionsFor(session)[0] ?? "Members"].path;
