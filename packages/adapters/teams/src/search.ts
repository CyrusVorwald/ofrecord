import {
  CONTEXT_SEARCH_LIMIT,
  type ContextCandidate,
  type ContextLead,
  type ContextSearchGap,
  type ContextSearchPort,
  isJsonObject,
  type JsonObject,
  jsonAt,
  PortError,
  textOf,
} from "@ofrecord/ports";
import { type GraphReaderOptions, graphInstant, listOf, microsoftContext } from "./graph.ts";
import { mailReader, outsideOf } from "./outlook.ts";
import {
  plainText,
  type TeamsPlace,
  teamsKey,
  teamsKeyPlace,
  teamsReader,
} from "./teams-messages.ts";

/**
 * Microsoft 365 search as the person (ADR 0014, section 7): Graph's `/search/query` with their own
 * delegated token, so Microsoft's own permissions decide what they find, over their mail and
 * calendar, the Teams chats and channels they are in, and the SharePoint and OneDrive files they can
 * open. OfRecord keeps none of it; each hit is a lead. Attaching one reads it again as the person
 * (`read`), keyed as a pasted link of it is: a mail by its thread's root Message-ID, a Teams post by
 * its thread. Commercial and GCC search on the commercial registration; GCC High and DoD on the
 * Azure Government one, each in its own cloud's Graph.
 *
 * One request per entity type, since Graph does not mix some of them in one request
 * (https://learn.microsoft.com/en-us/graph/search-concept-overview); a type the person or the tenant
 * may not search (403) is a gap the coverage note names, not a failure.
 */
const EXCERPT_MAX = 500;
const TITLE_MAX = 300;

type EntityType = "message" | "event" | "chatMessage" | "driveItem";

/** The apps each entity type is in. */
const appsOf: Record<EntityType, string[]> = {
  message: ["outlook"],
  event: ["outlook"],
  chatMessage: ["teams"],
  driveItem: ["sharepoint", "onedrive"],
};
const covers = ["outlook", "teams", "sharepoint", "onedrive"] as const;

/** Graph's hit summary with its highlight tags gone, as plain text. */
const plain = (summary: unknown) =>
  plainText((textOf(summary) ?? "").replace(/<\/?c\d+>|<ddd\/>/g, ""))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, EXCERPT_MAX) || null;

const person = (v: unknown) => ({
  name:
    textOf(jsonAt(v, "emailAddress", "name")) ??
    textOf(jsonAt(v, "user", "displayName")) ??
    textOf(jsonAt(v, "emailAddress", "address")) ??
    "Someone",
  address:
    (
      textOf(jsonAt(v, "emailAddress", "address")) ?? textOf(jsonAt(v, "user", "email"))
    )?.toLowerCase() ?? null,
});

const https = (v: unknown) => {
  const u = textOf(v);
  return u?.startsWith("https://") ? u : null;
};

const titled = (t: string | undefined, fallback: string) =>
  (t?.trim() || fallback).slice(0, TITLE_MAX);

/** The place a chat message hit is in: a channel's thread by its root, or a chat's one message. */
function placeOf(r: JsonObject): TeamsPlace | null {
  const id = textOf(r.id);
  if (!id) return null;
  const teamId = textOf(jsonAt(r, "channelIdentity", "teamId"));
  const channelId = textOf(jsonAt(r, "channelIdentity", "channelId"));
  if (teamId && channelId) {
    const rootId = textOf(r.replyToId) ?? id;
    return { in: "channel", teamId, channelId, rootId, messageId: rootId };
  }
  const chatId = textOf(r.chatId);
  return chatId ? { in: "chat", chatId, messageId: id } : null;
}

const driveSource = (webUrl: string | null) =>
  webUrl && /-my\.sharepoint\.(com|us)\//.test(webUrl) ? "onedrive" : "sharepoint";

type Hit = { r: JsonObject; id: string; excerpt: string | null };

