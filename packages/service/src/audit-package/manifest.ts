import { byCodeUnit } from "@ofrecord/engine";
import {
  AUDIT_BUNDLE_SCHEMA_VERSION,
  type AuditManifest,
  type AuditPackageFormat,
} from "@ofrecord/schemas";
import { sha256Hex } from "../hash.ts";
import { canonicalJson, utf8 } from "./canonical.ts";
import type { ZipEntry } from "./zip.ts";

/**
 * `manifest.json` and the ZIP's layout (docs/audit-package.md, ZIP). The manifest is the one place
 * generation metadata lives: the inputs, when and by whom, the generator version, the hash of
 * `package.json` (the package hash), and every other file with its hash. Entries go in a fixed
 * order, so the same files always give the same archive.
 */
export const AUDIT_PACKAGE_GENERATOR_VERSION = "ofrecord-audit-package/3";

/** `case-12-audit-2026-05-03-140507.zip`: the Case number and `as_of` in UTC, to the second. */
export const packageFileName = (caseNumber: number, asOf: Date): string =>
  `case-${caseNumber}-audit-${asOf.toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "")}.zip`;

export const MANIFEST_PATH = "manifest.json";
export const PACKAGE_JSON_PATH = "package.json";
export const PACKAGE_PDF_PATH = "package.pdf";

/** The package's files other than the manifest: `package.json`, the PDF when asked, then `csv/*` sorted. */
export function packageFiles(input: {
  packageJson: string;
  pdf: Uint8Array | null;
  csv: Record<string, string>;
}): ZipEntry[] {
  const csv = Object.keys(input.csv)
    .sort(byCodeUnit)
    .map((path) => ({ path, data: utf8(input.csv[path] as string) }));
  return [
    { path: PACKAGE_JSON_PATH, data: utf8(input.packageJson) },
    ...(input.pdf ? [{ path: PACKAGE_PDF_PATH, data: input.pdf }] : []),
    ...csv,
  ];
}

export function buildManifest(input: {
  caseIds: string[];
  asOf: string;
  formats: AuditPackageFormat[];
  generatedAt: string;
  generatedBy: { actor_id: string; display_name: string };
  packageHash: string;
  files: ZipEntry[];
}): AuditManifest {
  return {
    schema_version: AUDIT_BUNDLE_SCHEMA_VERSION,
    generator_version: AUDIT_PACKAGE_GENERATOR_VERSION,
    inputs: {
      case_ids: input.caseIds,
      as_of: input.asOf,
      formats: input.formats,
      include_file_content: false,
    },
    as_of: input.asOf,
    generated_at: input.generatedAt,
    generated_by: input.generatedBy,
    package_hash: input.packageHash,
    files: input.files.map((f) => ({
      path: f.path,
      sha256: sha256Hex(f.data),
      size_bytes: f.data.byteLength,
    })),
  };
}

/** Every entry of the ZIP in its fixed order: the manifest first, then the files it lists. */
export function zipEntries(manifest: AuditManifest, files: ZipEntry[]): ZipEntry[] {
  return [{ path: MANIFEST_PATH, data: utf8(canonicalJson(manifest)) }, ...files];
}
