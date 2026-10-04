import type { RequirementEvaluation } from "@ofrecord/schemas";
import { type APIRequestContext, expect } from "@playwright/test";
import type { Page } from "../../src/lib/collections.ts";
import { api } from "./api.ts";
import { pollOptions } from "./poll.ts";

/** The parts of `get-case` the tests read; the case and decision rows are the service's shape. */
export interface CaseRead {
  case: { id: string; number: number; final_state: string | null };
  evaluation: { requirements: Pick<RequirementEvaluation, "id" | "status">[] };
  decisions: {
    requirement_id: string;
    outcome: string;
    actor_id: string;
    channel: string;
    rationale: string | null;
  }[];
}

export interface DrivenCase {
  projectId: string;
  caseId: string;
  caseNumber: number;
}

/** The two documents the purchase request's first Requirement asks for, by document type. */
const documents = [
  { type: "quote", name: "Quote" },
  { type: "justification", name: "Justification" },
] as const;

/**
 * Starts a purchase request of 30,000 USD from Northwind as the requester, with the run's marker in
 * its vendor and reason, so the case can be told apart from earlier runs' by its title.
 */
export async function startPurchase(options: {
  requester: APIRequestContext;
  marker: string;
  /** The project to start it in, the seed's Purchasing unless named. */
  projectSlug?: string;
}): Promise<DrivenCase & { casePath: string }> {
  const { marker, projectSlug = "purchasing" } = options;
  const requester = api(options.requester);
  const projects = await requester.get<Page<{ id: string; slug: string }>>(
    "/api/v1/projects?limit=200",
  );
  const project = projects.items.find((p) => p.slug === projectSlug);
  expect(project, `the project ${projectSlug}`).toBeTruthy();
  const projectId = (project as { id: string }).id;
  const processes = await requester.get<Page<{ id: string; slug: string }>>(
    `/api/v1/projects/${projectId}/processes?limit=200`,
  );
  const process = processes.items.find((p) => p.slug === "purchase-request");
  expect(process, "the purchase request process").toBeTruthy();

  const started = await requester.post<CaseRead>(`/api/v1/projects/${projectId}/cases`, {
    process_id: (process as { id: string }).id,
    intake_values: {
      amount: { amount: "30000.00", currency: "USD" },
      vendor: `Northwind ${marker}`,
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
 * Uploads a file as a new document's first version as `requester`, waits for the worker to process
 * it, and adds it to the case, toward `requirementId` or toward no requirement.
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
}): Promise<void> {
  const requester = api(options.requester);
  const document = await requester.post<{ id: string }>("/api/v1/documents", {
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
 * marker, and submits them, so the budget and legal reviews are open.
 */
export async function submitDocuments(options: {
  requester: APIRequestContext;
  marker: string;
  baseURL: string;
  projectId: string;
  casePath: string;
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
      bytes: Buffer.from(`${doc.name} for the end-to-end run ${marker}.\n`),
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
  await requester.post(`${casePath}/decide`, {
    requirement_id: "documents",
    outcome: "Submit",
    evidence_ids: evidenceIds,
  });
}

/**
 * Drives a purchase request of 30,000 USD to its reviews through the REST API: the requester
 * starts it and submits its documents. Every name carries the run's marker so this run's Case and
 * email can be told apart from earlier runs.
 */
export async function driveToReviews(options: {
  requester: APIRequestContext;
  marker: string;
  baseURL: string;
}): Promise<DrivenCase & { casePath: string }> {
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
}): Promise<DrivenCase> {
  const { projectId, caseId, caseNumber, casePath } = await driveToReviews(options);
  const reviewer = api(options.reviewer);
  for (const requirement of ["budget", "legal"]) {
    await reviewer.post(`${casePath}/decide`, { requirement_id: requirement, outcome: "Approve" });
  }

  const now = await api(options.requester).get<CaseRead>(casePath);
  const approval = now.evaluation.requirements.find((r) => r.id === "approval");
  expect(approval?.status, "Approval is open after both reviews").toBe("open");
  return { projectId, caseId, caseNumber };
}