/** Each entity type's hit as a lead, or null for one OfRecord cannot attach. */
const leadBuilders: Record<EntityType, (h: Hit) => ContextLead | null> = {
  message: ({ r, id, excerpt }) => ({
    source: "outlook",
    kind: "mail_thread",
    ref: `message:${id}`,
    url: https(r.webLink),
    title: titled(textOf(r.subject), "(no subject)"),
    excerpt,
    author: person(r.from ?? r.sender),
    occurredAt: new Date(textOf(r.receivedDateTime) ?? textOf(r.sentDateTime) ?? 0),
  }),
  event: ({ r, id, excerpt }) => {
    // An event that names no start is not one OfRecord can place.
    const occurredAt = graphInstant(r.start);
    if (!occurredAt) return null;
    return {
      source: "outlook",
      kind: "meeting",
      ref: `event:${id}`,
      url: https(r.webLink),
      title: titled(textOf(r.subject), "Event"),
      excerpt,
      author: person(r.organizer),
      occurredAt,
    };
  },
  chatMessage: ({ r, excerpt }) => {
    const place = placeOf(r);
    if (!place) return null;
    return {
      source: "teams",
      kind: "chat_thread",
      ref: `chat:${teamsKey(place, place.in === "channel")}`,
      url: https(r.webLink) ?? https(r.webUrl),
      title: titled(excerpt?.slice(0, 80), "Teams message"),
      excerpt,
      author: person(r.from),
      occurredAt: new Date(textOf(r.createdDateTime) ?? 0),
    };
  },
  driveItem: ({ r, id, excerpt }) => {
    const driveId = textOf(jsonAt(r, "parentReference", "driveId"));
    if (!driveId) return null;
    const webUrl = https(r.webUrl);
    return {
      source: driveSource(webUrl),
      kind: "document",
      ref: `drive:${encodeURIComponent(driveId)}/${encodeURIComponent(id)}`,
      url: webUrl,
      title: titled(textOf(r.name), "File"),
      excerpt,
      author: person(r.lastModifiedBy ?? r.createdBy),
      occurredAt: new Date(textOf(r.lastModifiedDateTime) ?? 0),
    };
  },
};

function leadOf(type: EntityType, hit: JsonObject): ContextLead | null {
  const resource = jsonAt(hit, "resource");
  const r = isJsonObject(resource) ? resource : {};
  const id = textOf(r.id) ?? textOf(hit.hitId);
  return id ? leadBuilders[type]({ r, id, excerpt: plain(hit.summary) }) : null;
}

/**
 * Each hit as a lead, a mail thread's messages as one lead (its newest, as Graph sorts mail by
 * date), since attaching any of them attaches the thread.
 */
function oncePerThread(type: EntityType, hits: JsonObject[]): ContextLead[] {
  const seen = new Set<string>();
  return hits.flatMap((h) => {
    const thread = type === "message" ? textOf(jsonAt(h, "resource", "conversationId")) : undefined;
    if (thread && seen.has(thread)) return [];
    if (thread) seen.add(thread);
    return leadOf(type, h) ?? [];
  });
}

