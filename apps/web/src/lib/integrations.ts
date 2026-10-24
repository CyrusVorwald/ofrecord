import type { Output } from "./api";
import { formatDate } from "./format";
import { isFailing } from "./webhook-health";

/**
 * Where Add to Slack and Sign in with Slack start, on the API process, told to come back to the
 * directory (`from`), which then says how it went (wave 7, slice C).
 */
export const SLACK_INSTALL = "/chat/slack/install?from=integrations";
export const SLACK_CONNECT = "/chat/slack/connect?from=integrations";

/**
 * One integration as the directory lists it: its name, one line of state, and one action: a page
 * of the app opened at the section that manages it (`to` with `hash`, which scrolls to and focuses
 * the section), or, to add one, the provider's own consent at once (`href`, a full page there and
 * back), as Linear's Enable and Zapier's Add connection go straight to the vendor.
 */
export interface IntegrationRow {
  id: string;
  name: string;
  /** What it does, in a phrase. */
  does: string;
  /** Its state now, or null while it is read. */
  state: string | null;
  connected: boolean;
  action: "Manage" | "Connect" | "Add";
  to: string;
  /** The section of `to` that manages it. */
  hash?: string;
  /** An address outside the app that starts it, in place of `to`. */
  href?: string;
  /** What is left for the reader to do, with the press that does it (Linear's "Personal Slack account not connected"). */
  follow?: { text: string; action: string; href: string };
}

/** What the directory reads, each as the section that manages it reads it; undefined while read. */
export interface IntegrationReads {
  identities?: Output<"list-chat-identities"> | undefined;
  workspaces?: Output<"list-chat-workspaces"> | undefined;
  settings?: Output<"get-organization-settings"> | undefined;
  accounts?: Output<"list-context-accounts"> | undefined;
  clients?: Output<"list-oauth-clients"> | undefined;
  webhooks?: Output<"list-webhooks"> | undefined;
  apps?: Output<"list-installations"> | undefined;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A row's state: null while its read is on the way, else what it says. */
const once = <T>(read: T | undefined, say: (read: T) => string) =>
  read === undefined ? null : say(read);

type Row = IntegrationRow | null;

function teams(r: IntegrationReads): Row {
  if (r.identities?.teams === false) return null;
  const mine = (r.identities?.items ?? []).filter((i) => i.platform === "teams");
  return {
    id: "teams",
    name: "Microsoft Teams",
    does: "Approval cards and notices in Teams",
    state: once(r.identities, () =>
      mine.length
        ? `Connected as ${mine.map((i) => i.display_name ?? "your Teams account").join(", ")}`
        : "Not connected for you",
    ),
    connected: mine.length > 0,
    action: "Manage",
    to: "/settings/notifications",
    hash: "teams",
  };
}

function microsoft(r: IntegrationReads): Row {
  const tenant = r.settings?.meetings.teams_tenant_id ?? null;
  return {
    id: "microsoft",
    name: "Microsoft 365 tenant",
    does: "Teams meetings, messages, and mail read into cases",
    state: once(r.settings, () => (tenant ? `Connected to tenant ${tenant}` : "Not connected")),
    connected: tenant !== null,
    action: tenant ? "Manage" : "Connect",
    to: "/settings/organization",
    hash: "meetings",
  };
}

/** "In Kettle Basin. Added by Avery Admin on 24 October 2026": where, and who added it when. */
const workspaceLine = (w: NonNullable<IntegrationReads["workspaces"]>["items"][number]) =>
  `In ${w.name}. Added ${w.added_by ? `by ${w.added_by} ` : ""}on ${formatDate(w.created_at)}`;

function slack(r: IntegrationReads): Row {
  if (r.workspaces?.slack === false) return null;
  const spaces = r.workspaces?.items ?? [];
  const mine = (r.identities?.items ?? []).some((i) => i.platform === "slack");
  return {
    id: "slack",
    name: "Slack",
    does: "Approval cards in Slack",
    state: once(r.workspaces, () =>
      spaces.length ? spaces.map(workspaceLine).join(". ") : "Not in a Slack workspace",
    ),
    connected: spaces.length > 0,
    action: spaces.length ? "Manage" : "Add",
    to: "/settings/organization",
    hash: "slack",
    ...(spaces.length ? {} : { href: SLACK_INSTALL }),
    // Added, but the reader's own account is not connected: the second half of approving from Slack.
    ...(spaces.length && r.identities && !mine
      ? {
          follow: {
            text: "Connect your own account to approve from Slack.",
            action: "Connect Slack",
            href: SLACK_CONNECT,
          },
        }
      : {}),
  };
}

function accounts(r: IntegrationReads): Row {
  const available = (r.accounts?.items ?? []).filter((a) => a.available);
  if (r.accounts && available.length === 0) return null;
  const connected = available.filter((a) => a.account);
  return {
    id: "accounts",
    name: "Outlook and SharePoint search",
    does: "Your own mail and files, searched from a case",
    state: once(r.accounts, () =>
      connected.length
        ? `Connected as ${connected.map((a) => a.account).join(", ")}`
        : "Not connected for you",
    ),
    connected: connected.length > 0,
    action: connected.length ? "Manage" : "Connect",
    to: "/settings/accounts",
  };
}

function clients(r: IntegrationReads): Row {
  const allowed = (r.clients?.items ?? []).filter((c) => c.revoked_at === null);
  return {
    id: "clients",
    name: "MCP and API clients",
    does: "Claude Code and other clients acting as a person",
    state: once(r.clients, () =>
      allowed.length ? count(allowed.length, "allowed client") : "None allowed",
    ),
    connected: allowed.length > 0,
    action: "Manage",
    to: "/settings/connections",
  };
}

function webhooks(r: IntegrationReads): Row {
  const on = (r.webhooks?.items ?? []).filter((w) => w.status === "active");
  const failing = (r.webhooks?.items ?? []).filter(isFailing).length;
  const failingText = failing ? `, ${failing} failing` : "";
  return {
    id: "webhooks",
    name: "Webhooks",
    does: "Events sent to your own systems",
    state: once(r.webhooks, () =>
      on.length ? `${count(on.length, "webhook")} on${failingText}` : "None on",
    ),
    connected: on.length > 0,
    action: "Manage",
    to: "/settings/webhooks",
  };
}

function apps(r: IntegrationReads): Row {
  const installed = (r.apps?.items ?? []).filter((a) => a.status === "active");
  return {
    id: "apps",
    name: "Apps",
    does: "Your own systems acting in OfRecord as themselves",
    state: once(r.apps, () =>
      installed.length ? `${count(installed.length, "app")} installed` : "None installed",
    ),
    connected: installed.length > 0,
    action: "Manage",
    to: "/settings/apps",
  };
}

/**
 * The directory's rows (wave 7, SA-5), as Linear's Integrations page and Claude's Connectors list
 * them: one per integration this deployment has, each with its state from the reads its own
 * section makes, and one action to that section; nothing is decided here.
 */
export const integrationRows = (r: IntegrationReads): IntegrationRow[] =>
  [teams, microsoft, slack, accounts, clients, webhooks, apps]
    .map((row) => row(r))
    .filter((row): row is IntegrationRow => row !== null);
