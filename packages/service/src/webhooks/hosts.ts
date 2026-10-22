import type { AppManifest } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { invalid } from "../errors.ts";
import { one, type Tx } from "../session/index.ts";
import { hostOf } from "./destination.ts";

/**
 * Where an App may send (ADR 0014, section 1; static review B2): only to the hosts its approved
 * manifest lists, each with its purpose, as Slack enforces a manifest's outgoing domains at
 * runtime. A listed host covers its own subdomains. Checked when an App makes a webhook or names a
 * callback, and again at every try, so a version that drops a host stops what was sent there.
 */

/** An App's name and the hosts its approved manifest lists. */
export interface AppHosts {
  name: string;
  hosts: string[];
}

/** The approved hosts of an Installation, read in the caller's transaction. */
export async function appHostsOf(tx: Tx, installationId: string): Promise<AppHosts | undefined> {
  const found = await one<{ name: string; manifest: AppManifest }>(
    tx,
    sql`SELECT name, manifest FROM installations WHERE id = ${installationId}`,
  );
  return found && { name: found.name, hosts: (found.manifest.hosts ?? []).map((h) => h.host) };
}

const covers = (approved: string, host: string) =>
  host === approved || host.endsWith(`.${approved}`);

const listed = (hosts: readonly string[]) =>
  hosts.length === 0
    ? "no host"
    : hosts.length === 1
      ? `${hosts[0]} only`
      : `${hosts.slice(0, -1).join(", ")} and ${hosts.at(-1)} only`;

/** Why an App may not send to `url`, or null: its host is not among those it was approved for. */
export function hostRefusal(app: AppHosts, url: string): string | null {
  const host = URL.canParse(url) ? hostOf(new URL(url)) : "";
  if (app.hosts.some((h) => covers(h.toLowerCase(), host))) return null;
  return `${app.name} was approved to send to ${listed(app.hosts)}, and ${host} is not one of them.`;
}

/** Refuses an App's address outside its approved hosts, as the field's problem. */
export async function requireApprovedHost(
  tx: Tx,
  installationId: string | undefined,
  url: string | undefined,
  path: (string | number)[],
): Promise<void> {
  if (!installationId || url === undefined) return;
  const app = await appHostsOf(tx, installationId);
  const refused = app && hostRefusal(app, url);
  if (refused) throw invalid(refused, [{ path, message: refused }]);
}
