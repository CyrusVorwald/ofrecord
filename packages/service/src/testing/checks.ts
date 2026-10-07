import type { Check, ProcessDefinition } from "@ofrecord/schemas";
import { purchaseRequestTemplate } from "../templates/purchase-request.ts";
import type { Harness, PurchaseRequest } from "./harness.ts";

/** A yes or no Check that advises, reading `reads`, with `patch` over it. */
export const yesNoCheck = (
  id: string,
  reads: Check["reads"],
  patch: Partial<Check> = {},
): Check => ({
  id,
  name: `Check ${id}`,
  question: `Is ${id} in order?`,
  answer: { type: "yes_no" },
  reads,
  setting: "advise",
  ...patch,
});

/**
 * Runs `fn`, then the jobs due, with no model, so the Checks of a file it adds leave no run for a
 * later request to rest on and no job for a later test's model.
 */
export async function unasked<T>(h: Harness, fn: () => Promise<T>): Promise<T> {
  const asking = h.deps.ports.model;
  h.useModel({});
  try {
    const out = await fn();
    await h.drain();
    return out;
  } finally {
    if (asking) h.useModel(asking);
  }
}

/** The quote's total compared in code with the Amount asked for, within 10. */
export const quoteTotal: Check = {
  id: "quote-total",
  name: "Total on the quote",
  question: "What total does the quote give?",
  answer: {
    type: "value",
    of: "amount",
    compare: { op: "=", with: { field: "amount" }, within: 10 },
  },
  reads: [{ document: "quote" }],
  setting: "advise",
};

/**
 * The purchase request installed with Checks on its intake Form, on the quote, and on Quote and
 * justification, saved as its current version.
 */
export async function purchaseWithChecks(
  h: Harness,
  at: { form?: Check[]; quote?: Check[]; documents?: Check[] },
): Promise<PurchaseRequest> {
  const installed = await h.installPurchaseRequest();
  // The template's own Checks give way to the test's.
  const {
    forms: _forms,
    documentTypes: _types,
    ...base
  } = purchaseRequestTemplate.process.definition;
  const definition: ProcessDefinition = {
    ...base,
    requirements: base.requirements.map((r) =>
      r.id === "documents" && at.documents ? { ...r, checks: at.documents } : r,
    ),
    ...(at.form ? { forms: [{ form: "purchase-request", checks: at.form }] } : {}),
    ...(at.quote ? { documentTypes: [{ type: "quote", checks: at.quote }] } : {}),
  };
  const saved = await h.run<{ id: string }>("save-process-version", "admin", {
    project_id: installed.projectId,
    process_id: installed.processId,
    definition,
  });
  return { ...installed, processVersionId: saved.id };
}

/** A quote holding `text`, added by the requester toward Quote and justification; its Version. */
export async function bindQuote(h: Harness, caseId: string, text: string): Promise<string> {
  const projectId = h.organization.projectId;
  const { versionIds } = await h.seedDocument({
    name: "Quote",
    typeSlug: "quote",
    projectId,
    text,
  });
  const versionId = versionIds[0] as string;
  await h.run("add-evidence", "requester", {
    project_id: projectId,
    case_id: caseId,
    kind: "document",
    document_version_id: versionId,
    requirement_id: "documents",
  });
  return versionId;
}
