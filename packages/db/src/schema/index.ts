/** Drizzle schema for the Phase 1 tables in docs/data-model.md. Each file imports only tables defined in earlier files, so the module graph never cycles. */

export * from "./attributes.ts";
export * from "./audit.ts";
export * from "./case-state.ts";
export * from "./cases.ts";
export * from "./collaboration.ts";
export * from "./documents.ts";
export * from "./forms.ts";
export * from "./objects.ts";
export * from "./policies.ts";
export * from "./processes.ts";
export * from "./tenancy.ts";
