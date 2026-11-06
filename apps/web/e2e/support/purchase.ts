import type { CaseDetail, Requirement } from "@ofrecord/schemas";
import { type APIRequestContext, expect } from "@playwright/test";
import type { Page } from "../../src/lib/collections.ts";
import { api } from "./api.ts";
import { pollOptions } from "./poll.ts";
import { cleanUp, grantRole, projectId as projectOf, projectWithTemplate } from "./projects.ts";

export interface DrivenCase {
  projectId: string;
  caseId: string;
  caseNumber: number;
  casePath: string;
}

/** The two documents the purchase request's first Requirement asks for, by document type. */
const documents = [
  { type: "quote", name: "Quote" },
  { type: "justification", name: "Justification" },
] as const;

/**
 * Signs the reviewer in once, so they are a Member before a case asks them: the seed invites the
 * realm's people, and an invited person who has not signed in is asked nothing (only active
 * Members are eligible, `cases/eligibility.ts`), so on a fresh seed Budget review would wait on no
 * one. A spec that starts a case in the browser and expects it sent to the reviewer calls this
 * first, rather than relying on an earlier spec having signed them in.
 */
export async function reviewerJoined(person: (username: string) => Promise<unknown>) {
  await person("reviewer");
}

/**
 * Starts a purchase request of 30,000 USD from Northwind as the requester, with the run's marker in
 * its vendor and reason, so the case can be told apart from earlier runs' by its title.
 */
export async function startPurchase(options: {
  requester: APIRequestContext;
  marker: string;
  /** The project to start it in, the seed's Purchasing unless named. */
  projectSlug?: string;
  /** The vendor: Northwind and the marker unless named. */
  vendor?: string;
  /** What is bought, the case's title: the vendor's text unless named. */
  item?: string;
  /** The amount in USD, 30000.00 unless named. */
  amount?: string;
  /** The Category's option, none unless named. */
  category?: "equipment" | "services" | "software";
}): Promise<DrivenCase> {
  const { marker, projectSlug = "purchasing" } = options;
  const requester = api(options.requester);
  const found = await projectOf(options.requester, projectSlug);
  expect(found, `the project ${projectSlug}`).toBeTruthy();
  const projectId = found as string;
  const processes = await requester.get<Page<{ id: string; slug: string }>>(
    `/api/v1/projects/${projectId}/processes?limit=200`,
  );
  const process = processes.items.find((p) => p.slug === "purchase-request");
  expect(process, "the purchase request process").toBeTruthy();

  const started = await requester.post<CaseDetail>(`/api/v1/projects/${projectId}/cases`, {
    process_id: (process as { id: string }).id,
    intake_values: {
      amount: { amount: options.amount ?? "30000.00", currency: "USD" },
      // What is bought titles the case (OWN-4): the vendor's text, so a test finds it by that.
      item: options.item ?? options.vendor ?? `Northwind ${marker}`,
      vendor: options.vendor ?? `Northwind ${marker}`,
      ...(options.category ? { category: { option_id: options.category } } : {}),
      reason: `E2E ${marker}`,
    },
  });
  const caseId = started.case.id;
  return {
    projectId,
    caseId,
    caseNumber: started.case.number,
    casePath: `/api/v1/projects/${projectId}/cases/${caseId}`,
  };
}

/**
 * Uploads a file as a new document's first version, or the next version of `documentId`, as
 * `requester`, waits for the worker to process it, and adds it to the case, toward `requirementId`
 * or toward no requirement.
 */
