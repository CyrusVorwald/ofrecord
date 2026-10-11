import { type OperationDefinition, queryBoolean, unwrapped } from "@ofrecord/schemas";
import type { Service } from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { z } from "zod";
import { ApiFailure, callerFrom, errorResponse, meta, notSignedIn } from "./caller.ts";

export const API_BASE = "/api/v1";

/** `{field}` in a registry path is `:field` to Hono. */
export const honoPath = (path: string) => `${API_BASE}${path.replace(/\{([a-z_]+)\}/g, ":$1")}`;

/** The input fields as the schema declares them, so a query string can be read into the right shapes. */
export const inputShape = (op: OperationDefinition): Record<string, z.ZodType> =>
  op.input instanceof z.ZodObject ? (op.input.shape as Record<string, z.ZodType>) : {};

/**
 * The query string as the operation's input: a list field takes every value, any other key its
 * first. A key the contract does not name is passed on too, so the contract refuses it as it would
 * in a body (ADR 0019); `dry_run` is how the request runs, not input.
 */
function queryInput(c: Context, op: OperationDefinition): Record<string, unknown> {
  const shape = inputShape(op);
  const out: Record<string, unknown> = {};
  for (const [key, values] of Object.entries(c.req.queries())) {
    if (key === "dry_run" || !values.length) continue;
    const schema = shape[key];
    out[key] = schema && unwrapped(schema) instanceof z.ZodArray ? values : values[0];
  }
  return out;
}

async function bodyInput(c: Context): Promise<Record<string, unknown>> {
  const type = c.req.header("content-type") ?? "";
  const raw = await c.req.text();
  if (raw.trim() === "") return {};
  if (!/^application\/json\b/i.test(type)) {
    throw new ApiFailure({
      status: 415,
      code: "unsupported_media_type",
      message: "Send the request body as JSON.",
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  throw invalidRequest("Send the request body as a JSON object.");
}

const invalidRequest = (message: string) =>
  new ApiFailure({ status: 400, code: "invalid", message });

/** The operation's input, the path winning, and how the request asks it to run. */
async function requestInput(c: Context, op: OperationDefinition) {
  const rest = op.method === "GET" ? queryInput(c, op) : await bodyInput(c);
  const idempotencyKey = c.req.header("idempotency-key");
  const dryRun = queryBoolean.safeParse(c.req.query("dry_run"));
  if (!dryRun.success) throw invalidRequest("dry_run is true or false.");
  return {
    input: { ...rest, ...c.req.param() },
    run: {
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(dryRun.data ? { dryRun: true } : {}),
    },
  };
}

/**
 * Every registry entry becomes one route, mechanically (docs/api-surface.md, One registry, three
 * outputs): path fields from the path template, the rest from the query on GET and the JSON body
 * otherwise, `dry_run` from the query (the service previews only a command), and the
 * `Idempotency-Key` header on writes. Failures thrown here reach `app.onError`, which answers
 * every route in one shape.
 */
export function bindRegistry(app: Hono<Env>, service: Service): void {
  for (const op of service.registry.definitions()) {
    app.on(op.method, honoPath(op.path), async (c) => {
      const caller = await callerFrom(c, { service });
      if (!caller) return errorResponse(c, notSignedIn());
      const { input, run } = await requestInput(c, op);
      const result = await service.execute(op.name, { ...caller, ...run }, input);
      if (result.replayed) c.header("Idempotent-Replayed", "true");
      return c.json(
        { ...(result.body as Record<string, unknown>), meta: meta(c, caller, result.syncId) },
        result.status as 200,
      );
    });
  }
}
