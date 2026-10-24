import type { z } from "zod";
import type { Issue } from "./envelope.ts";
import { fieldsAt, nearestField } from "./field-names.ts";

/**
 * A request as its contract reads it, in the one wording the server and the browser both answer
 * with (owner, 24 October): the server parses every input with `plainParse` and answers each
 * problem by `contractIssues`, and the browser checks a write's request against the same contract
 * schema the same way before sending it, so a problem the contract finds shows at once, worded as
 * the server would word it.
 */
type IssuePath = (string | number)[];
const issuePath = (path: PropertyKey[]): IssuePath =>
  path.map((p) => (typeof p === "symbol" ? String(p) : p));

/** What an issue says at a field the contract does not name (ADR 0015, section 6). */
export const UNKNOWN_FIELD = "OfRecord does not know this field.";

/** "Did you mean on_behalf_of?" for a field within two edits of one the contract names there. */
const didYouMean = (near: string | undefined) => (near ? ` Did you mean ${near}?` : "");

/** One issue per field the contract does not name, each with the field it most likely meant. */
function unknownFields(
  path: IssuePath,
  keys: readonly string[],
  message: string,
  schema: z.ZodType | undefined,
): Issue[] {
  const known = schema ? fieldsAt(schema, path) : [];
  return keys.map((key) => ({
    path: [...path, key],
    // A contract may say why it refuses a field, as the notice preferences do.
    message: message.startsWith("Unrecognized key")
      ? `${UNKNOWN_FIELD}${didYouMean(nearestField(key, known))}`
      : message,
    code: "unknown_field",
  }));
}

/**
 * A body the contract refuses, each issue as the contract's Issue names it, with its code. Every
 * contract input is strict, so a field it does not name is refused rather than dropped (ADR 0015):
 * each such field is an issue of its own at its path, which names the field it most likely meant
 * when `schema` is given (Stripe's "Did you mean"), and the message names them, since a misspelled
 * field is the likeliest cause of whatever else the request lacks.
 */
export function contractIssues(error: z.ZodError, schema?: z.ZodType): Issue[] {
  return error.issues.flatMap(({ code, path, message, ...rest }): Issue[] => {
    const at = issuePath(path);
    if (code === "unrecognized_keys")
      return unknownFields(at, (rest as { keys: string[] }).keys, message, schema);
    const missing = code === "invalid_type" && (rest as { input?: unknown }).input === undefined;
    return [{ path: at, message, code: missing ? "missing_field" : "invalid_value" }];
  });
}

/** The message of a 400 for a body the contract refuses: the unknown fields, else in general. */
export const requestSummary = (issues: readonly Issue[]) =>
  unknownSummary(issues) ?? "The request is not valid.";

/**
 * A request checked against its contract's input, as the server parses it: its parsed value, or
 * each problem and the message the server's 400 would carry.
 */
export function checkRequest(
  schema: z.ZodType,
  input: unknown,
): { ok: true; data: unknown } | { ok: false; message: string; issues: Issue[] } {
  const parsed = schema.safeParse(input ?? {}, plainParse);
  if (parsed.success) return { ok: true, data: parsed.data };
  const issues = contractIssues(parsed.error, schema);
  return { ok: false, message: requestSummary(issues), issues };
}

/** The message naming the fields a request may not send, and what the first most likely meant. */
export function unknownSummary(issues: readonly Issue[]): string | undefined {
  const unknown = issues.filter((i) => i.code === "unknown_field");
  if (unknown.length === 0) return undefined;
  const near = /Did you mean ([^?]+)\?$/.exec(unknown[0]?.message ?? "")?.[1];
  const names = unknown.map((i) => i.path.join("."));
  return `This request has ${names.length === 1 ? "a field" : "fields"} OfRecord does not accept: ${names.join(", ")}.${didYouMean(names.length === 1 ? near : undefined)}`;
}
const typeSentences: Record<string, string> = {
  int: "Enter a whole number.",
  number: "Enter a number.",
  string: "Enter text.",
};
/** A bound a value breaks, by what holds it: "Enter at most 320 characters.", "Choose at most 100.". */
const boundSentence = (origin: string, side: "most" | "least", n: number | bigint): string =>
  origin === "string"
    ? n === 1 && side === "least"
      ? "Enter a value."
      : `Enter at ${side} ${n} characters.`
    : origin === "array" || origin === "set"
      ? `Choose at ${side} ${n}.`
      : `Enter a number of at ${side} ${n}.`;
/**
 * How a contract is parsed: where the contract names no sentence of its own, a value of the wrong
 * type, out of bounds, not one of the options, or in the wrong format reads in plain language
 * rather than as zod's "Invalid input: expected int, received number".
 */
export const plainParse: z.core.ParseContext<z.core.$ZodIssue> = {
  // Each issue keeps the value it was about, so a missing field is told from a wrong one.
  reportInput: true,
  error: (issue) => {
    if (issue.code === "too_big") return boundSentence(issue.origin, "most", issue.maximum);
    if (issue.code === "too_small") return boundSentence(issue.origin, "least", issue.minimum);
    if (issue.code === "invalid_value") return "Choose one of the options.";
    if (issue.code === "invalid_format")
      return issue.format === "email" ? "Enter an email address." : "Enter it in the right format.";
    if (issue.code !== "invalid_type") return undefined;
    return issue.input === undefined
      ? "Enter a value."
      : (typeSentences[issue.expected] ?? "This value has the wrong type.");
  },
};
