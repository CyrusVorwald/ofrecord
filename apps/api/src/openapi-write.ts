import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { canonical } from "@ofrecord/engine";
import { contracts } from "@ofrecord/schemas";
import { openApiDocument } from "./openapi.ts";

/**
 * The committed OpenAPI document (apps/api/openapi.json): the document the API serves, written with
 * sorted keys, two-space indentation, and a trailing newline, so a change to any operation's public
 * contract shows as a diff. `pnpm --filter @ofrecord/api openapi:write` rewrites it; the snapshot
 * test holds the document the contracts make equal to it, and the app's test the served one.
 */
export const OPENAPI_FILE = resolve(import.meta.dirname, "../openapi.json");

/** A JSON value as the committed file spells it. */
export const stableJson = (value: unknown): string => `${canonical(value, 2)}\n`;

/** The document every operation's contract makes, which the API serves at /api/v1/openapi.json. */
export const contractsDocument = (): unknown => openApiDocument(contracts);

if (import.meta.main) {
  writeFileSync(OPENAPI_FILE, stableJson(contractsDocument()));
  console.log(`Wrote ${OPENAPI_FILE}.`);
}
