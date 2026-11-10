import {
  AUDIT_BUNDLE_SCHEMA_VERSION,
  type AuditManifest,
  type AuditPackageFormat,
} from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { sha256Hex } from "../hash.ts";
import type { ZipEntry } from "../zip.ts";
import type { PackageFile } from "./files.ts";

/**
 * `manifest.json` and the ZIP's layout (docs/audit-package.md, ZIP). The manifest is the one place
 * generation metadata lives: the inputs, when and by whom, the generator version, the hash of
 * `package.json` (the package hash), and every other file with its hash. Entries go in a fixed
 * order, so the same files always give the same archive.
 */
export const AUDIT_PACKAGE_GENERATOR_VERSION = "ofrecord-audit-package/13";

/**
 * `case-12-audit-2026-05-03-140507.zip`, or for several Cases `project-purchasing-audit-…`: the
 * Case number or the Project's slug, and `as_of` in UTC, to the second.
 */
export const packageFileName = (stem: string, asOf: Date): string =>
  `${stem}-audit-${asOf.toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "")}.zip`;

const MANIFEST_PATH = "manifest.json";
const SIGNATURE_PATH = "manifest.sig";
const SIGNING_KEY_PATH = "signing-key.pem";
const TIMESTAMP_PATH = "package.tsr";
const PACKAGE_JSON_PATH = "package.json";
const PACKAGE_HTML_PATH = "package.html";
const PACKAGE_PDF_PATH = "package.pdf";
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/**
 * The package's files in hand other than the manifest: `package.json`, the HTML the PDF is rendered
 * from and the PDF when asked, then `csv/*` sorted. The cited files under `files/` follow them,
 * streamed in from storage (`addCitedFiles`).
 */
export function packageFiles(input: {
  packageJson: string;
  html?: string | null;
  pdf: Uint8Array | null;
  csv: Record<string, string>;
  /** The sealing key's public half, first, when the package is sealed. */
  signingKeyPem?: string | null;
  /** The authority's timestamp of the package hash, after `package.json`, when one was made. */
  tsr?: Uint8Array | null;
}): ZipEntry[] {
  const csv = Object.entries(input.csv)
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([path, text]) => ({ path, data: utf8(text) }));
  return [
    ...(input.signingKeyPem ? [{ path: SIGNING_KEY_PATH, data: utf8(input.signingKeyPem) }] : []),
    { path: PACKAGE_JSON_PATH, data: utf8(input.packageJson) },
    ...(input.tsr ? [{ path: TIMESTAMP_PATH, data: input.tsr }] : []),
    ...(input.html ? [{ path: PACKAGE_HTML_PATH, data: utf8(input.html) }] : []),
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
  files: AuditManifest["files"];
  includeFileContent: boolean;
  signing: {
    keyId: string;
    keysAt: string | null;
    timestamp: { authority: string; at: string } | null;
  } | null;
}): AuditManifest {
  return {
    schema_version: AUDIT_BUNDLE_SCHEMA_VERSION,
    generator_version: AUDIT_PACKAGE_GENERATOR_VERSION,
    inputs: {
      case_ids: input.caseIds,
      as_of: input.asOf,
      formats: input.formats,
      include_file_content: input.includeFileContent,
    },
    as_of: input.asOf,
    generated_at: input.generatedAt,
    generated_by: input.generatedBy,
    package_hash: input.packageHash,
    files: input.files,
    signing: input.signing
      ? {
          key_id: input.signing.keyId,
          algorithm: "ES256",
          public_key: SIGNING_KEY_PATH,
          signature: SIGNATURE_PATH,
          keys_at: input.signing.keysAt,
          timestamp: input.signing.timestamp
            ? { ...input.signing.timestamp, response: TIMESTAMP_PATH }
            : null,
        }
      : null,
  };
}

/**
 * Each file as the manifest lists it, and the PDF's cover with it: the files in hand hashed, then
 * the cited files by their File rows, whose bytes are checked as they stream in (quality B-3).
 */
export function listedFiles(
  files: readonly ZipEntry[],
  cited: readonly PackageFile[] = [],
): AuditManifest["files"] {
  return [
    ...files.map((f) => ({
      path: f.path,
      sha256: sha256Hex(f.data),
      size_bytes: f.data.byteLength,
    })),
    ...cited.map((f) => ({ path: f.path, sha256: f.sha256, size_bytes: f.sizeBytes })),
  ];
}

/**
 * Every entry of the ZIP in its fixed order: the manifest first, its signature when sealed, then the
 * files it lists.
 */
export function zipEntries(
  manifestJson: string,
  files: ZipEntry[],
  signature: Uint8Array | null = null,
): ZipEntry[] {
  return [
    { path: MANIFEST_PATH, data: utf8(manifestJson) },
    ...(signature ? [{ path: SIGNATURE_PATH, data: signature }] : []),
    ...files,
  ];
}
