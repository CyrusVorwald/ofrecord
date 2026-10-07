import { type ChecksCeiling, checksCeilings } from "@ofrecord/schemas";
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
  model_decisions: ["none", "fixture", "jev", "endpoint"],
  logs: ["stdout", "otel"],
} as const;

type ModelDecisions = (typeof adapterNames.model_decisions)[number];

/**
 * Per shape: the typed-decision adapters a profile may select, its `checks_ceiling` when the file
 * leaves it out, and what an Organization with no ceiling of its own is at. A deployment the
 * customer runs opts in. docs/deployment-profiles.md, Checks per shape, is this table.
 */
export const shapes = {
  dev: {
    model_decisions: ["fixture", "endpoint", "none"],
    checks_ceiling: "decide",
    organization_default: "profile",
  },
  saas: {
    model_decisions: ["jev", "none"],
    checks_ceiling: "require",
    organization_default: "profile",
  },
  "state-local": {
    model_decisions: ["endpoint", "none"],
    checks_ceiling: "advise",
    organization_default: "off",
  },
  "federal-civilian": {
    model_decisions: ["endpoint", "none"],
    checks_ceiling: "require",
    organization_default: "off",
  },
  il5: {
    model_decisions: ["endpoint", "none"],
    checks_ceiling: "off",
    organization_default: "off",
  },
} as const satisfies Record<
  string,
  {
    model_decisions: readonly ModelDecisions[];
    checks_ceiling: ChecksCeiling;
    organization_default: "profile" | "off";
  }
>;
type Shape = keyof typeof shapes;

const profileFileSchema = z
  .strictObject({
    profile: z.string().regex(/^[a-z][a-z0-9-]*$/),
    shape: z.enum(Object.keys(shapes) as [Shape, ...Shape[]]),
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
      model_decisions: z.enum(adapterNames.model_decisions),
      logs: z.enum(adapterNames.logs),
    }),
    defaults: z.strictObject({
      require_sign_in_for_decisions: z.boolean(),
      mcp_tier4_enabled: z.boolean(),
      checks_ceiling: z.enum(checksCeilings).optional(),
      checks_timeout_ms: z.int().min(100).max(30_000).default(2000),
      checks_sample_rate: z.number().min(0).max(1).default(0.1),
    }),
  })
  .superRefine((file, ctx) => {
    const allowed: readonly string[] = shapes[file.shape].model_decisions;
    if (allowed.includes(file.adapters.model_decisions)) return;
    ctx.addIssue({
      code: "custom",
      path: ["adapters", "model_decisions"],
      message: `Profile ${file.profile} is a ${file.shape} profile, which allows ${allowed.join(", ")} for model_decisions.`,
    });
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
  throw new Error(`Profile ${fileName} is not valid.\n${z.prettifyError(result.error)}`);
}
