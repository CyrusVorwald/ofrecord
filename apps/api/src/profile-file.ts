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
  model_text: ["none", "vertex", "endpoint"],
  model_decisions: ["none", "fixture", "jev", "claude", "endpoint"],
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
    model_decisions: ["fixture", "endpoint", "jev", "claude", "none"],
    checks_ceiling: "decide",
    organization_default: "profile",
  },
  saas: {
    model_decisions: ["jev", "claude", "none"],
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

/** The adapters that call a provider the profile must list (ADR 0009). */
const listed: readonly ModelDecisions[] = ["jev", "claude"];

/**
 * Where a listed adapter may call: its provider's host name, with no scheme, port, or path, the
 * pinned model, the region, and for `claude` how it holds its credentials.
 */
const provider = {
  host: z
    .string()
    .regex(/^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/),
  model: z.string().regex(/^[a-z0-9][a-z0-9.-]*$/),
  region: z.enum(["us"]),
};
const allowedService = z.discriminatedUnion("adapter", [
  z.strictObject({ adapter: z.literal("jev"), ...provider }),
  z.strictObject({
    adapter: z.literal("claude"),
    ...provider,
    credentials: z.enum(["federation", "key"]),
  }),
]);
type AllowedService = z.infer<typeof allowedService>;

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
      model_text: z.enum(adapterNames.model_text),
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
    allowed_services: z
      .strictObject({ model_decisions: z.array(allowedService) })
      .default({ model_decisions: [] }),
  })
  .superRefine((file, ctx) => {
    const allowed: readonly string[] = shapes[file.shape].model_decisions;
    const selected = file.adapters.model_decisions;
    const services = file.allowed_services.model_decisions;
    const refuse = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message: `Profile ${file.profile} ${message}` });
    if (!allowed.includes(selected))
      refuse(
        ["adapters", "model_decisions"],
        `is a ${file.shape} profile, which allows ${allowed.join(", ")} for model_decisions.`,
      );
    else if (listed.includes(selected) && !services.some((e) => e.adapter === selected))
      refuse(
        ["allowed_services", "model_decisions"],
        `selects ${selected} but does not list where it may call.`,
      );
    services.forEach((e, i) => {
      const path = ["allowed_services", "model_decisions", i, "adapter"];
      if (!allowed.includes(e.adapter))
        refuse(path, `is a ${file.shape} profile, which may not list ${e.adapter}.`);
      else if (e.adapter !== selected)
        refuse(path, `lists ${e.adapter}, which it does not select.`);
    });
  });

export type ProfileFile = z.infer<typeof profileFileSchema>;

/**
 * Refuses a provider call the profile does not list: one entry must name the adapter, host, model,
 * and region it would use.
 */
export function allowedModelService(spec: ProfileFile, used: Omit<AllowedService, "credentials">) {
  const { adapter, host, model, region } = used;
  const entry = spec.allowed_services.model_decisions.find(
    (e) => e.adapter === adapter && e.host === host && e.model === model && e.region === region,
  );
  if (entry) return entry;
  throw new Error(
    `Profile ${spec.profile} does not list ${adapter} at ${host} with model ${model} in region ${region}.`,
  );
}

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
