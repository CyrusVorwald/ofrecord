import type { OpenAPIHono } from "@hono/zod-openapi";
import type { OperationDefinition } from "@ofrecord/schemas";
import {
  ConflictError,
  ErrorBody,
  InvalidError,
  Meta,
  pathFields,
  RefusedError,
} from "@ofrecord/schemas";
import { fileSizeText, unwrapped } from "@ofrecord/service";
import { z } from "zod";
import { SESSION_COOKIE } from "./caller.ts";
import { API_BASE, inputShape } from "./router.ts";

/** Files go to storage by signed URL, never through `/api`, so a larger body is refused. */
export const API_BODY_LIMIT = 4 * 1024 * 1024;

type ErrorResponse = { description: string; body: z.ZodType };

/**
 * The statuses one operation can answer, from its contract: every operation can be invalid,
 * unsigned, or not found; a body can be too large, not JSON, or a form post from another site; a
 * permission can be missing; a write can meet a taken id or a request still in flight, and a reused
 * Idempotency-Key; only a command that names the Case's version answers 409 with `current`; an
 * operation that declares refusals, read or write, answers 422 with `refusal`; and one that reaches
 * a port that can be away answers 503.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
function errorResponsesFor(op: OperationDefinition): Record<number, ErrorResponse> {
  const hasBody = op.method !== "GET";
  const writes = op.kind !== "read";
  const out: Record<number, ErrorResponse> = {
    400: {
      description: "The request is not valid; `issues` names each problem.",
      body: InvalidError,
    },
    401: { description: "No one is signed in.", body: ErrorBody },
  };
  const forbidden = [
    ...(op.permissions.length ? ["The caller does not hold the permission this needs."] : []),
    ...(op.tier === 4 && !op.tierByRequirementKind ? ["Only a person can do this."] : []),
    ...(hasBody ? ["A form post came from another site."] : []),
  ];
  if (forbidden.length) out[403] = { description: forbidden.join(" "), body: ErrorBody };
  out[404] = { description: "Nothing the caller can see matches.", body: ErrorBody };
  if (writes) {
    const versioned = op.kind === "command" && "expected_version" in inputShape(op);
    out[409] = versioned
      ? {
          description:
            "The case changed since the caller read it: `current` is the case as it now stands and `changes` says what changed since `expected_version`. Or a request with this Idempotency-Key is still in flight (`in_flight`).",
          body: ConflictError,
        }
      : {
          description:
            "A row with this id, slug, or email already exists (`issues` names a taken slug at its field), or a request with this Idempotency-Key is still in flight (`in_flight`).",
          body: InvalidError,
        };
  }
  if (hasBody) {
    out[413] = {
      description: `The request is larger than ${fileSizeText(API_BODY_LIMIT)}.`,
      body: ErrorBody,
    };
    out[415] = { description: "The body is not JSON.", body: ErrorBody };
  }
  const refusals = op.errors ?? [];
  const reused = "Idempotency-Key was used before with a different body.";
  if (refusals.length) {
    const what = op.kind === "command" ? "command" : "request";
    const report = refusals.includes("blocking-findings")
      ? " and `report` listing the blocking findings"
      : "";
    out[422] = {
      description: `The ${what} was refused, with \`refusal\` saying why in plain language${report}${writes ? `; or the ${reused}` : "."}`,
      body: RefusedError,
    };
  } else if (writes) {
    out[422] = { description: `The ${reused}`, body: ErrorBody };
  }
  if (op.unavailable) {
    out[503] = {
      description: "A service this needs is not available. Try again later.",
      body: ErrorBody,
    };
  }
  return out;
}

const responseHeaders = z.object({
  "X-Request-Id": z.string(),
  "Idempotent-Replayed": z.literal("true").optional(),
});

/** A query string carries text, so a boolean read from it is documented as a boolean. */
const forQuery = (schema: z.ZodType): z.ZodType =>
  unwrapped(schema) instanceof z.ZodUnion ? z.boolean().optional() : schema;

/**
 * The OpenAPI 3.1 document, emitted from the same registry the router binds (docs/api-surface.md):
 * one operation per entry, `operationId` its name, tags by group, the safety tier, kind, and
 * confirmation text as extensions, the response envelope every success carries, and the errors that
 * operation can answer. The envelope's shapes come from `@ofrecord/schemas` (envelope.ts), each under
 * its zod `id`, so they appear once under `components.schemas` and by `$ref` everywhere else.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function registerOperations(app: OpenAPIHono, operations: readonly OperationDefinition[]) {
  app.openAPIRegistry.registerComponent("securitySchemes", "session", {
    type: "apiKey",
    in: "cookie",
    name: SESSION_COOKIE,
    description: "The session cookie set by /auth/callback after sign-in.",
  });
  for (const op of operations) {
    const errors = Object.fromEntries(
      Object.entries(errorResponsesFor(op)).map(([status, { description, body }]) => [
        status,
        { description, content: { "application/json": { schema: body } } },
      ]),
    );
    const shape = inputShape(op);
    const inPath = new Set(pathFields(op.path));
    const params = Object.fromEntries(Object.entries(shape).filter(([k]) => inPath.has(k)));
    const rest = Object.fromEntries(Object.entries(shape).filter(([k]) => !inPath.has(k)));
    const isRead = op.method === "GET";
    const query = isRead
      ? Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, forQuery(v)]))
      : op.kind === "command"
        ? { dry_run: z.boolean().optional() }
        : {};
    app.openAPIRegistry.registerPath({
      method: op.method.toLowerCase() as "get" | "post" | "patch" | "delete",
      path: `${API_BASE}${op.path}`,
      operationId: op.name,
      tags: [op.group],
      description: op.description,
      security: [{ session: [] }],
      "x-ofrecord-kind": op.kind,
      "x-ofrecord-tier": op.tier,
      ...(op.tierByRequirementKind ? { "x-ofrecord-tier-by-requirement-kind": true } : {}),
      ...(op.destructive ? { "x-ofrecord-destructive": true } : {}),
      ...(op.errors?.length ? { "x-ofrecord-refusals": op.errors } : {}),
      ...(op.confirmation ? { "x-ofrecord-confirmation": op.confirmation } : {}),
      request: {
        ...(Object.keys(params).length ? { params: z.object(params) } : {}),
        ...(Object.keys(query).length ? { query: z.object(query) } : {}),
        ...(!isRead && Object.keys(rest).length
          ? {
              body: {
                required: Object.values(rest).some((v) => !v.safeParse(undefined).success),
                content: { "application/json": { schema: z.object(rest) } },
              },
            }
          : {}),
        ...(op.kind !== "read"
          ? { headers: z.object({ "Idempotency-Key": z.string().optional() }) }
          : {}),
      },
      responses: {
        [op.status ?? 200]: {
          description:
            op.kind === "read" ? "The result." : "The result, with the response context.",
          headers: responseHeaders,
          content: {
            "application/json": {
              schema: z.intersection(op.output, z.object({ meta: Meta })),
            },
          },
        },
        ...errors,
      },
    });
  }
}

export const documentInfo = {
  openapi: "3.1.0",
  info: {
    title: "OfRecord API",
    version: "1",
    description:
      "Every operation is one registry entry. Sign in with the session cookie; every write may carry an Idempotency-Key and a body as JSON.",
  },
} as const;
