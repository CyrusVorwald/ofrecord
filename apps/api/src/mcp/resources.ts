import type { CallerContext, Service } from "@ofrecord/service";

/**
 * A Case's material as MCP resources (ADR 0016, section 6; ADR 0018, section 11): each address a
 * registry read, served as the client's person under the same row rules as the tool that reads it,
 * and every read recorded (`client.read`). Every kind's operation is in the registry
 * (mcp.test.ts holds it).
 */
export interface ResourceKind {
  /** RFC 6570 level 1: each `{name}` one path segment. */
  uriTemplate: string;
  name: string;
  title: string;
  description: string;
  /** What a read answers: a rendition's text as it is, anything else as its JSON. */
  mimeType: "text/plain" | "application/json";
  /** The registry read that serves it, its input the template's variables. */
  operation: string;
  /** Fixed input the read takes beside the variables. */
  fixed?: Record<string, unknown>;
  /** The ids a read names, for the audit entry. */
  ids: (input: Record<string, string>) => string[];
}

const each =
  (...names: string[]) =>
  (input: Record<string, string>) =>
    names.map((n) => input[n]).filter((v): v is string => Boolean(v));

export const resourceKinds: readonly ResourceKind[] = [
  {
    uriTemplate: "ofrecord://projects/{project_id}/cases/{case_id}",
    name: "case",
    title: "A case",
    description: "One case with its `evaluation`, steps, evidence, and decisions.",
    mimeType: "application/json",
    operation: "get-case",
    ids: each("case_id"),
  },
  {
    uriTemplate: "ofrecord://projects/{project_id}/cases/{case_id}/history",
    name: "case-history",
    title: "A case's history",
    description:
      "The first 200 entries of a case's history, oldest first, each with its sentence. The get-case-history tool pages through the rest.",
    mimeType: "application/json",
    operation: "get-case-history",
    fixed: { limit: 200 },
    ids: each("case_id"),
  },
  {
    uriTemplate: "ofrecord://document-versions/{document_version_id}/text",
    name: "document-text",
    title: "A document version's text",
    description:
      "The text read from one version of a document. Never authoritative; the version is.",
    mimeType: "text/plain",
    operation: "get-rendition",
    fixed: { kind: "text" },
    ids: each("document_version_id"),
  },
  {
    uriTemplate: "ofrecord://projects/{project_id}/cases/{case_id}/pages/{page_id}",
    name: "page",
    title: "A page",
    description: "A page of working text on a case, at its newest revision.",
    mimeType: "application/json",
    operation: "get-page",
    ids: each("page_id"),
  },
  {
    uriTemplate: "ofrecord://projects/{project_id}/meetings/{meeting_id}",
    name: "meeting",
    title: "A meeting",
    description: "A meeting about a case, with its attendees and transcript source.",
    mimeType: "application/json",
    operation: "get-meeting",
    ids: each("meeting_id"),
  },
  {
    uriTemplate: "ofrecord://projects/{project_id}/meetings/{meeting_id}/transcript",
    name: "transcript",
    title: "A meeting's transcript",
    description:
      "The first 200 segments of a meeting's transcript, in the order said, each with its speaker and time. The list-transcript-segments tool pages through the rest.",
    mimeType: "application/json",
    operation: "list-transcript-segments",
    fixed: { limit: 200 },
    ids: each("meeting_id"),
  },
];

/**
 * The template's variables read from `uri`, segment by segment, or null when it does not match, a
 * malformed percent-escape included.
 */
function match(kind: ResourceKind, uri: string): Record<string, string> | null {
  const template = kind.uriTemplate.split("/");
  const given = uri.split("/");
  if (template.length !== given.length) return null;
  const out: Record<string, string> = {};
  for (const [i, part] of template.entries()) {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    const value = given[i] ?? "";
    if (name && value && !/[?#]/.test(value)) {
      const text = decoded(value);
      if (text === null) return null;
      out[name] = text;
    } else if (part !== value) return null;
  }
  return out;
}

/** A path segment's text, or null for a malformed percent-escape such as `%E0`. */
function decoded(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** The contents of one resource, read as the client's person and recorded; null when no kind matches. */
export async function readResource(
  service: Pick<Service, "execute" | "recordClientRead">,
  caller: CallerContext,
  uri: string,
): Promise<{ uri: string; mimeType: string; text: string } | null> {
  for (const kind of resourceKinds) {
    const input = match(kind, uri);
    if (!input) continue;
    const { body } = await service.execute(kind.operation, caller, { ...kind.fixed, ...input });
    await service.recordClientRead(caller, {
      uri,
      operation: kind.operation,
      ids: kind.ids(input),
    });
    const content = (body as { content?: unknown }).content;
    return kind.mimeType === "text/plain" && typeof content === "string"
      ? { uri, mimeType: kind.mimeType, text: content }
      : { uri, mimeType: "application/json", text: JSON.stringify(body) };
  }
  return null;
}
