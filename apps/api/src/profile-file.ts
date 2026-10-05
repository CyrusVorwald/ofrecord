import { z } from "zod";

/**
 * The shape of a profile file (docs/deployment-profiles.md). Adapter names are the selections the
 * specification lists; which of them this build includes is the loader's check, not the schema's.
 */
const adapterNames = {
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

const profileFileSchema = z.strictObject({
  profile: z.string().regex(/^[a-z][a-z0-9-]*$/),
  organization_mode: z.enum(["multi-tree", "single-tree"]),
  adapters: z.strictObject({
    identity: z.enum(adapterNames.identity),
    identity_external: z.enum(adapterNames.identity_external),
    email_out: z.enum(adapterNames.email_out),
    email_in: z.enum(adapterNames.email_in),
    storage: z.enum(adapterNames.storage),
    kms: z.enum(adapterNames.kms),
    document_sources: z.array(z.enum(adapterNames.document_sources)),
    document_processing: z.enum(adapterNames.document_processing),
    pdf_renderer: z.enum(adapterNames.pdf_renderer),
    model_gateway: z.enum(adapterNames.model_gateway),
    logs: z.enum(adapterNames.logs),
  }),
  defaults: z.strictObject({
    require_sign_in_for_decisions: z.boolean(),
    mcp_tier4_enabled: z.boolean(),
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