export function graphSearch(options: GraphReaderOptions): ContextSearchPort {
  const ms = microsoftContext(options);
  const { graph } = ms;
  const mail = mailReader(ms);
  const readTeams = teamsReader(graph);

  /** One entity type's hits as leads; a type Graph will not search for the person is a gap. */
  async function searchType(
    bearer: string,
    type: EntityType,
    query: string,
    size: number,
  ): Promise<{ leads: ContextLead[] } | { gap: ContextSearchGap["reason"] }> {
    try {
      const answered = await graph.query({ bearer }, "search/query", {
        requests: [{ entityTypes: [type], query: { queryString: query }, from: 0, size }],
      });
      const hits = listOf(answered.value).flatMap((v) =>
        listOf(v.hitsContainers).flatMap((c) => listOf(c.hits)),
      );
      return { leads: oncePerThread(type, hits) };
    } catch (error) {
      if (error instanceof PortError && error.code === "access_revoked") throw error;
      if (error instanceof PortError && ["forbidden", "not_found"].includes(error.code))
        return { gap: "not_allowed" };
      if (error instanceof PortError) return { gap: "failed" };
      throw error;
    }
  }

  async function readDrive(bearer: string, inside: string | null, ref: string) {
    let driveId = "";
    let itemId = "";
    try {
      [driveId = "", itemId = ""] = ref.split("/").map(decodeURIComponent);
    } catch {
      // A reference with a broken escape names nothing OfRecord gave.
      return null;
    }
    const r = await graph.get(
      { bearer },
      `drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}?$select=id,name,webUrl,lastModifiedDateTime,lastModifiedBy,createdBy,parentReference`,
    );
    const lead = leadOf("driveItem", { resource: r });
    if (!lead) return null;
    return {
      ...candidateOf(lead, `${driveId}/${itemId}`),
      outside: outsideOf(lead.author.address, inside),
    };
  }

  async function readEvent(bearer: string, inside: string | null, id: string) {
    const r = await graph.get(
      { bearer },
      `me/events/${encodeURIComponent(id)}?$select=id,subject,start,organizer,webLink,iCalUId,bodyPreview`,
      ['outlook.timezone="UTC"'],
    );
    const lead = leadOf("event", { resource: r, summary: r.bodyPreview });
    if (!lead) return null;
    return {
      ...candidateOf(lead, textOf(r.iCalUId) ?? id),
      outside: outsideOf(lead.author.address, inside),
    };
  }

  return {
    provider: "microsoft",
    covers,
    signIn: ms.signIn,

    async search({ grant, query, sources, limit }) {
      const { bearer } = await ms.delegated(grant);
      const wanted = covers.filter((s) => !sources || sources.includes(s));
      const types = (Object.keys(appsOf) as EntityType[]).filter((t) =>
        appsOf[t].some((s) => wanted.includes(s as (typeof covers)[number])),
      );
      const size = Math.min(limit, CONTEXT_SEARCH_LIMIT);
      const answers = await Promise.all(types.map((t) => searchType(bearer, t, query, size)));
      const gaps = new Map<string, ContextSearchGap["reason"]>();
      const leads: ContextLead[] = [];
      answers.forEach((a, i) => {
        const type = types[i] as EntityType;
        if ("gap" in a) for (const s of appsOf[type]) gaps.set(s, a.gap);
        else leads.push(...a.leads);
      });
      const fromWanted = leads
        .filter((l) => (wanted as readonly string[]).includes(l.source))
        .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
        .slice(0, limit);
      return {
        leads: fromWanted,
        searched: wanted.filter((s) => !gaps.has(s)),
        gaps: [...gaps]
          .filter(([s]) => (wanted as readonly string[]).includes(s))
          .map(([source, reason]) => ({ source, reason })),
      };
    },

    async read({ grant, ref }) {
      const access = await ms.delegated(grant);
      const at = ref.indexOf(":");
      const kind = ref.slice(0, at);
      const rest = ref.slice(at + 1);
      const inside = access.account?.split("@")[1]?.toLowerCase() ?? null;
      const readers: Record<string, () => Promise<(ContextCandidate & { source: string }) | null>> =
        {
          message: async () => {
            const thread = await mail.threadOfMessage({ grant }, rest);
            return thread ? { ...thread, source: "outlook" } : null;
          },
          event: () => readEvent(access.bearer, inside, rest),
          drive: () => readDrive(access.bearer, inside, rest),
          chat: async () => {
            const named = teamsKeyPlace(rest);
            if (!named) return null;
            const found = await readTeams(
              { bearer: access.bearer },
              access.tenantId,
              named.place,
              named.thread,
            );
            return found ? { ...found, source: "teams" } : null;
          },
        };
      const reader = at > 0 ? readers[kind] : undefined;
      if (!reader) return null;
      try {
        return await reader();
      } catch (error) {
        if (error instanceof PortError && ["not_found", "forbidden"].includes(error.code))
          return null;
        throw error;
      }
    },
  };
}

/** A lead as the item it attaches as, with its app's stable id. */
function candidateOf(lead: ContextLead, externalId: string): ContextCandidate & { source: string } {
  return {
    source: lead.source,
    kind: lead.kind,
    externalId: externalId.slice(0, 500),
    url: lead.url,
    title: lead.title,
    text: lead.excerpt,
    author: lead.author,
    occurredAt: lead.occurredAt,
    outside: false,
  };
}
