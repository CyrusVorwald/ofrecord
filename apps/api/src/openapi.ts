import {
  API_VERSION_HEADER,
  apiVersions,
  assistantOf,
  ConflictError,
  Drafted,
  ErrorBody,
  fieldSets,
  InvalidError,
  Meta,
  newestApiVersion,
  type OperationDefinition,
  pathFields,
  personOnly,
  personOnlyMessage,
  queryBoolean,
  RELEASE_HEADER,
  RefusedError,
  servedSentence,
  sinceOf,
} from "@ofrecord/schemas";
import { API_BODY_LIMIT } from "@ofrecord/schemas/limits";
import { fileSizeText, OWN_VERSION, refusedForApps } from "@ofrecord/service";
import { z } from "zod";
import { SESSION_COOKIE } from "./caller.ts";
import { openResponseEnums } from "./open-enums.ts";
import { type Node, REF, type Schemas, schemaComponents } from "./openapi-schemas.ts";
import { API_BASE, inputShape } from "./router.ts";

/** An error answer: its words, its body, and any headers it carries beside every response's. */
type ErrorResponse = { description: string; body: z.ZodType; headers?: Record<string, Json> };
type Json = unknown;

/** `Retry-After` on an error, sent only when the wait is known (RFC 9110, 10.2.3). */
const retryAfter = {
  "Retry-After": {
    description: "The number of seconds to wait before the same request, when the wait is known.",
    schema: { type: "integer", minimum: 1 },
  },
};

/**
 * The error answers that read the same on every operation that can give them, each one component
 * under `components.responses`, which an operation refers to rather than repeats.
 */
const sharedErrors = {
  Invalid: {
    description: `The request is not valid; \`issues\` names each problem, a field the operation does not take among them. Or ${API_VERSION_HEADER} names an API version this deployment does not serve (\`unsupported_api_version\`).`,
    body: InvalidError,
  },
  NotSignedIn: {
    description: "No one is signed in, or the App's token is missing, expired, or revoked.",
    body: ErrorBody,
  },
  NotFound: { description: "Nothing the caller can see matches.", body: ErrorBody },
  ApiVersionRetired: {
    description: `${API_VERSION_HEADER} names an API version this deployment no longer serves (\`api_version_retired\`).`,
    body: ErrorBody,
  },
  TooLarge: {
    description: `The request is larger than ${fileSizeText(API_BODY_LIMIT)}.`,
    body: ErrorBody,
  },
  NotJson: { description: "The body is not JSON.", body: ErrorBody },
  TooManyRequests: {
    description:
      "The caller sent too many of these in a short time, or has too many running at once (`too_many_requests`). `Retry-After`, when present, is the number of seconds to wait.",
    body: ErrorBody,
    headers: retryAfter,
  },
  Unavailable: {
    description:
      "A service this needs is not available. Try again later. `Retry-After`, when present, is the number of seconds to wait.",
    body: ErrorBody,
    headers: retryAfter,
  },
} satisfies Record<string, ErrorResponse>;
const sharedName = new Map<ErrorResponse, string>(
  Object.entries(sharedErrors).map(([name, response]) => [response, name]),
);

/** A write's 409: the case changed since `expected_version`, or a taken row; a key in flight. */
function conflictOf(op: OperationDefinition): ErrorResponse {
  const inFlight = "a request with this Idempotency-Key is still in flight (`in_flight`).";
  if (op.kind === "command" && "expected_version" in inputShape(op))
    return {
      description: `The case changed since the caller read it: \`current\` is the case as it now stands and \`changes\` says what changed since \`expected_version\`. Or ${inFlight}`,
      body: ConflictError,
    };
  return {
    description: `A row with this id, slug, or email already exists (\`issues\` names a taken slug at its field), or ${inFlight}`,
    body: InvalidError,
  };
}

/** Why the operation answers 403, each a sentence: a permission, its own refusal, a person only, a cross-site post. */
const forbiddenOf = (op: OperationDefinition, hasBody: boolean): string[] => [
  ...(op.permissions.length ? ["The caller does not hold the permission this needs."] : []),
  ...(op.forbidden ? [op.forbidden] : []),
  ...(personOnly(op) ? [personOnlyMessage(op)] : []),
  ...(hasBody ? ["A form post came from another site."] : []),
];

