import type { SensitiveReason } from "./lists.ts";

/** An operation's name as words inside a sentence: "set-fact" reads "set fact". */
export const operationWords = (name: string): string => name.replaceAll("-", " ");

/**
 * An operation's plain title, as a person reads it where its name would be a code (wave 7, SA-11):
 * "list-cases" reads "List cases". MCP clients show it as the tool's title, the Apps pages lead
 * with it, the name muted after it, and a rule's sentences name it so.
 */
export const operationTitle = (name: string): string => {
  const words = operationWords(name);
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};

/**
 * Why an operation is granted to an App only by name (ADR 0014), one sentence per reason, as the
 * person granting it reads it, so they read which risk applies, never "this or that". The Draft
 * page says its own reasons for the assistant's drafts (`draftReasonSentences`).
 */
const grantSentences: Record<SensitiveReason, string> = {
  outside: "It reaches someone outside the organization.",
  access: "It changes who can do what.",
  removes: "It removes something.",
  text: "It writes words on a case that people read.",
  irreversible: "It cannot be taken back.",
  lead: "It puts something found in another app on a case.",
};

export const sensitiveText = (reasons: readonly SensitiveReason[]): string =>
  reasons.map((r) => grantSentences[r]).join(" ");
