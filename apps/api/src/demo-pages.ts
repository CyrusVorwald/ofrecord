import { createHash, randomUUID } from "node:crypto";
import {
  type PageDoc,
  type ReferenceAttrs,
  type ReferenceTarget,
  renderPageText,
} from "@ofrecord/schemas";
import { drain, type InProject, type Person, run } from "./demo-common.ts";

/**
 * A determination on a demo case (ADR 0016): the reviewer writes it citing the Procurement
 * policy's first sentence and the case's quote, freezes it into a Version, and adds that to the
 * case as evidence, so the case shows a page, the policy shows Cited by, and the evidence a frozen
 * page.
 */

const reference = (
  target: ReferenceTarget,
  quote?: { text: string; end: number },
): ReferenceAttrs => ({
  id: randomUUID(),
  target_kind: target.target_kind,
  target_id: target.target_id,
  target_version: target.target_version,
  target_block_id: target.target_block_id,
  target_start: quote ? 0 : null,
  target_end: quote ? quote.end : null,
  quote: quote ? quote.text.slice(0, quote.end) : null,
  label: target.label,
});

const text = (t: string) => ({ type: "text" as const, text: t });

function determination(
  policy: ReferenceAttrs,
  quote: ReferenceAttrs | null,
  vendor: string,
): PageDoc {
  return {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [text("Budget and quotes")] },
      {
        type: "paragraph",
        attrs: {},
        content: [
          text(`${vendor} sent one quote, which `),
          { type: "reference", attrs: policy },
          text(" allows below the threshold for three."),
        ],
      },
      {
        type: "paragraph",
        attrs: {},
        content: quote
          ? [text("The amount matches "), { type: "reference", attrs: quote }, text(".")]
          : [text("The amount matches the quote.")],
      },
      { type: "heading", attrs: { level: 2 }, content: [text("Determination")] },
      {
        type: "paragraph",
        attrs: {},
        content: [text("Low risk. The purchase may go ahead as requested.")],
      },
    ],
  };
}

export async function seedDeterminationPage(
  d: InProject,
  caseId: string,
  vendor: string,
  by: Person = "reviewer",
): Promise<void> {
  const at = { project_id: d.projectId, case_id: caseId };
  const listed = (await run(d, by, "list-reference-targets", at)) as unknown as {
    items: ReferenceTarget[];
  };
  const policy = listed.items.find((t) => t.target_kind === "policy_version");
  if (!policy) return;
  const read = (await run(d, by, "get-reference-target", {
    ...at,
    target_kind: policy.target_kind,
    target_id: policy.target_id,
  })) as unknown as { text: string | null };
  const sentence = read.text?.indexOf(".") ?? -1;
  const policyRef = reference(
    policy,
    read.text && sentence > 0 ? { text: read.text, end: sentence + 1 } : undefined,
  );
  const quote = listed.items.find((t) => t.target_kind === "document_version");
  const page = (await run(d, by, "create-page", {
    ...at,
    kind: "determination",
    title: "Risk determination",
    content: determination(policyRef, quote ? reference(quote) : null, vendor),
  })) as unknown as { id: string; head: { id: string; content: PageDoc } };
  const frozen = (await run(d, by, "freeze-page", {
    ...at,
    page_id: page.id,
    revision_id: page.head.id,
    text_hash: createHash("sha256").update(renderPageText(page.head.content)).digest("hex"),
  })) as unknown as { document_version_id: string };
  await run(d, by, "add-evidence", {
    ...at,
    kind: "document",
    document_version_id: frozen.document_version_id,
  });
  await drain(d);
}
