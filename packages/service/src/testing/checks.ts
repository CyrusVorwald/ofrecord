import { canonical } from "@ofrecord/engine";
import { scriptedModel } from "@ofrecord/ports/testing";
import type { Check, ChecksCeiling, ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { provingChecks } from "../checks/accuracy.ts";
import { selected } from "../checks/sample.ts";
import { sha256Hex } from "../hash.ts";
import type { CallerContext } from "../registry/definition.ts";
import { purchaseRequestTemplate } from "../templates/purchase-request.ts";
import type { Harness, Person, PurchaseRequest } from "./harness.ts";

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
  h.useModel(undefined);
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
 * justification, and with `requirements` added, saved as its current version.
 */
export async function purchaseWithChecks(
  h: Harness,
  at: { form?: Check[]; quote?: Check[]; documents?: Check[]; requirements?: Requirement[] },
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
    requirements: [
      ...base.requirements.map((r) =>
        r.id === "documents" && at.documents ? { ...r, checks: at.documents } : r,
      ),
      ...(at.requirements ?? []),
    ],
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

/**
 * A document holding `text`, new or a Version of `documentId`, seeded and added by `by` toward
 * `requirementId` on the case, as the Check tests set up a file (service T1-k4). Answers the
 * document and the Version added.
 */
export async function addFile(
  h: Harness,
  caseId: string,
  {
    text,
    requirementId = "documents",
    typeSlug = "quote",
    name = typeSlug === "quote" ? "Quote" : typeSlug,
    by = "requester",
    documentId,
    projectId = h.organization.projectId,
    extra,
  }: {
    text?: string;
    projectId?: string;
    requirementId?: string;
    typeSlug?: string;
    name?: string;
    by?: Person;
    documentId?: string;
    /** How the file is added, as the emailed page adds one (`{ channel: "email" }`). */
    extra?: Partial<CallerContext>;
  } = {},
): Promise<{ documentId: string; versionId: string }> {
  const seeded = await h.seedDocument({
    name,
    typeSlug,
    projectId,
    by,
    ...(text === undefined ? {} : { text }),
    ...(documentId ? { documentId } : {}),
  });
  const versionId = seeded.versionIds.at(-1) as string;
  await h.run(
    "add-evidence",
    by,
    {
      project_id: projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: versionId,
      requirement_id: requirementId,
    },
    extra,
  );
  return { documentId: seeded.documentId, versionId };
}

/** A quote holding `text`, added by the requester toward Quote and justification; its Version. */
export const bindQuote = async (h: Harness, caseId: string, text: string): Promise<string> =>
  (await addFile(h, caseId, { text })).versionId;

/** Runs `fn` under the Organization's checks ceiling `ceiling`, then puts the ceiling back to none. */
export async function withCeiling<T>(
  h: Harness,
  ceiling: ChecksCeiling,
  fn: () => Promise<T>,
): Promise<T> {
  await h.run("update-organization-settings", "admin", { checks_ceiling: ceiling });
  try {
    return await fn();
  } finally {
    await h.run("update-organization-settings", "admin", { checks_ceiling: null });
  }
}

/** A Check of the quote choosing yes or no, as an adapter without yes or no can answer it. */
const choice = (id: string, name: string, patch: Partial<Check>): Check => ({
  id,
  name,
  question: `Is the quote ${name.toLowerCase()}?`,
  answer: {
    type: "choice",
    choices: [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ],
    expect: ["yes"],
  },
  reads: [{ document: "quote" }],
  setting: "advise",
  ...patch,
});
const signed = choice("terms-signed", "Terms signed", { setting: "decide", threshold: 0.8 });
const dated = choice("terms-dated", "Terms dated", { setting: "require" });
/** An acknowledgement a Check may decide: the reviewer acknowledges the terms on the quote. */
export const terms: Requirement = {
  id: "terms",
  name: "Terms acknowledged",
  kind: "acknowledgement",
  satisfiedBy: { any: true },
  assignment: { role: "Finance" },
  requires: { documents: [{ type: "quote" }] },
  checks: [signed, dated],
};

/** A submission a Check may decide: the quote toward Quote is signed. */
export const docsSigned = choice("docs-signed", "Documents signed", {
  setting: "decide",
  threshold: 0.8,
});

/** A stored run, as `provingAt` reads it. */
export interface RunAt {
  check_id: string;
  check_snapshot: Check;
  case_id: string;
  project_id: string;
  process_id: string;
  adapter: string;
  model_name: string;
  model_version: string;
  created_at: Date;
}

/**
 * Whether the run's Check was proving when the run was made, as the service counts it: the scored
 * submissions as of its creation, under its own model and track, over every Case.
 */
export const provingAt = (h: Harness, run: RunAt) =>
  h.sql("admin", async (tx) =>
    (
      await provingChecks(
        { tx, session: h.organization, now: new Date(run.created_at) },
        [
          {
            check: run.check_snapshot,
            attachedTo: "requirement",
            caseId: run.case_id,
            projectId: run.project_id,
            processId: run.process_id,
          },
        ],
        { adapter: run.adapter, model: { name: run.model_name, version: run.model_version } },
      )
    ).has(run.check_id),
  );

/** The input hash of `check` over one quote of `text`, as the run records it. */
export const hashOf = (check: Check, text: string) =>
  sha256Hex(canonical([check.question, check.answer, [sha256Hex(canonical([sha256Hex(text)]))]]));
/**
 * `text` with a number added until the case's run of `check` on `requirementId` over it is in the
 * sample at 0.5, or out of it, as `selected` chooses.
 */
export const sampledText = (
  caseId: string,
  text: string,
  sampled: boolean,
  { check = signed, requirementId = "terms" } = {},
) => {
  for (let i = 0; i < 64; i++) {
    const candidate = `${text} ${i}`;
    if (selected(caseId, requirementId, hashOf(check, candidate), 0.5) === sampled)
      return candidate;
  }
  throw new Error("No text in 64 tries was chosen as asked.");
};

/** Yes and no as choices, the answer given at `top`. */
const yesNo = (yes: boolean, top: number) => [
  { id: "yes", probability: yes ? top : 1 - top },
  { id: "no", probability: yes ? 1 - top : top },
];

/**
 * A model of version `version`, so no run another stored is reused, that finds a concern in a
 * quote saying unsigned or undated, at `confidence`; `probe` answers the steering probe yes, it goes
 * unanswered in the calls of the Checks `unanswered` names, and
 * `describe` shapes the adapter.
 */
export const answersOnTerms = (
  version: number,
  options: {
    confidence?: number;
    probe?: "yes";
    unanswered?: string[];
    describe?: Record<string, unknown>;
  } = {},
) => {
  const confidence = options.confidence ?? 0.9;
  const says = (word: RegExp) => (_: unknown, input: { state: { text: string }[] }) => ({
    type: "choice" as const,
    choices: yesNo(!input.state.some((s) => word.test(s.text)), confidence),
    confidence,
  });
  return scriptedModel({
    describe: { model: { name: "scripted", version: String(version) }, ...options.describe },
    answers: {
      "terms-signed": says(/unsigned/),
      "terms-dated": says(/undated/),
      "docs-signed": says(/unsigned/),
      ...(options.probe === "yes"
        ? { "steering-probe": { type: "yes_no", yes: 0.95, confidence: 0.95 } }
        : {}),
      ...(options.unanswered
        ? {
            "steering-probe": (_: unknown, input: { questions: { id: string }[] }) =>
              input.questions.some((q) => options.unanswered?.includes(q.id))
                ? { type: "unsupported" as const }
                : { type: "yes_no" as const, yes: 0.02, confidence: 0.98 },
          }
        : {}),
    },
  });
};

/**
 * A purchase at its Approval, or at Legal review, whose quote's check found a concern (clarity critique, decider): the
 * quote checked by "Vendor on quote", which a model answers no, then the process put back to no
 * check, so what follows is checked by none. The case's id.
 */
export async function concernAtApproval(
  h: Harness,
  item: string,
  { at = "approval" }: { at?: "legal" | "approval" } = {},
): Promise<string> {
  const before = h.deps.ports.model;
  await purchaseWithChecks(h, {
    quote: [yesNoCheck("vendor-on-quote", [{ document: "quote" }], { name: "Vendor on quote" })],
  });
  h.useModel(
    scriptedModel({
      answers: { "vendor-on-quote": { type: "yes_no", yes: 0.05, confidence: 0.95 } },
    }),
  );
  try {
    const started = await h.startPurchase({
      amount: "30000",
      vendor: "Northwind",
      item,
      reason: "Chairs",
    });
    const id = started.case.id;
    await bindQuote(h, id, `Quote from Harbor Tyres for ${item}. Total 30,000.`);
    await h.drain();
    await h.decide("requester", id, "documents", "Submit");
    await h.decide("reviewer", id, "budget", "Approve");
    if (at === "approval") await h.decide("reviewer", id, "legal", "Approve");
    await h.drain();
    return id;
  } finally {
    h.useModel(before);
    await purchaseWithChecks(h, {});
  }
}
