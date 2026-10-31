/**
 * The assistant's text the model reads and no person does: a tool's description, how to take a
 * lead. It keeps the API's own nouns ("requirement", `attach-lead`), since the model calls the API
 * by them; `tools/biome/internal-words.grit` passes this module alone, and every string a person
 * reads stays in the modules around it, which the lint holds (eow-d re-check).
 */

/** The brief's one tool, said to the model. */
export const proposeToolText = {
  description:
    "Proposes one follow-up as a Draft the person sends or discards: ask for a document on a requirement, set a fact, return a requirement with asks, add a discretionary requirement, or mention someone in a comment. Nothing happens until the person sends it.",
  requirement: "The requirement it is on: its result id, its id, or its name.",
};

/** How the model may take a lead onto the case, after the lead's own words. */
export const leadHowTo = (lead: Record<string, unknown>) =>
  `Written ${String(lead.occurred_at)}. To attach it: provider ${String(lead.provider)}, ref ${String(lead.ref)}.`;

/** What a search found outside OfRecord, said to the model with how to add one. */
export const leadsFound = (ids: string[]) =>
  `Leads, not evidence, each a result written in another app: ${ids.join(", ")}. Attach one with attach-lead only if the person wants it on the case.`;