/**
 * The statuses one operation can answer, from its contract: every operation can be invalid,
 * unsigned, or not found; a body can be too large, not JSON, or a form post from another site; a
 * permission can be missing; a write can meet a taken id or a request still in flight, and a reused
 * Idempotency-Key; only a command that names the Case's version answers 409 with `current`; an
 * operation that declares refusals, read or write, answers 422 with `refusal`; one held to a limit
 * per person, or a write whose dry run is counted, answers 429; and one that reaches a port that
 * can be away answers 503.
 */
function errorResponsesFor(op: OperationDefinition): Record<number, ErrorResponse> {
  const hasBody = op.method !== "GET";
  const writes = op.kind !== "read";
  const out: Record<number, ErrorResponse> = {
    400: sharedErrors.Invalid,
    401: sharedErrors.NotSignedIn,
  };
  const forbidden = forbiddenOf(op, hasBody);
  if (forbidden.length) out[403] = { description: forbidden.join(" "), body: ErrorBody };
  out[404] = sharedErrors.NotFound;
  if (writes) out[409] = conflictOf(op);
  if (hasBody) {
    out[413] = sharedErrors.TooLarge;
    out[415] = sharedErrors.NotJson;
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
  out[410] = sharedErrors.ApiVersionRetired;
  return { ...out, ...waitsOf(op) };
}

/**
 * The answers that say to wait: 429 for one held to a limit per person, or a write whose dry run
 * is counted (`limitDryRuns`), and 503 for one that reaches a port that can be away.
 */
const waitsOf = (op: OperationDefinition): Record<number, ErrorResponse> => ({
  ...(op.limited || (op.kind === "write" && op.dryRun)
    ? { 429: sharedErrors.TooManyRequests }
    : {}),
  ...(op.unavailable ? { 503: sharedErrors.Unavailable } : {}),
});

/**
 * The headers on every response, errors included: the request id, the API version it was served
 * at, and the build. Each is a component, referred to from every response.
 */
const headerComponents = {
  "X-Request-Id": "The id the server made for this response.",
  [API_VERSION_HEADER]: "The API version the response is in.",
  [RELEASE_HEADER]: "The build that answered.",
};
const everyResponse = Object.fromEntries(
  Object.keys(headerComponents).map((name) => [name, { $ref: `#/components/headers/${name}` }]),
);
const successHeaders = {
  ...everyResponse,
  "Idempotent-Replayed": {
    description: "This answers an earlier request with the same Idempotency-Key.",
    schema: { type: "string" as const, enum: ["true"] },
  },
};
const requestVersion = z
  .string()
  .meta({
    description: `The API version to serve the request at; the newest when absent. ${servedSentence()}`,
  })
  .optional();

/** A query string carries text, so a boolean read from it is documented as a boolean. */
const forQuery = (schema: z.ZodType): z.ZodType =>
  schema === queryBoolean ? z.boolean().optional() : schema;

/** Where an operation's input travels: path fields, the query on a read or `dry_run` on a write, a JSON body, and `Idempotency-Key` on a write. */
function requestOf(op: OperationDefinition) {
  const shape = inputShape(op);
  const inPath = new Set(pathFields(op.path));
  const params = Object.fromEntries(Object.entries(shape).filter(([k]) => inPath.has(k)));
  const rest = Object.fromEntries(Object.entries(shape).filter(([k]) => !inPath.has(k)));
  const isRead = op.method === "GET";
  if ((isRead || !Object.keys(rest).length) && Object.keys(ownMeta(op)).length)
    throw new Error(
      `${op.name} has no body to carry the input's own metadata, so the OpenAPI document would drop a rule MCP publishes.`,
    );
  const query = isRead
    ? Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, forQuery(v)]))
    : op.kind === "command"
      ? { dry_run: z.boolean().optional() }
      : op.kind === "write" && op.dryRun
        ? // A write's dry run rehearses it and stores nothing (owner, 24 October).
          { dry_run: z.boolean().optional() }
        : {};
  return {
    ...(Object.keys(params).length ? { params: z.object(params) } : {}),
    ...(Object.keys(query).length ? { query: z.object(query) } : {}),
    ...(!isRead && Object.keys(rest).length
      ? {
          body: {
            required: Object.values(rest).some((v) => !v.safeParse(undefined).success),
            content: { "application/json": { schema: bodyOf(op, rest) } },
          },
        }
      : {}),
    headers: z.object({
      [API_VERSION_HEADER]: requestVersion,
      ...(op.kind !== "read" ? { "Idempotency-Key": z.string().optional() } : {}),
    }),
  };
}

