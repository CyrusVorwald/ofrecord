import { createHash } from "node:crypto";
import { byCodeUnit } from "../text.ts";

/**
 * Canonical JSON for the Audit package (docs/audit-package.md, Determinism): object keys sorted by
 * UTF-16 code unit at every depth, two-space indent, a trailing newline. Only plain JSON values are
 * accepted, so nothing is silently dropped or coerced: `undefined`, a non-finite number, a Date, a
 * Map, or any other object that is not plain throws with the path of the offending value.
 */
export function canonicalJson(value: unknown): string {
  return `${write(value, "$", "")}\n`;
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function write(value: unknown, path: string, indent: string): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value))
        throw new TypeError(`${path} is ${value}, which JSON cannot hold.`);
      return JSON.stringify(value);
    case "object":
      break;
    default:
      throw new TypeError(`${path} is ${typeof value}, which JSON cannot hold.`);
  }
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items: string[] = [];
    for (let i = 0; i < value.length; i++) {
      if (!(i in value)) throw new TypeError(`${path}[${i}] is missing.`);
      items.push(`${inner}${write(value[i], `${path}[${i}]`, inner)}`);
    }
    return `[\n${items.join(",\n")}\n${indent}]`;
  }
  if (!isPlainObject(value as object)) {
    const name = (value as object).constructor?.name ?? "object";
    throw new TypeError(`${path} is a ${name}, not a plain object.`);
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort(byCodeUnit);
  if (keys.length === 0) return "{}";
  const fields = keys.map(
    (key) => `${inner}${JSON.stringify(key)}: ${write(record[key], `${path}.${key}`, inner)}`,
  );
  return `{\n${fields.join(",\n")}\n${indent}}`;
}

export const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** The lowercase hex SHA-256 of bytes, or of a string's UTF-8 encoding. */
export function sha256Hex(input: Uint8Array | string): string {
  return createHash("sha256")
    .update(typeof input === "string" ? utf8(input) : input)
    .digest("hex");
}
