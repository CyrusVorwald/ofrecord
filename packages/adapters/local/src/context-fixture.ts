import { readFile } from "node:fs/promises";
import {
  type ContextCandidate,
  type ContextCandidateKind,
  type ContextSourcePort,
  PortError,
} from "@ofrecord/ports";

/**
 * The dev profile's context connectors (ADR 0014, section 7): items of a pretend Teams, Outlook,
 * and Slack, read from a committed file (`dev/context-items.json`), so a person can paste a link
 * and see the Case's Context tab without a tenant. A link is
 * `https://context.ofrecord.test/<source>/<id>`; the host is reserved, so nothing calls out. Each
 * app is one port; it only reads.
 */
export interface FixtureContextItem {
  source: string;
  kind: ContextCandidateKind;
  id: string;
  title: string;
  text: string | null;
  author: { name: string; address: string | null };
  occurred_at: string;
  outside: boolean;
}

const HOST = "context.ofrecord.test";

export const fixtureContextUrl = (source: string, id: string) =>
  `https://${HOST}/${source}/${encodeURIComponent(id)}`;

/** The source and id a fixture link names, or null when it is not one. */
function parsed(url: string): { source: string; id: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const [, source, id] = u.pathname.split("/");
  if (u.protocol !== "https:" || u.hostname !== HOST || !source || !id) return null;
  return { source, id: decodeURIComponent(id) };
}

const candidate = (item: FixtureContextItem): ContextCandidate => ({
  kind: item.kind,
  externalId: item.id,
  url: fixtureContextUrl(item.source, item.id),
  title: item.title,
  text: item.text,
  author: item.author,
  occurredAt: new Date(item.occurred_at),
  outside: item.outside,
});

/** One app's connector over the fixture items of that app; `items` is its own copy. */
export function fixtureContextSource(
  source: string,
  kinds: readonly ContextCandidateKind[],
  items: readonly FixtureContextItem[],
): ContextSourcePort & { remove(id: string): void } {
  const held = new Map(items.filter((i) => i.source === source).map((i) => [i.id, i]));
  return {
    source,
    kinds,
    async resolve({ url }) {
      const link = parsed(url);
      if (!link || link.source !== source) return null;
      const item = held.get(link.id);
      if (!item) throw new PortError("not_found", "That item is not there.");
      return candidate(item);
    },
    async fetch({ externalId }) {
      const item = held.get(externalId);
      return item ? candidate(item) : null;
    },
    remove(id) {
      held.delete(id);
    },
  };
}

/** The fixture file's items, for the profile to make one connector per app. */
export async function readContextFixture(path: string): Promise<FixtureContextItem[]> {
  const file = JSON.parse(await readFile(path, "utf8")) as { items: FixtureContextItem[] };
  return file.items;
}