export async function addFile(options: {
  requester: APIRequestContext;
  baseURL: string;
  projectId: string;
  casePath: string;
  type: string;
  name: string;
  fileName: string;
  contentType: string;
  bytes: Uint8Array;
  requirementId?: string;
  documentId?: string;
}): Promise<void> {
  const requester = api(options.requester);
  const document = options.documentId
    ? { id: options.documentId }
    : await requester.post<{ id: string }>("/api/v1/documents", {
        project_id: options.projectId,
        document_type_slug: options.type,
        name: options.name,
      });
  const pending = await requester.post<{
    file_id: string;
    upload: { url: string; method: "PUT"; headers: Record<string, string> };
  }>(`/api/v1/documents/${document.id}/versions`, {
    content_type: options.contentType,
    size_bytes: options.bytes.byteLength,
  });
  const put = await options.requester.put(new URL(pending.upload.url, options.baseURL).toString(), {
    headers: pending.upload.headers,
    data: Buffer.from(options.bytes),
  });
  expect(put.ok(), `the upload answered ${put.status()}: ${await put.text()}`).toBe(true);
  const version = await requester.post<{ id: string }>(
    `/api/v1/documents/${document.id}/versions/confirm`,
    { file_id: pending.file_id, original_name: options.fileName },
  );
  // The worker processes each upload.
  await expect
    .poll(
      async () =>
        (
          await requester.get<{ version: { status: string } }>(
            `/api/v1/document-versions/${version.id}`,
          )
        ).version.status,
      { message: `${options.name} is ready`, ...pollOptions },
    )
    .toBe("ready");
  await requester.post(`${options.casePath}/add-evidence`, {
    kind: "document",
    document_version_id: version.id,
    ...(options.requirementId ? { requirement_id: options.requirementId } : {}),
  });
}

/**
 * Adds a quote and a justification to a started case as `requester`, each name carrying the run's
 * marker, waits for the quote's checks, and submits them, so the budget and legal reviews are open
 * and the submit rests on the runs.
 */
export async function submitDocuments(options: {
  requester: APIRequestContext;
  marker: string;
  baseURL: string;
  projectId: string;
  caseId: string;
  casePath: string;
  /** The quote's text, else one naming neither vendor nor total, which the quote's checks flag. */
  quote?: string;
}): Promise<void> {
  const { marker, casePath } = options;
  const requester = api(options.requester);
  for (const doc of documents) {
    await addFile({
      ...options,
      type: doc.type,
      name: `${doc.name} ${marker}`,
      fileName: `${doc.type}-${marker}.txt`,
      contentType: "text/plain",
      bytes: Buffer.from(
        doc.type === "quote" && options.quote
          ? options.quote
          : `${doc.name} for the end-to-end run ${marker}.\n`,
      ),
      requirementId: "documents",
    });
  }

  const evidence = await requester.get<Page<{ id: string; requirement_id: string | null }>>(
    `${casePath}/evidence?limit=200`,
  );
  const evidenceIds = evidence.items
    .filter((e) => e.requirement_id === "documents")
    .map((e) => e.id);
  expect(evidenceIds).toHaveLength(2);
  // The worker runs the quote's checks after it is added; a person reads them before submitting.
  await expect
    .poll(
      async () =>
        (
          await requester.get<Page<unknown>>(
            `/api/v1/projects/${options.projectId}/check-runs?case_id=${options.caseId}&limit=200`,
          )
        ).items.length,
      { message: "the quote's checks ran", ...pollOptions },
    )
    .toBeGreaterThan(0);
  await requester.post(`${casePath}/decide`, {
    requirement_id: "documents",
    outcome: "Submit",
  });
}

/**
 * A quote the fixture model's checks find nothing on, for a case whose `vendor` is `Acme` and the
 * run's marker: it opens with the vendor's name, as a quote does, and asks the request's total, so
 * an approval card offers Approve rather than "Review and decide" (clarity review, major 1).
 */
export const cleanQuote = (vendor: string) => `${vendor}\nTotal: $30,000.00\n`;

/**
 * Drives a purchase request of 30,000 USD to its reviews through the REST API: the requester
 * starts it and submits its documents. Every name carries the run's marker so this run's Case and
 * email can be told apart from earlier runs.
 */
export async function driveToReviews(options: {
  requester: APIRequestContext;
  marker: string;
  baseURL: string;
  vendor?: string;
  quote?: string;
  /** The project to start it in, the seed's Purchasing unless named. */
  projectSlug?: string;
}): Promise<DrivenCase> {
  const started = await startPurchase(options);
  await submitDocuments({ ...options, ...started });
  return started;
}

/**
 * Drives a purchase request of 30,000 USD to its Approval, as the people the dev seed grants Roles
 * to: to its reviews as `driveToReviews` does, then the reviewer approves the budget and legal
 * reviews.
 */
