import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { WebhookDestinations } from "../registry/definition.ts";
import { addressRefusal, guardedLookup } from "./destination.ts";

/**
 * One POST of a delivery (ADR 0014, section 2): JSON, at most 10 seconds, no redirect followed, the
 * address checked again and its name resolved through the guarded lookup, and the answer's first
 * 2 KB and headers kept for the log. Never throws: what went wrong is the answer's `error`.
 */
const TIMEOUT_MS = 10_000;
const KEEP_BYTES = 2048;
const READ_BYTES = 64 * 1024;

export interface Sent {
  status: number | null;
  headers: Record<string, string>;
  body: string | null;
  error: string | null;
  durationMs: number;
}

const headersOf = (response: IncomingMessage): Record<string, string> =>
  Object.fromEntries(
    Object.entries(response.headers).flatMap(([k, v]) =>
      v === undefined ? [] : [[k, Array.isArray(v) ? v.join(", ") : v]],
    ),
  );

/** What a failure before an answer says, in plain words. */
function failureText(error: NodeJS.ErrnoException): string {
  if (error.code === "EADDRNOTAVAIL" && error.message) return error.message;
  if (error.code === "ENOTFOUND" || error.code === "EAI_AGAIN")
    return "The host could not be found.";
  if (error.code === "ECONNREFUSED") return "The receiver refused the connection.";
  if (error.code === "ETIMEDOUT" || error.name === "TimeoutError")
    return `The receiver did not answer within ${TIMEOUT_MS / 1000} seconds.`;
  if (error.code?.startsWith("ERR_TLS") || error.code?.includes("CERT"))
    return "The receiver's certificate could not be trusted.";
  return "The receiver could not be reached.";
}

export function post(
  url: string,
  headers: Record<string, string>,
  body: string,
  rules: WebhookDestinations,
): Promise<Sent> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const refused = addressRefusal(url, rules);
  if (refused)
    return Promise.resolve({
      status: null,
      headers: {},
      body: null,
      error: refused,
      durationMs: 0,
    });
  const target = new URL(url);
  const send = target.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (sent: Omit<Sent, "durationMs">) => {
      if (settled) return;
      settled = true;
      resolve({ ...sent, durationMs: elapsed() });
    };
    const req = send(
      target,
      {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(body)),
          "user-agent": "OfRecord-Webhooks/1",
        },
        lookup: guardedLookup(rules) as never,
        timeout: TIMEOUT_MS,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size <= READ_BYTES) chunks.push(chunk);
          else response.destroy();
        });
        const done = () =>
          finish({
            status: response.statusCode ?? null,
            headers: headersOf(response),
            body: Buffer.concat(chunks).subarray(0, KEEP_BYTES).toString("utf8"),
            error: null,
          });
        response.on("end", done);
        response.on("close", done);
        response.on("error", done);
      },
    );
    req.on("timeout", () =>
      req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })),
    );
    req.on("error", (error: NodeJS.ErrnoException) =>
      finish({ status: null, headers: {}, body: null, error: failureText(error) }),
    );
    req.end(body);
  });
}
