import type { SensitiveReason } from "./lists.ts";

/** An operation's name as words inside a sentence: "set-fact" reads "set fact". */
export const operationWords = (name: string): string => name.replaceAll("-", " ");

/**
 * The titles of the operations whose names hold one of the model's internal words (docs/glossary.md,
 * Internal words; final review S10), in the words a person reads instead: an operation's name stays
 * the API's, and its title is what a person sees, as "Assign to me" is Linear's for taking an issue.
 */
const titles: Readonly<Record<string, string>> = {
  "claim-assignment": "Assign to me",
  "attach-lead": "Add a lead to a case",
  "list-unsent-texts": "List what was typed and not sent",
  "save-unsent-text": "Keep what was typed and not sent",
  "take-page-writer": "Become the page's writer",
};

/**
 * An operation's plain title, as a person reads it where its name would be a code (wave 7, SA-11):
 * "list-cases" reads "List cases", a requirement is a step ("add-requirement" reads "Add step"),
 * and a name that holds another internal word takes its title from `titles`. MCP clients show it
 * as the tool's title, the Apps and Permissions pages lead with it, and a rule's sentences name it.
 */
export const operationTitle = (name: string): string => {
  const titled = titles[name];
  if (titled) return titled;
  const words = operationWords(name).replace(/\brequirement(s?)\b/g, "step$1");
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
