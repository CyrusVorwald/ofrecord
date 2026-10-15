import type { CallerContext, Service } from "@ofrecord/service";

/**
 * A Case's material as MCP resources (ADR 0016, section 6; ADR 0018, section 11): each address a
 * registry read, served as the client's person under the same row rules as the tool that reads it,
 * and every read recorded (`client.read`). A template whose operation the registry does not hold
 * is not offered; pages (`get-page`), Meetings (`get-meeting`) and their transcripts
 * (`list-transcript-segments`) are all held since wave 6's slices merged (mcp.test.ts reads each).
 */
export interface ResourceKind {
  /** RFC 6570 level 1: each `{name}` one path segment. */
  uriTemplate: string;
  name: string;
  title: string;
  description: string;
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

const resourceKinds: readonly ResourceKind[] = [
  {
    uriTemplate: "ofrecord://projects/{project_id}/cases/{case_id}",
    name: "case",
    title: "A case",
    description: "One case with its evaluation, requirements, evidence, and decisions.",
    operation: "get-case",
    ids: each("case_id"),
  },
  {
    uriTemplate: "ofrecord://projects/{project_id}/cases/{case_id}/history",
    name: "case-history",
    title: "A case's history",
    description: "Every entry of a case's history, oldest first, each with its sentence.",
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
    operation: "get-rendition",
    fixed: { kind: "text" },
    ids: each("document_version_id"),
  },
  {
    uriTemplate: "ofrecord://projects/{project_id}/cases/{case_id}/pages/{page_id}",
    name: "page",
    title: "A page",
    description: "A page of working text on a case, at its newest revision.",
    operation: "get-page",
    ids: each("page_id"),
  },
  {
    uriTemplate: "ofrecord://projects/{project_id}/meetings/{meeting_id}",
    name: "meeting",
    title: "A meeting",
    description: "A meeting about a case, with its attendees and transcript source.",
    operation: "get-meeting",
    ids: each("meeting_id"),
  },
  {
    uriTemplate: "ofrecord://projects/{project_id}/meetings/{meeting_id}/transcript",
    name: "transcript",
    title: "A meeting's transcript",
    description: "The segments of a meeting's transcript, each with its speaker and time.",
    operation: "list-transcript-segments",
    ids: each("meeting_id"),
  },
];

/** The kinds this registry can serve: those whose operation it holds. */
export const servedKinds = (has: (operation: string) => boolean) =>
  resourceKinds.filter((k) => has(k.operation));

/** The template's variables read from `uri`, segment by segment, or null when it does not match. */
function match(kind: ResourceKind, uri: string): Record<string, string> | null {
  const template = kind.uriTemplate.split("/");
  const given = uri.split("/");
  if (template.length !== given.length) return null;
  const out: Record<string, string> = {};
  for (const [i, part] of template.entries()) {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    const value = given[i] ?? "";
    if (name && value && !/[?#]/.test(value)) out[name] = decodeURIComponent(value);
    else if (part !== value) return null;
  }
  return out;
}

/** The contents of one resource, read as the client's person and recorded; null when no kind matches. */
export async function readResource(
  service: Pick<Service, "execute" | "recordClientRead">,
  kinds: readonly ResourceKind[],
  caller: CallerContext,
  uri: string,
): Promise<{ uri: string; mimeType: string; text: string } | null> {
  for (const kind of kinds) {
    const input = match(kind, uri);
    if (!input) continue;
    const { body } = await service.execute(kind.operation, caller, { ...kind.fixed, ...input });
    await service.recordClientRead(caller, {
      uri,
      operation: kind.operation,
      ids: kind.ids(input),
    });
    const content = (body as { content?: unknown }).content;
    return kind.operation === "get-rendition" && typeof content === "string"
      ? { uri, mimeType: "text/plain", text: content }
      : { uri, mimeType: "application/json", text: JSON.stringify(body) };
  }
  return null;
}
