import { byCodeUnit } from "./order.ts";
/**
 * The context item's vocabulary (ADR 0016, section 1; ADR 0014, section 7; docs/data-model.md,
 * Context): what came from which app, and how it reached a Case. Zod-free, so the web may import it.
 * The database's columns store these lists (`@ofrecord/db`, schema/context.ts), and the port's kinds
 * equal `contextKinds` (`@ofrecord/ports`, context-source.ts).
 */

/** The apps a context item comes from, in the order the Context tab groups them. */
export const contextSources = [
  "teams",
  "outlook",
  "slack",
  "sharepoint",
  "onedrive",
  "google_drive",
  "box",
  "docusign",
  "servicenow",
  "upload",
  "ofrecord",
  "local",
] as const;
export type ContextSource = (typeof contextSources)[number];

export const contextKinds = [
  "meeting",
  "mail_thread",
  "chat_thread",
  "document",
  "request",
] as const;
export type ContextKind = (typeof contextKinds)[number];

/** Where a row of the Case's context lives: a connector's item, a Meeting, or an Evidence item. */
export const contextOrigins = ["context_item", "meeting", "evidence"] as const;
export type ContextOrigin = (typeof contextOrigins)[number];

/** How an item reached a Case: a person linked it, a rule of the Organization did, or it is suggested. */
export const contextLinkModes = ["person", "rule", "suggestion"] as const;
export type ContextLinkMode = (typeof contextLinkModes)[number];

/**
 * Who reads an item's words: everyone who reads a Case it is linked to, or, under `title_only`, they
 * read its title, author, and time while its excerpt and text stay the linker's (Attio's "Subject
 * and metadata").
 */
export const contextVisibilities = ["case", "title_only"] as const;
export type ContextVisibility = (typeof contextVisibilities)[number];

/** Each app and the kinds it gives, so `<source>.<kind>` names one shape the case query filters on. */
const kindsOf: Record<ContextSource, readonly ContextKind[]> = {
  teams: ["meeting", "chat_thread"],
  outlook: ["mail_thread", "meeting"],
  slack: ["chat_thread"],
  sharepoint: ["document"],
  onedrive: ["document"],
  google_drive: ["document"],
  box: ["document"],
  docusign: ["document"],
  servicenow: ["request"],
  upload: ["meeting"],
  ofrecord: ["meeting"],
  local: ["document"],
};

/** The shapes, `teams.chat_thread` and so on: the values of the case query's `context` field. */
export const contextShapes: readonly string[] = contextSources.flatMap((s) =>
  kindsOf[s].map((k) => `${s}.${k}`),
);

export const contextSourceWords: Record<ContextSource, string> = {
  teams: "Microsoft Teams",
  outlook: "Outlook",
  slack: "Slack",
  sharepoint: "SharePoint",
  onedrive: "OneDrive",
  google_drive: "Google Drive",
  box: "Box",
  docusign: "DocuSign",
  servicenow: "ServiceNow",
  upload: "Uploaded",
  ofrecord: "OfRecord",
  local: "Local folder",
};

/**
 * The providers of the accounts a person connects as themselves: to read their calendar for
 * meetings, and to search and read as themselves for context.
 */
export const calendarProviders = ["microsoft", "google"] as const;
export type CalendarProvider = (typeof calendarProviders)[number];

/** Whether a stored or sent provider name is one OfRecord connects. */
export const isCalendarProvider = (provider: string): provider is CalendarProvider =>
  (calendarProviders as readonly string[]).includes(provider);

/** Each connected account's provider, as a person reads its name. */
export const contextProviderWords: Record<CalendarProvider, string> = {
  microsoft: "Microsoft 365",
  google: "Google",
};

const kindWords: Record<ContextKind, string> = {
  meeting: "meeting",
  mail_thread: "mail",
  chat_thread: "chat",
  document: "document",
  request: "request",
};

/** One shape in words: "Microsoft Teams chat", "Outlook mail", "Uploaded meeting". */
export function contextShapeWords(shape: string): string {
  const [source, kind] = shape.split(".") as [ContextSource, ContextKind];
  const app = contextSourceWords[source] ?? source;
  return `${app} ${kindWords[kind] ?? kind}`;
}

export const contextLinkWords: Record<ContextLinkMode, string> = {
  person: "Linked",
  rule: "Linked by a rule",
  suggestion: "Suggested",
};

/** The fields the Context tab and the case brief group by. */
interface Groupable {
  source: string;
  occurred_at: string;
}

/**
 * Items grouped by app, in the order of `contextSources` (an app not listed last, by name),
 * newest first within each; an empty group is left out.
 */
export function groupBySource<T extends Groupable>(
  items: readonly T[],
): { source: string; words: string; items: T[] }[] {
  const order = (s: string) => {
    const i = (contextSources as readonly string[]).indexOf(s);
    return i === -1 ? contextSources.length : i;
  };
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const list = groups.get(item.source) ?? [];
    list.push(item);
    groups.set(item.source, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => order(a) - order(b) || byCodeUnit(a, b))
    .map(([source, list]) => ({
      source,
      words: contextSourceWords[source as ContextSource] ?? source,
      items: [...list].sort((x, y) => byCodeUnit(y.occurred_at, x.occurred_at)),
    }));
}
