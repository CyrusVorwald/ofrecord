import type { OperationDefinition } from "@ofrecord/schemas";
import type { Service } from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { z } from "zod";
import {
  apiErrorOf,
  type CallerDeps,
  callerFrom,
  errorResponse,
  meta,
  notSignedIn,
} from "./caller.ts";

/**
 * Every registry entry becomes one route, mechanically (docs/api-surface.md, One registry, three
 * outputs): path fields from the path template, the rest from the query on GET and the JSON body
 * otherwise, `dry_run` from the query on commands, and the `Idempotency-Key` header on writes.
 */
export const API_BASE = "/api/v1";

/** `{field}` in a registry path is `:field` to Hono. */
export const honoPath = (path: string) => `${API_BASE}${path.replace(/\{([a-z_]+)\}/g, ":$1")}`;

/** The input fields as the schema declares them, so a query string can be read into the right shapes. */
const inputShape = (op: OperationDefinition): Record<string, z.ZodType> =>
  op.input instanceof z.ZodObject ? (op.input.shape as Record<string, z.ZodType>) : {};

/** Whether a field takes a list, once optional and default wrappers are removed. */
export function takesList(schema: z.ZodType): boolean {
  let s: z.ZodType = schema;
  while (s instanceof z.ZodOptional || s instanceof z.ZodDefault || s instanceof z.ZodNullable) {
    s = (s as z.ZodOptional<z.ZodType>).unwrap();
  }
  return s instanceof z.ZodArray;
}

function queryInput(c: Context, op: OperationDefinition): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(inputShape(op))) {
    if (takesList(schema)) {
      const values = c.req.queries(key);
      if (values?.length) out[key] = values;
    } else {
      const value = c.req.query(key);
      if (value !== undefined) out[key] = value;
    }
  }
  return out;
}

async function bodyInput(c: Context): Promise<Record<string, unknown>> {
  const type = c.req.header("content-type") ?? "";
  const raw = await c.req.text();
  if (raw.trim() === "") return {};
  if (!/^application\/json\b/i.test(type)) {
    throw {
      status: 415,
      code: "unsupported_media_type",
      message: "Send the request body as JSON.",
    };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw { status: 400, code: "invalid", message: "The request body is not valid JSON." };
  }
}

export function bindRegistry(app: Hono<Env>, service: Service, deps: CallerDeps): void {
  for (const op of service.registry.definitions()) {
    app.on(op.method, honoPath(op.path), async (c) => {
      try {
        const caller = await callerFrom(c, deps);
        if (!caller) return errorResponse(c, notSignedIn());
        const rest = op.method === "GET" ? queryInput(c, op) : await bodyInput(c);
        const input = { ...rest, ...c.req.param() };
        const idempotencyKey = c.req.header("idempotency-key");
        const dryRun = op.kind === "command" && c.req.query("dry_run") === "true";
        const result = await service.execute(
          op.name,
          {
            ...caller,
            ...(idempotencyKey ? { idempotencyKey } : {}),
            ...(dryRun ? { dryRun } : {}),
          },
          input,
        );
        if (result.replayed) c.header("Idempotent-Replayed", "true");
        return c.json(
          { ...(result.body as Record<string, unknown>), meta: meta(c, caller) },
          result.status as 200,
        );
      } catch (error) {
        const failure = apiErrorOf(error);
        if (failure.status >= 500) console.error(c.get("requestId"), error);
        return errorResponse(c, failure);
      }
    });
  }
}
