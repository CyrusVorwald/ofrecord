import { z } from "zod";

/**
 * The shape of a profile file (docs/deployment-profiles.md). Adapter names are the selections the
 * specification lists; which of them this build includes is the loader's check, not the schema's.
 */
export const adapterNames = {
  identity: ["oidc", "workos"],
  identity_external: ["magic-link", "none"],
  email_out: ["mailpit", "postmark", "ses", "graph", "smtp"],
  email_in: ["mailpit", "graph", "none"],
  storage: ["local", "gcs"],
  kms: ["local", "cloud-kms"],
  document_sources: ["local", "graph", "drive", "box"],
  document_processing: ["local", "extend"],
  pdf_renderer: ["chromium"],
  model_gateway: ["none", "vertex", "endpoint"],
  logs: ["stdout", "otel"],
} as const;

const named = <const T extends readonly [string, ...string[]]>(values: T) => z.enum(values);

export const profileFileSchema = z.strictObject({
  profile: z.string().regex(/^[a-z][a-z0-9-]*$/),
  organization_mode: z.enum(["multi-tree", "single-tree"]),
  adapters: z.strictObject({
    identity: named(adapterNames.identity),
    identity_external: named(adapterNames.identity_external),
    email_out: named(adapterNames.email_out),
    email_in: named(adapterNames.email_in),
    storage: named(adapterNames.storage),
    kms: named(adapterNames.kms),
    document_sources: z.array(named(adapterNames.document_sources)).min(0),
    document_processing: named(adapterNames.document_processing),
    pdf_renderer: named(adapterNames.pdf_renderer),
    model_gateway: named(adapterNames.model_gateway),
    logs: named(adapterNames.logs),
  }),
  defaults: z.strictObject({
    require_sign_in_for_decisions: z.boolean(),
    mcp_tier4_enabled: z.boolean(),
    rate_limits: z.boolean(),
    call_home: z.boolean(),
  }),
});

export type ProfileFile = z.infer<typeof profileFileSchema>;

/** Parses a profile file, naming the file, the field, and the allowed values on failure. */
export function parseProfileFile(text: string, fileName: string): ProfileFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (cause) {
    throw new Error(`Profile ${fileName} is not valid JSON.`, { cause });
  }
  const result = profileFileSchema.safeParse(raw);
  if (result.success) return result.data;
  const lines = result.error.issues.map((issue) => {
    const path = issue.path.join(".") || "(root)";
    return `${path}: ${issue.message}`;
  });
  throw new Error(`Profile ${fileName} is not valid.\n  ${lines.join("\n  ")}`);
}