/**
 * The field sets an input names exactly one of (`fieldSets`), as JSON Schema says it: each set
 * required and none of the others' fields present.
 */
function exactlyOneOf(sets: readonly (readonly string[])[]) {
  const all = [...new Set(sets.flat())];
  return sets.map((set) => {
    const others = all.filter((f) => !set.includes(f));
    return {
      required: [...set],
      ...(others.length ? { not: { anyOf: others.map((f) => ({ required: [f] })) } } : {}),
    };
  });
}

/** The input's own registry metadata, without the `id` a shared shape is named by. */
function ownMeta(op: OperationDefinition): Record<string, unknown> {
  const { id: _, ...own } = z.globalRegistry.get(op.input) ?? {};
  return own;
}

/**
 * A body's schema, with the input's own metadata (save-permission-rule's `dependentRequired`, which
 * MCP's tool schema carries too) and which fields it names exactly one of; the input's own stays
 * plain of `oneOf` for MCP.
 */
function bodyOf(op: OperationDefinition, fields: Record<string, z.ZodType>) {
  const sets = fieldSets.get(op.input)?.sets;
  const own = ownMeta(op);
  const named = Object.entries(
    (own.dependentRequired ?? {}) as Record<string, readonly string[]>,
  ).flatMap(([field, needs]) => [field, ...needs]);
  const missing = named.filter((f) => !(f in fields));
  if (missing.length)
    throw new Error(
      `${op.name}'s dependentRequired names ${missing.join(", ")}, which the body does not carry, so the OpenAPI document would publish a rule it cannot keep.`,
    );
  const meta = { ...own, ...(sets ? { oneOf: exactlyOneOf(sets) } : {}) };
  const body = z.strictObject(fields);
  return Object.keys(meta).length ? body.meta(meta) : body;
}

const responseOf = ({ description, body, headers }: ErrorResponse) => ({
  description,
  headers: { ...everyResponse, ...headers },
  content: { "application/json": { schema: body } },
});

/**
 * The components every operation refers to: the shared error answers, the headers, and how a
 * caller signs in, by the session or by an App's token for the operations an App may call.
 */
function sharedComponents(schemas: Schemas, operations: readonly OperationDefinition[]) {
  const responses: Record<string, Json> = {};
  for (const [name, { description, body, headers }] of Object.entries(sharedErrors) as [
    string,
    ErrorResponse,
  ][]) {
    const id = z.globalRegistry.get(body)?.id;
    // The operations' own errors carry each body as a component, which this refers to; the
    // snapshot test holds every reference resolved.
    if (!id) throw new Error(`The error body of ${name} needs a zod id.`);
    schemas.reference(body);
    responses[name] = {
      description,
      headers: { ...everyResponse, ...headers },
      content: { "application/json": { schema: { $ref: `${REF}${id}` } } },
    };
  }
  // Node's HTTP server answers this itself, with no body, before the app reads the request: a request
  // line and headers over its 16 KB limit, such as a list of ids too long for a query string.
  responses.HeadersTooLarge = {
    description:
      "The request line and headers are larger than 16 KB, such as a query string naming too many ids; the server answers before reading it, with no body. Send fewer at a time.",
  };
  // No operation carries the body inline, so it is a component of its own.
  schemas.named("Drafted", Drafted);
  responses.Drafted = {
    description:
      "Held as a Draft for a person to confirm in OfRecord, instead of run: only a write by the assistant, an outside client, or an Agent is held, and nothing is held until Drafts are built.",
    headers: everyResponse,
    content: { "application/json": { schema: { $ref: `${REF}Drafted` } } },
  };
  const headers = Object.fromEntries(
    Object.entries(headerComponents).map(([name, description]) => [
      name,
      { description, required: true, schema: { type: "string" } },
    ]),
  );
  const securitySchemes = {
    session: {
      type: "apiKey",
      in: "cookie",
      name: `__Host-${SESSION_COOKIE}`,
      description: `The session cookie set by /auth/callback after sign-in; \`${SESSION_COOKIE}\` on a plain-HTTP development deployment.`,
    },
    // An Installation's token, sent as `Authorization: Bearer` (ADR 0014, section 1): each Scope it
    // is granted is a registry operation, named as the OAuth scope `/oauth/token` writes.
    app: {
      type: "oauth2",
      description:
        "An App's bearer token, from its Installation's client credentials at /oauth/token. Each scope is an operation an App may call, granted when the App is installed.",
      flows: {
        clientCredentials: {
          tokenUrl: "/oauth/token",
          scopes: Object.fromEntries(
            operations
              .filter((op) => forApps(op) && op.name !== OWN_VERSION)
              .map((op) => [op.name, firstSentence(op.description)]),
          ),
        },
      },
    },
  };
  return { responses, headers, securitySchemes };
}

