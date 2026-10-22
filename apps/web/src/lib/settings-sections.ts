import {
  administers,
  administersOrganization,
  isMember,
  mayDelegate,
  mayGrant,
  mayRun,
  type Session,
  setsPermissions,
} from "@/lib/session";

/**
 * A section's page action (wave 7, SET-X1): what its header's button does, which the palette offers
 * from anywhere and the section's page registers while shown, so "?" lists it. Chosen from the
 * palette, it opens the section with `search`, which opens the form.
 */
export interface SectionAction {
  label: string;
  search: { invite: true } | { open: true };
  sees: (session: Session) => boolean;
  keywords: readonly string[];
}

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
    action: {
      label: "Invite people",
      search: { invite: true },
      sees: mayGrant,
      keywords: ["invite", "member", "people", "add", "email"],
    },
  },
  // What each role allows, read only (wave 7, SA-4).
  Roles: {
    path: "/settings/roles",
    sees: administers,
    keywords: ["roles", "permissions", "what can", "who may", "access"],
  },
  Projects: {
    path: "/settings/projects",
    sees: administers,
    keywords: ["new project", "processes", "templates", "archive", "forms", "policies"],
    action: {
      label: "New project",
      search: { open: true },
      sees: (s: Session) => mayRun(s, "create-project"),
      keywords: ["new", "create", "project"],
    },
  },
  Organization: {
    path: "/settings/organization",
    sees: administers,
    keywords: ["checks", "ceiling", "calendar", "holidays", "time zone", "tenant"],
  },
  // One row per integration, each linking where it is managed (wave 7, SA-5).
  Integrations: {
    path: "/settings/integrations",
    sees: administersOrganization,
    keywords: ["integrations", "connect", "teams", "slack", "microsoft", "mcp", "webhooks"],
  },
  Apps: {
    path: "/settings/apps",
    sees: (s: Session) => mayRun(s, "install-app"),
    keywords: ["install", "integrations", "scopes", "teams", "slack"],
    action: {
      label: "Install app",
      search: { open: true },
      sees: (s: Session) => mayRun(s, "install-app"),
      keywords: ["install", "app", "manifest", "integration"],
    },
  },
  Permissions: {
    path: "/settings/permissions",
    sees: setsPermissions,
    keywords: ["roles", "access", "who can"],
  },
  // How members sign in, from the deployment profile (wave 7, SA-14).
  "Sign-in": {
    path: "/settings/sign-in",
    sees: (s: Session) => mayRun(s, "get-sign-in-settings"),
    keywords: [
      "sign in",
      "sso",
      "single sign-on",
      "security",
      "identity",
      "multi-factor",
      "session",
    ],
  },
  // Who did what across the organization (wave 7, SA-3).
  "Audit log": {
    path: "/settings/audit-log",
    sees: (s: Session) => mayRun(s, "list-audit-events"),
    keywords: ["audit", "log", "activity", "who did", "history", "security"],
    action: {
      label: "Export the audit log",
      search: { open: true },
      sees: (s: Session) => mayRun(s, "export-audit-log"),
      keywords: ["export", "audit", "csv", "download"],
    },
  },
  // The organization's exports, and the whole organization as one (wave 7, SET-X6).
  Exports: {
    path: "/settings/exports",
    sees: (s: Session) => mayRun(s, "list-exports"),
    keywords: ["export", "download", "data", "backup", "archive", "records request"],
    action: {
      label: "Export the organization",
      search: { open: true },
      sees: (s: Session) => mayRun(s, "export-organization"),
      keywords: ["export", "organization", "everything", "download", "data"],
    },
  },
  // Records officers' (wave 6, slice F; ADR 0018, section 8).
  "Legal holds": {
    path: "/settings/holds",
    sees: (s: Session) => mayRun(s, "list-legal-holds"),
    keywords: ["hold", "records", "custodian", "retention"],
    action: {
      label: "Place hold",
      search: { open: true },
      sees: (s: Session) => mayRun(s, "place-legal-hold"),
      keywords: ["hold", "legal", "records request", "preserve"],
    },
  },
  // The reader's own (wave 7, OWN-1): the home view they land on.
  Preferences: {
    path: "/settings/preferences",
    sees: isMember,
    account: true,
    keywords: ["home", "start page", "landing"],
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
    action: {
      label: "Delegate",
      search: { open: true },
      sees: mayDelegate,
      keywords: ["delegate", "away", "leave", "out of office"],
    },
  },
  // A Member's own, under Your account; an administrator reads every one, so for them it is the
  // organization's, with each webhook's owner (ADR 0014; wave 7, SA-5).
  Webhooks: {
    path: "/settings/webhooks",
    sees: isMember,
    account: (s: Session) => !administersOrganization(s),
    keywords: ["webhook", "events", "deliveries", "signing secret"],
    action: {
      label: "Add webhook",
      search: { open: true },
      sees: isMember,
      keywords: ["webhook", "add", "endpoint", "events"],
    },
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

/** Whether a section is the reader's own, listed under "Your account". */
export const isAccount = (section: SettingsSection, session: Session): boolean => {
  const entry = SETTINGS_SECTIONS[section];
  if (!("account" in entry)) return false;
  return typeof entry.account === "function" ? entry.account(session) : entry.account;
};

/**
 * The sections the reader sees, the organization's before their own, Calendar only where `native`
 * meetings are on.
 */
export const sectionsFor = (session: Session, native = false) => {
  const shown = ALL_SECTIONS.filter(
    (s) => SETTINGS_SECTIONS[s].sees(session) && (native || !("native" in SETTINGS_SECTIONS[s])),
  );
  return [
    ...shown.filter((s) => !isAccount(s, session)),
    ...shown.filter((s) => isAccount(s, session)),
  ];
};

/** The first section the reader sees, which `/settings` opens. */
export const firstSection = (session: Session) =>
  SETTINGS_SECTIONS[sectionsFor(session)[0] ?? "Members"].path;

/** A section's page action, if it has one. */
export const actionOf = (section: SettingsSection): SectionAction | undefined => {
  const entry = SETTINGS_SECTIONS[section];
  return "action" in entry ? entry.action : undefined;
};

/** The page actions of the sections the reader sees, each with its section. */
export const sectionActions = (session: Session, native = false) =>
  sectionsFor(session, native).flatMap((section) => {
    const action = actionOf(section);
    return action?.sees(session) ? [{ section, action }] : [];
  });

/** A section's address search: `open` opens its page action's form, once (`useAskedToOpen`). */
export const openSearch = (search: Record<string, unknown>): { open?: true } =>
  search.open === true || search.open === "true" ? { open: true } : {};
