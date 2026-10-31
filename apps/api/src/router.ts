import {
  type Issue,
  newestApiVersion,
  type OperationDefinition,
  queryBoolean,
  unwrapped,
} from "@ofrecord/schemas";
import { answerAt, requestAt } from "@ofrecord/schemas/api-changes";
import type { ApiVersion } from "@ofrecord/schemas/api-versions";
import { nestedPast } from "@ofrecord/schemas/bounded";
import { BODY_NESTING_MAX, BODY_TOO_DEEP } from "@ofrecord/schemas/limits";
import { type Service, UNKNOWN_FIELD, unknownSummary } from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { z } from "zod";
import { apiCallerFrom, badTokenResponse } from "./app-caller.ts";
import { ApiFailure, errorResponse, meta, notSignedIn } from "./caller.ts";

export const API_BASE = "/api/v1";

/** The API version a write's `dry_run` arrived in (docs/api-surface.md, Dry runs). */
const WRITE_DRY_RUN_SINCE = "2026-10-21";

/** `{field}` in a registry path is `:field` to Hono. */
export const honoPath = (path: string) => `${API_BASE}${path.replace(/\{([a-z_]+)\}/g, ":$1")}`;

/** The input fields as the schema declares them, so a query string can be read into the right shapes. */
export const inputShape = (op: OperationDefinition): Record<string, z.ZodType> =>
  op.input instanceof z.ZodObject ? (op.input.shape as Record<string, z.ZodType>) : {};

/**
 * The query string as the operation's input: a list field takes every value, any other key its
 * first. A key the contract does not name is passed on too, so the contract refuses it as it would
 * in a body (ADR 0015); `dry_run` is how the request runs, not input.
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

/** A request's JSON object body, or the refusal every route gives one that is not (static review A8). */
export async function bodyInput(c: Context): Promise<Record<string, unknown>> {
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
    // Counted before an older version's change module walks it, which may recurse (runtime R5-1);
    // the registry counts again for the channels that do not come through here.
    if (nestedPast(parsed, BODY_NESTING_MAX))
      throw invalidRequest(BODY_TOO_DEEP, [{ path: [], message: BODY_TOO_DEEP }]);
    return parsed as Record<string, unknown>;
  }
  throw invalidRequest("Send the request body as a JSON object.");
}

const invalidRequest = (message: string, issues?: Issue[]) =>
  new ApiFailure({
    status: 400,
    code: "invalid",
    message,
    ...(issues ? { details: { issues } } : {}),
  });

/**
 * What a write's query and body may not carry, as Stripe refuses a parameter it does not take
 * wherever it is sent: a query key but `dry_run`, which a write never reads, and a body field that
 * names a path field with another value, which the path would otherwise overrule unsaid.
 */
function strayFields(
  query: readonly string[],
  body: Record<string, unknown>,
  path: Record<string, string>,
): Issue[] {
  const inQuery = query
    .filter((key) => key !== "dry_run")
    .map((key): Issue => ({ path: [key], message: UNKNOWN_FIELD, code: "unknown_field" }));
  const clashing = Object.entries(path)
    .filter(([key, value]) => key in body && body[key] !== value)
    .map(
      ([key]): Issue => ({
        path: [key],
        message: "This field is in the address too, with another value. Send it once.",
        code: "invalid_value",
      }),
    );
  return [...inQuery, ...clashing];
}

/** The operation's input, from the path and the query or body, and how the request asks it to run. */
async function requestInput(c: Context, op: OperationDefinition) {
  const rest = op.method === "GET" ? queryInput(c, op) : await bodyInput(c);
  const path = c.req.param() as Record<string, string>;
  const stray = op.method === "GET" ? [] : strayFields(Object.keys(c.req.queries()), rest, path);
  if (stray.length > 0)
    throw invalidRequest(unknownSummary(stray) ?? stray[0]?.message ?? "", stray);
  const idempotencyKey = c.req.header("idempotency-key");
  const dryRun = queryBoolean.safeParse(c.req.query("dry_run"));
  if (!dryRun.success) throw invalidRequest("dry_run is true or false.");
  return {
    input: { ...rest, ...path },
    run: {
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(dryRun.data ? { dryRun: true } : {}),
    },
  };
}

/** A write's dry run arrived in 2026-10-21; a caller pinned before it is answered as then. */
function refuseEarlyDryRun(op: OperationDefinition, run: { dryRun?: boolean }, version: string) {
  if (run.dryRun && op.kind === "write" && version < WRITE_DRY_RUN_SINCE)
    throw invalidRequest("Only a command can be previewed.");
}

/**
 * `get-meta` answers anyone, with the deployment's own facts and no `meta` (docs/security.md). It
 * takes no input, so a query field is refused as a signed-in caller's is (A-9).
 */
async function deploymentMetaFor(
  c: Context,
  service: Service,
  op: OperationDefinition,
): Promise<Response> {
  const stray = strayFields(Object.keys(c.req.queries()), {}, {});
  if (stray.length > 0) throw invalidRequest(unknownSummary(stray) ?? "", stray);
  // `dry_run` read as every request reads it, so `?dry_run=banana` is 400 signed in or not.
  await requestInput(c, op);
  return c.json(service.deploymentMeta());
}

/**
 * Every registry entry becomes one route, mechanically (docs/api-surface.md, One registry, three
 * outputs): path fields from the path template, the rest from the query on GET and the JSON body
 * otherwise, `dry_run` from the query (a command's preview, and from API version 2026-10-21 a
 * write's rehearsal where its contract takes one; docs/api-surface.md, Dry runs), and the
 * `Idempotency-Key` header on writes. Failures thrown here reach `app.onError`, which answers
 * every route in one shape.
 */
export function bindRegistry(app: Hono<Env>, service: Service, publicUrl: string): void {
  for (const op of service.registry.definitions()) {
    app.on(op.method, honoPath(op.path), async (c) => {
      const caller = await apiCallerFrom(c, { service, publicUrl });
      if (caller === "bad_token") return badTokenResponse(c);
      if (!caller && op.anonymous === "deployment-meta") return deploymentMetaFor(c, service, op);
      if (!caller) return errorResponse(c, notSignedIn());
      const { input, run } = await requestInput(c, op);
      // A caller pinned to an earlier API version may send the request it knew (ADR 0015).
      const version = c.get("apiVersion") ?? newestApiVersion;
      refuseEarlyDryRun(op, run, version);
      const result = await service.execute(
        op.name,
        // The version rides with the request, so a rule dated after a pin keeps its earlier form.
        { ...caller, ...run, apiVersion: version as ApiVersion },
        requestAt(op.name, input, version),
      );
      if (result.replayed) c.header("Idempotent-Replayed", "true");
      // A caller pinned to an earlier API version is answered in the shape it knew (ADR 0015).
      const body = answerAt(op.name, result.body as Record<string, unknown>, version);
      return c.json({ ...body, meta: meta(c, caller, result.syncId) }, result.status as 200);
    });
  }
}