/** Whether an App may be granted the operation as a Scope (ADR 0014, section 1). */
const forApps = (op: OperationDefinition) => refusedForApps(op) === null;

/** The text's first sentence, which names an operation as a scope. */
const firstSentence = (text: string) => text.split(/(?<=[.!?])\s/)[0] ?? text;

/**
 * Who may call an operation: a signed-in person, or an App's token holding it as a scope (any
 * App's token, for its own next version). An operation answered without sign-in too lists no
 * requirement first.
 */
const securityOf = (op: OperationDefinition) => [
  ...(op.anonymous ? [{}] : []),
  { session: [] },
  // Any App's token submits its own next version, granted or not (service apps/gate.ts).
  ...(forApps(op) ? [{ app: op.name === OWN_VERSION ? [] : [op.name] }] : []),
];

/** An operation's parameters: its path fields, then its query, then its headers. */
function parametersOf(op: OperationDefinition, schemas: Schemas) {
  const { params, query, headers } = requestOf(op);
  const listed = (where: "path" | "query" | "header", fields: Record<string, z.ZodType>) =>
    Object.entries(fields).map(([name, field]) => {
      const schema = schemas.input(field) as Record<string, Json>;
      const description = typeof schema.description === "string" ? schema.description : undefined;
      return {
        in: where,
        name,
        required: where === "path" || !field.safeParse(undefined).success,
        ...(description ? { description } : {}),
        schema,
      };
    });
  return [
    ...listed("path", params?.shape ?? {}),
    ...listed("query", query?.shape ?? {}),
    ...listed("header", headers.shape),
  ];
}

/**
 * The OpenAPI 3.1 document, emitted from the registry the router binds (docs/api-surface.md): one
 * operation per entry, `operationId` its name, tags by group, the safety tier, kind, and
 * confirmation text as extensions, the response envelope every success carries, and the errors that
 * operation can answer. Every schema is zod's own JSON Schema (quality api A-3), each shape with a
 * zod `id` once under `components.schemas` and by `$ref` everywhere else. A pure function of the
 * contracts: it reads no app, no profile, and no database.
 */
export function openApiDocument(operations: readonly OperationDefinition[]) {
  const schemas = schemaComponents();
  const shared = sharedComponents(schemas, operations);
  const paths: Record<string, Record<string, Node>> = {};
  const written: Node[] = [];
  for (const op of operations) {
    const path = `${API_BASE}${op.path}`;
    const body = requestOf(op).body;
    paths[path] ??= {};
    const operation: Node = {
      operationId: op.name,
      tags: [op.group],
      description: op.description,
      security: securityOf(op),
      ...extensionsOf(op),
      parameters: parametersOf(op, schemas),
      ...(body
        ? {
            requestBody: {
              required: body.required,
              content: {
                "application/json": {
                  schema: schemas.input(body.content["application/json"].schema),
                },
              },
            },
          }
        : {}),
      responses: {
        [op.status ?? 200]: successOf(op, schemas),
        ...draftedOf(op),
        ...errorsOf(op, schemas),
      },
    };
    paths[path][op.method.toLowerCase()] = operation;
    written.push(operation);
  }
  const components = schemas.all(written);
  return openResponseEnums({
    ...documentInfo,
    paths,
    webhooks: {},
    components: {
      schemas: components,
      responses: shared.responses,
      headers: shared.headers,
      parameters: {},
      securitySchemes: shared.securitySchemes,
    },
  });
}