export async function driveToApproval(options: {
  requester: APIRequestContext;
  reviewer: APIRequestContext;
  marker: string;
  baseURL: string;
  vendor?: string;
  quote?: string;
  /** The project to start it in, the seed's Purchasing unless named. */
  projectSlug?: string;
}): Promise<DrivenCase> {
  const driven = await driveToReviews(options);
  const reviewer = api(options.reviewer);
  for (const requirement of ["budget", "legal"]) {
    await reviewer.post(`${driven.casePath}/decide`, {
      requirement_id: requirement,
      outcome: "Approve",
    });
  }

  const now = await api(options.requester).get<CaseDetail>(driven.casePath);
  const approval = now.evaluation.requirements.find((r) => r.id === "approval");
  expect(approval?.status, "Approval is open after both reviews").toBe("open");
  return driven;
}

/** Legal review with a second Outcome that vetoes the case, the purchase request's own otherwise. */
export const vetoable = (r: Requirement): Requirement =>
  r.id === "legal"
    ? {
        ...r,
        outcomes: [
          { name: "Approve", effect: "satisfies" },
          { name: "Veto", effect: "vetoes" },
        ],
      }
    : r;

/**
 * Legal review approves with a condition the requester provides and Legal verifies (2), blocking
 * the Approved milestone or, under the second Outcome, the end of the case.
 */
export const conditional = (r: Requirement): Requirement =>
  r.id === "legal"
    ? {
        ...r,
        outcomes: [
          { name: "Approve", effect: "satisfies" },
          {
            name: "Approve with conditions",
            effect: "satisfies_with_condition",
            condition: {
              text: "Name what the vendor must send before the order goes out.",
              owner: { role: "Requester" },
              verifier: { role: "Legal" },
              blocks: { milestone: "approved" },
            },
          },
          {
            name: "Approve until closed",
            effect: "satisfies_with_condition",
            condition: {
              text: "Name what must come before the case closes.",
              owner: { role: "Requester" },
              verifier: { role: "Legal" },
              blocks: { closure: true },
            },
          },
        ],
      }
    : r;

/** This worker's project whose Approval may be decided by two people, made once. */
let pool: Promise<string> | undefined;

/**
 * The slug of a project of this worker's own, its purchase request's Roles granted as the seed's
 * are, and Approver to Avery Admin as well as Ada Approver: a pool of two, so a claim on its
 * Approval changes who is asked. In the seed's Purchasing every pool holds one person, who is asked
 * already, so no claim is offered there (only-you, wave 7 core-loop).
 */
export function poolProject(admin: APIRequestContext, run: string): Promise<string> {
  pool ??= (async () => {
    const { id, slug } = await projectWithTemplate(admin, `Pool ${run}`);
    for (const [email, role] of [
      ["requester@example.com", "Requester"],
      ["reviewer@example.com", "Finance"],
      ["reviewer@example.com", "Legal"],
      ["approver@example.com", "Approver"],
      ["admin@example.com", "Approver"],
    ] as const)
      await grantRole(admin, email, role, id);
    return slug;
  })();
  return pool;
}

/**
 * A project of the test's own with the purchase request template and two requests started in it
 * by `ctx`, the run's marker in each, and the clean-up that removes them and the project.
 */
export async function projectWithTwoCases(ctx: APIRequestContext, name: string, run: string) {
  const { slug } = await projectWithTemplate(ctx, `${name} ${run}`);
  const started = [
    await startPurchase({ requester: ctx, marker: run, projectSlug: slug }),
    await startPurchase({ requester: ctx, marker: `${run}-b`, projectSlug: slug }),
  ];
  const removeAll = async () => {
    for (const c of started) await cleanUp(ctx, c.casePath);
    await cleanUp(ctx, undefined, slug);
  };
  return { slug, started, removeAll };
}

/** Another case driven to Approval in a test's own body, beside its fixture's, marked `marker`. */
export async function anotherAtApproval(
  person: (username: string) => Promise<{ ctx: APIRequestContext }>,
  origin: string,
  marker: string,
): Promise<DrivenCase> {
  return driveToApproval({
    requester: (await person("requester")).ctx,
    reviewer: (await person("reviewer")).ctx,
    marker,
    baseURL: origin,
  });
}
