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
    description:
      "Who belongs to the organization, what each may do, and who outside it acts by link.",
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
    description: "What each role lets its holders do. Grant a role from Members.",
    sees: administers,
    keywords: ["roles", "permissions", "what can", "who may", "access"],
  },
  Projects: {
    path: "/settings/projects",
    description: "Each project's processes, templates, and the people who hold its roles.",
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
    description: "The organization's name, working calendar, checks, and connections.",
    sees: administers,
    keywords: ["checks", "ceiling", "calendar", "holidays", "time zone", "tenant"],
  },
  // One row per integration, each linking where it is managed (wave 7, SA-5).
  Integrations: {
    path: "/settings/integrations",
    description: "What OfRecord is connected to, and where each is managed.",
    sees: administersOrganization,
    keywords: ["integrations", "connect", "teams", "slack", "microsoft", "mcp", "webhooks"],
  },
  Apps: {
    path: "/settings/apps",
    description:
      "Apps act as themselves, in the projects you choose. They never decide a review or an approval.",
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
    description:
      "What the assistant and outside clients, such as Claude Code, may do by themselves. A project or a person may only tighten what the organization sets. Nothing here lets a client decide a review or an approval.",
    sees: setsPermissions,
    keywords: ["roles", "access", "who can"],
  },
  // How members sign in, from the deployment profile (wave 7, SA-14).
  "Sign-in": {
    path: "/settings/sign-in",
    description:
      "How people sign in to OfRecord here. These come from how OfRecord is deployed for you.",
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
    description: "Who did what across the organization, newest first. Reading it is recorded too.",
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
    description:
      "The organization's exports, each kept for 7 days and downloaded by whoever asked for it.",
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
    audience: "records officers",
    description:
      "Records kept from deletion while a matter is open, whatever their retention says.",
    sees: (s: Session) => mayRun(s, "list-legal-holds"),
    keywords: ["hold", "records", "custodian", "retention"],
    action: {
      label: "Place hold",
      search: { open: true },
      sees: (s: Session) => mayRun(s, "place-legal-hold"),
      keywords: ["hold", "legal", "records request", "preserve"],
    },
  },
  // The reader's own name, time zone, and sessions (wave 7, SA-13), first under Your account.
  Profile: {
    path: "/settings/profile",
    description: "Your name, your time zone, and where you are signed in.",
    sees: isMember,
    account: true,
    keywords: ["name", "time zone", "sign out", "sessions", "email", "account"],
  },
  // The reader's own (wave 7, OWN-1): the home view they land on.
  Preferences: {
    path: "/settings/preferences",
    description: "Where OfRecord opens for you, how it looks, and how it writes times.",
    sees: isMember,
    account: true,
    keywords: [
      "home",
      "start page",
      "landing",
      "theme",
      "dark",
      "light",
      "time format",
      // No digits: a case number typed in the palette must never find this row (review S5).
      "clock",
      "am pm",
      "hour format",
    ],
  },
  Notifications: {
    path: "/settings/notifications",
    description:
      "How you hear of each kind of notice: in Slack or Teams, by email at once, or in a daily summary.",
    sees: isMember,
    account: true,
    keywords: ["email", "daily summary", "mentions", "time zone"],
  },
  // OfRecord's own meetings are paused; the page shows only where a deployment turns them on.
  Calendar: {
    path: "/settings/calendar",
    description:
      "Read only. A case offers your meetings of the next two weeks about it, and nothing else is kept.",
    sees: isMember,
    account: true,
    native: true,
    keywords: ["meetings", "google", "outlook"],
  },
  Delegations: {
    path: "/settings/delegations",
    audience: "members who decide",
    description: "Who decides for you while you are away, and for whom you decide.",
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
    description: "Events sent to an address you choose, each delivery kept with its response.",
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
    description: "Read only. A case searches these as you, and keeps only what you add.",
    sees: isMember,
    account: true,
    keywords: ["microsoft", "google", "outlook", "sharepoint", "connect"],
  },
  "Connected clients": {
    path: "/settings/connections",
    description:
      "A connected client acts as you. Anything sensitive it does waits as a draft for you to send.",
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
    (s) => SETTINGS_SECTIONS[s].sees(session) && opensNow(s, native),
  );
  return [
    ...shown.filter((s) => !isAccount(s, session)),
    ...shown.filter((s) => isAccount(s, session)),
  ];
};

/**
 * Whether a section's page opens at all: one only native meetings use (Calendar) opens only where
 * they are on, so a paused feature is not reached by its address either (clarity critique, settings).
 */
export const opensNow = (section: SettingsSection, native: boolean): boolean =>
  native || !("native" in SETTINGS_SECTIONS[section]);

/**
 * Whether a section's address goes elsewhere: only once the deployment's own description is read
 * and says its feature is paused. A description that cannot be read leaves the page to open, which
 * says what failed itself, never the address erroring (clarity review, nit).
 */
export async function closedNow(
  section: SettingsSection,
  readNative: () => Promise<boolean>,
): Promise<boolean> {
  const native = await readNative().catch(() => null);
  return native !== null && !opensNow(section, native);
}

/** Who a section is for, as a reader who may not open it is told: administrators unless it says. */
export const audienceOf = (section: SettingsSection): string => {
  const entry = SETTINGS_SECTIONS[section];
  return "audience" in entry ? entry.audience : "administrators";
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