/** A response whose body is still a zod schema, with the body converted. */
function withSchema(
  response: { content: { "application/json": { schema: z.ZodType } } } & Record<string, unknown>,
  schemas: Schemas,
) {
  return {
    ...response,
    content: {
      "application/json": { schema: schemas.output(response.content["application/json"].schema) },
    },
  };
}

/**
 * An operation's success: its result with the response context, as `allOf`, so a result that is a
 * component stays a reference. A write whose own success is 202 may answer with a Draft under the
 * same status, so its body is either (ADR 0017, section 8).
 */
function successOf(op: OperationDefinition, schemas: Schemas) {
  const context = z.object({ meta: op.anonymous ? Meta.optional() : Meta });
  const result = { allOf: [schemas.output(op.output), schemas.output(context)] };
  const held = op.kind !== "read" && op.status === 202;
  return {
    description:
      op.kind === "read"
        ? "The result."
        : `The result, with the response context.${held ? " Or the write held as a Draft for a person to confirm." : ""}`,
    headers: successHeaders,
    content: {
      "application/json": {
        schema: held ? { anyOf: [result, schemas.output(Drafted)] } : result,
      },
    },
  };
}

/** Any other write may be held for a person instead, from the first API version (ADR 0017, section 8). */
const draftedOf = (op: OperationDefinition) =>
  op.kind === "read" || op.status === 202
    ? {}
    : { 202: { $ref: "#/components/responses/Drafted" } };

/** What OpenAPI cannot say of an operation, as `x-ofrecord-` extensions, and its deprecation. */
const extensionsOf = (op: OperationDefinition) => ({
  "x-ofrecord-kind": op.kind,
  "x-ofrecord-since": sinceOf(op),
  ...(op.deprecation ? { deprecated: true, "x-ofrecord-deprecation": op.deprecation } : {}),
  "x-ofrecord-tier": op.tier,
  ...(op.tierByRequirementKind ? { "x-ofrecord-tier-by-requirement-kind": true } : {}),
  ...(op.overridesChecks ? { "x-ofrecord-tier-with-check-overrides": 4 } : {}),
  ...(op.destructive ? { "x-ofrecord-destructive": true } : {}),
  ...(op.idempotent ? { "x-ofrecord-idempotent": true } : {}),
  // What the assistant and an outside client may do with it by themselves (ADR 0013, section 3).
  "x-ofrecord-assistant": assistantOf(op),
  // A query cannot say in OpenAPI which of its parameters go together, so a read says it here.
  ...(op.method === "GET" && fieldSets.get(op.input)
    ? { "x-ofrecord-one-of": fieldSets.get(op.input)?.sets }
    : {}),
  ...(op.errors?.length ? { "x-ofrecord-refusals": op.errors } : {}),
  ...(op.confirmation ? { "x-ofrecord-confirmation": op.confirmation } : {}),
});

/** An operation's error answers: a shared one by reference, its own in full, and the server's 431. */
const errorsOf = (op: OperationDefinition, schemas: Schemas) => ({
  ...Object.fromEntries(
    Object.entries(errorResponsesFor(op)).map(([status, response]) => {
      const shared = sharedName.get(response);
      return [
        status,
        shared
          ? { $ref: `#/components/responses/${shared}` }
          : withSchema(responseOf(response), schemas),
      ];
    }),
  ),
  431: { $ref: "#/components/responses/HeadersTooLarge" },
});

const documentInfo = {
  openapi: "3.1.0",
  info: {
    title: "OfRecord API",
    version: newestApiVersion,
    /** The API versions this build serves; `pnpm api:compat` holds a snapshot of each. */
    "x-ofrecord-api-versions": apiVersions,
    description:
      "Every operation is one registry entry. A person signs in with the session cookie; an App calls with the bearer token its Installation gets from /oauth/token, whose scopes are the operations it may call. Every write may carry an Idempotency-Key and a body as JSON.",
  },
} as const;
