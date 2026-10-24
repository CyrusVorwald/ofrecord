/**
 * What a Draft's own page and any other surface that shows a Draft call it (wave 7, CP-10; review
 * N6): the heading, a noun phrase for what sending makes (Linear's agent names the thing it will
 * create), and the act its button names (Granola's Send, Discard). One owner, so the app, an emailed
 * page, or a chat card name a Draft alike. An act not listed reads "Draft" and "Send".
 */
const acts: Record<string, { title: string; act: string }> = {
  "create-page": { title: "New page", act: "Create page" },
  "save-page-revision": { title: "Page changes", act: "Save page" },
  "create-comment": { title: "New comment", act: "Post comment" },
  "add-requirement": { title: "New requirement", act: "Add requirement" },
  decide: { title: "Decision", act: "Decide" },
};

/**
 * A Draft's heading and its act: "New page: Case brief, 7 October 2026", "Decision on Approval",
 * "Changes to Northwind Traders" (a record's values, whose button counts them where shown).
 */
export function draftWords(draft: {
  operation: string;
  input: Record<string, unknown>;
  subject: { label: string; requirement_name: string | null } | null;
}): { title: string; act: string } {
  const values = draft.input.values;
  if (values !== null && typeof values === "object" && draft.subject)
    return { title: `Changes to ${draft.subject.label}`, act: "Update" };
  const found = acts[draft.operation];
  if (!found) return { title: "Draft", act: "Send" };
  const named = draft.input.title;
  if (draft.operation === "create-page" && typeof named === "string" && named.trim())
    return { title: `${found.title}: ${named.trim()}`, act: found.act };
  const requirement = draft.subject?.requirement_name;
  if (draft.operation === "decide" && requirement)
    return { title: `${found.title} on ${requirement}`, act: found.act };
  return found;
}
