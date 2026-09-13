import type { ProcessDefinition } from "@ofrecord/schemas";

/** Pure engine. No I/O. See docs/case-model.md and docs/process-definition.md. */

export interface Finding {
  code: string;
  level: "ok" | "warning" | "blocking";
  message: string;
  requirementIds?: string[];
}

export interface VerificationReport {
  findings: Finding[];
}

export function verify(_definition: ProcessDefinition): VerificationReport {
  throw new Error("not implemented");
}

export function evaluate(_definition: ProcessDefinition, _state: unknown): never {
  throw new Error("not implemented");
}
