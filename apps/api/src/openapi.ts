import type { OpenAPIHono } from "@hono/zod-openapi";
import type { OperationDefinition } from "@ofrecord/schemas";
import { Evaluation, pathFields, Refusal } from "@ofrecord/schemas";
import { unwrapped } from "@ofrecord/service";
import { z } from "zod";
import { type ErrorDetailKey, SESSION_COOKIE } from "./caller.ts";
import { API_BASE } from "./router.ts";

/**
 * The OpenAPI 3.1 document, emitted from the same registry the router binds (docs/api-surface.md):
 * one operation per entry, `operationId` its name, tags by group, the safety tier and kind as
 * extensions, the response envelope every success carries, and every error shape the API answers.
 */
const Meta = z.object({
  actor: z.object({ id: z.string(), kind: z.string(), display_name: z.string() }),
  organization_id: z.string(),
  channel: z.string(),
  request_id: z.string().nullable(),
});

const ErrorBody = z.object({
  error: z.object({ code: z.string(), message: z.string(), request_id: z.string().nullable() }),
});

const Issue = z.object({ path: z.array(z.union([z.string(), z.number()])), message: z.string() });

/** What each field the service may add beside `error` holds; one entry per key the registry reserves. */
const details: Record<ErrorDetailKey, z.ZodType> = {
  issues: z.array(Issue).optional(),
  refusal: Refusal.optional(),
  current: z.object({ case: z.unknown(), evaluation: Evaluation }).optional(),
  report: z.unknown().optional(),
};
const detailsOf = (...keys: ErrorDetailKey[]): z.ZodRawShape =>
  Object.fromEntries(keys.map((k) => [k, details[k]]));

/** Every status the API answers with, its meaning, and what sits beside `error`. */
const errorResponses: Record<number, { description: string; extra?: z.ZodRawShape }> = {
  400: {
    description: "The request is not valid; `issues` names each problem.",
    extra: detailsOf("issues"),
  },
  401: { description: "No one is signed in." },
  403: { description: "The caller may not do this, or a form post came from another site." },
  404: { description: "Nothing the caller can see matches." },
  409: {
    description:
      "The case changed since the caller last saw it, with `current` as it now stands; or a row already exists; or an idempotent request is still in flight.",
    extra: detailsOf("current"),
  },
  415: { description: "The body is not JSON." },
  422: {
    description:
      "The command was refused, with `refusal` saying why in plain language; or the idempotency key was reused with a different body.",
    extra: detailsOf("refusal", "report"),
  },
};

const responseHeaders = z.object({
  "X-Request-Id": z.string(),
  "Idempotent-Replayed": z.literal("true").optional(),
});

/** A query string carries text, so a boolean read from it is documented as a boolean. */
const forQuery = (schema: z.ZodType): z.ZodType =>
  unwrapped(schema) instanceof z.ZodUnion ? z.boolean().optional() : schema;

export function registerOperations(app: OpenAPIHono, operations: readonly OperationDefinition[]) {
  app.openAPIRegistry.registerComponent("securitySchemes", "session", {
    type: "apiKey",
    in: "cookie",
    name: SESSION_COOKIE,
    description: "The session cookie set by /auth/callback after sign-in.",
  });
  const errors = Object.fromEntries(
    Object.entries(errorResponses).map(([status, { description, extra }]) => [
      status,
      {
        description,
        content: {
          "application/json": { schema: extra ? ErrorBody.extend(extra) : ErrorBody },
        },
      },
    ]),
  );
  for (const op of operations) {
    const shape = op.input instanceof z.ZodObject ? op.input.shape : {};
    const inPath = new Set(pathFields(op.path));
    const params = Object.fromEntries(Object.entries(shape).filter(([k]) => inPath.has(k)));
    const rest = Object.fromEntries(Object.entries(shape).filter(([k]) => !inPath.has(k)));
    const isRead = op.method === "GET";
    const query = isRead
      ? Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, forQuery(v as z.ZodType)]))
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
      request: {
        ...(Object.keys(params).length ? { params: z.object(params) } : {}),
        ...(Object.keys(query).length ? { query: z.object(query) } : {}),
        ...(!isRead && Object.keys(rest).length
          ? {
              body: {
                required: true,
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
