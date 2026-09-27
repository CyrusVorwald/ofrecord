import { z } from "zod";
import { rowId } from "../inputs.ts";
import { page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { EvidenceItem } from "./cases.ts";

/** Evidence reads (docs/api-surface.md, Evidence, Documents, Forms). */
export const listEvidence = contract({
  name: "list-evidence",
  group: "evidence",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/cases/{case_id}/evidence",
  input: z.object({ project_id: rowId, case_id: rowId, ...pageInput }),
  output: page(EvidenceItem),
  permissions: ["project.read"],
  phase: 1,
  description: "Everything added to the case as evidence.",
});

export const getEvidence = contract({
  name: "get-evidence",
  group: "evidence",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/evidence/{evidence_id}",
  input: z.object({ evidence_id: rowId }),
  output: EvidenceItem,
  permissions: ["project.read"],
  phase: 1,
  description: "One evidence item.",
});

export const evidenceContracts = [listEvidence, getEvidence];
