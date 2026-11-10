import { crc32, inflateRawSync } from "node:zlib";
import type { AuditBundle } from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { isRowId } from "@ofrecord/schemas/uuid";
import { sql } from "drizzle-orm";
import { expect } from "vitest";
import { evidenceLabel } from "../audit-package/html.ts";
import { writePackageZip } from "../audit-package/job.ts";
import { jobKinds } from "../jobs/kinds/index.ts";
import { SEND_NOTIFICATION_JOB } from "../notifications/index.ts";
import { rows } from "../session/index.ts";
import type { Harness, Person, StartedCase } from "./harness.ts";

/**
 * Acceptance criterion 2 as a Case (docs/phase-1-plan.md): a purchase request that gains a
 * Requirement midway, has its cited quote replaced by a newer version and the submission
 * reconfirmed, and has every Requirement decided, with a comment and a reply its author deleted.
 * Each command runs a minute after the last, and `at` keeps the instant after each, so a test can
 * read the Case as of any point between them.
 */
export interface AuditScenario {
  caseId: string;
  caseNumber: number;
  projectId: string;
  quote: { documentId: string; versionIds: string[] };
  justification: { documentId: string; versionIds: string[] };
  /** The instant after each named point, oldest first. */
  at: {
    started: Date;
    submitted: Date;
    requirementAdded: Date;
    quoteReplaced: Date;
    reconfirmed: Date;
    opened: Date;
    reviewed: Date;
    commented: Date;
    replyDeleted: Date;
    approved: Date;
  };
}

const MINUTE = 60_000;

/** A worker that sends the notices waiting and leaves every other job, the checks among them, waiting. */
const noticesOnly = (h: Harness) =>
  h.service.worker({
    id: `notices-${h.slug}`,
    hold: Object.keys(jobKinds).filter((k) => k !== SEND_NOTIFICATION_JOB),
  });

export async function auditScenario(h: Harness): Promise<AuditScenario> {
  const installed = await h.installPurchaseRequest();
  const projectId = installed.projectId;
  const tick = () => {
    h.clock.advance(MINUTE);
    return h.clock.now();
  };
  const started = await h.startPurchase({
    amount: "30000",
    vendor: "Northwind Traders",
    reason: "Laptops for the new team",
  });
  const caseId = started.case.id;
  const at = { started: h.clock.now() } as AuditScenario["at"];
  const command = (operation: string, person: Person, input: Record<string, unknown>) =>
    h.run<StartedCase>(operation, person, { project_id: projectId, case_id: caseId, ...input });
  const decide = (person: Person, requirement_id: string, outcome: string, rationale?: string) =>
    command("decide", person, { requirement_id, outcome, ...(rationale ? { rationale } : {}) });

  tick();
  const quote = await h.seedDocument({ name: "Quote", typeSlug: "quote", projectId, versions: 2 });
  const justification = await h.seedDocument({
    name: "Justification",
    typeSlug: "justification",
    projectId,
  });
  for (const versionId of [quote.versionIds[0], justification.versionIds[0]]) {
    tick();
    await command("add-evidence", "requester", {
      kind: "document",
      document_version_id: versionId,
      requirement_id: "documents",
    });
  }
  tick();
  // The submission cites what it submits, so a newer quote asks for it to be reconfirmed.
  await command("decide", "requester", {
    requirement_id: "documents",
    outcome: "Submit",
    rationale: "Quote attached.",
  });
  at.submitted = h.clock.now();

  tick();
  await command("add-requirement", "admin", {
    reason: "Security review needed for laptops.",
    requirement: {
      id: "security",
      name: "Security review",
      kind: "review",
      dependsOn: ["documents"],
      satisfiedBy: { any: true },
      assignment: { role: "Legal" },
    },
  });
  at.requirementAdded = h.clock.now();

  tick();
  await command("add-evidence", "requester", {
    kind: "document",
    document_version_id: quote.versionIds[1],
    requirement_id: "documents",
  });
  at.quoteReplaced = h.clock.now();

  tick();
  const read = await h.run<{ decisions: { id: string; requirement_id: string }[] }>(
    "get-case",
    "requester",
    { project_id: projectId, case_id: caseId },
  );
  const submission = read.decisions.find((d) => d.requirement_id === "documents");
  await command("reconfirm", "requester", { decision_id: submission?.id });
  at.reconfirmed = h.clock.now();

  // The reviewer opens the case and the newer quote before deciding (the certificate's Opened).
  tick();
  await command("record-case-open", "reviewer", {});
  const items = await h.run<{ items: { id: string; document_version_id: string | null }[] }>(
    "list-evidence",
    "reviewer",
    { project_id: projectId, case_id: caseId },
  );
  const newer = items.items.find((x) => x.document_version_id === quote.versionIds[1]);
  await command("record-case-open", "reviewer", { evidence_id: newer?.id });
  at.opened = h.clock.now();

  tick();
  await decide("reviewer", "budget", "Approve", "Within the quarter's budget.");
  tick();
  await decide("reviewer", "legal", "Approve");
  tick();
  await decide("reviewer", "security", "Approve", "Standard laptop image.");
  at.reviewed = h.clock.now();

  tick();
  const comment = await h.run<{ id: string }>("create-comment", "requester", {
    case_id: caseId,
    body: "Delivery is expected next month.",
  });
  tick();
  const reply = await h.run<{ id: string }>("create-comment", "reviewer", {
    case_id: caseId,
    parent_comment_id: comment.id,
    body: "Please confirm the delivery address.",
  });
  at.commented = h.clock.now();
  tick();
  await h.run("delete-comment", "reviewer", { comment_id: reply.id });
  at.replyDeleted = h.clock.now();

  // The approver's notice goes out; they open the case from a Teams card's link and decide signed
  // in to the web app.
  tick();
  await h.drain(noticesOnly(h));
  tick();
  await command("record-case-open", "approver", { from: "teams" });
  tick();
  await h.run("decide", h.caller("approver", { channel: "web" }), {
    project_id: projectId,
    case_id: caseId,
    requirement_id: "approval",
    outcome: "Approve",
    rationale: "Approved within delegated limits.",
  });
  at.approved = h.clock.now();
  tick();
  // The jobs held so far, the quote's checks among them, run now, before any package is asked
  // for: run in one batch beside the package's job, a check could record its run after the
  // package read the case, and the package would print no Automated checks.
  await h.drain();
  return {
    caseId,
    caseNumber: started.case.number,
    projectId,
    quote,
    justification,
    at,
  };
}

/** One entry as `readZip` found it, with the header fields the ZIP tests check. */
interface ReadEntry {
  path: string;
  data: Uint8Array;
  method: number;
  flags: number;
  time: number;
  date: number;
  versionMadeBy: number;
  versionNeeded: number;
  externalAttributes: number;
  internalAttributes: number;
  compressedSize: number;
}

/**
 * A strict reader for what `writeZip` and `zipWriter` produce: the end record at the very end (no
 * comment), every central directory record matched against its local header, no extra fields,
 * sizes and CRC checked, and a streamed entry's (bit 3) in the data descriptor after its data,
 * its local header holding zeros, as yazl writes it.
 */
export function readZip(zip: Uint8Array): ReadEntry[] {
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = buf.byteLength - 22;
  expect(buf.readUInt32LE(end)).toBe(0x06054b50);
  expect(buf.readUInt16LE(end + 4)).toBe(0);
  expect(buf.readUInt16LE(end + 6)).toBe(0);
  const count = buf.readUInt16LE(end + 8);
  expect(buf.readUInt16LE(end + 10)).toBe(count);
  const directorySize = buf.readUInt32LE(end + 12);
  const directoryStart = buf.readUInt32LE(end + 16);
  expect(buf.readUInt16LE(end + 20)).toBe(0);
  expect(directoryStart + directorySize).toBe(end);

  const entries: ReadEntry[] = [];
  let at = directoryStart;
  let expectedLocal = 0;
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(at)).toBe(0x02014b50);
    const nameLength = buf.readUInt16LE(at + 28);
    expect(buf.readUInt16LE(at + 30)).toBe(0);
    expect(buf.readUInt16LE(at + 32)).toBe(0);
    expect(buf.readUInt16LE(at + 34)).toBe(0);
    const central = {
      versionMadeBy: buf.readUInt16LE(at + 4),
      versionNeeded: buf.readUInt16LE(at + 6),
      flags: buf.readUInt16LE(at + 8),
      method: buf.readUInt16LE(at + 10),
      time: buf.readUInt16LE(at + 12),
      date: buf.readUInt16LE(at + 14),
      crc: buf.readUInt32LE(at + 16),
      compressedSize: buf.readUInt32LE(at + 20),
      size: buf.readUInt32LE(at + 24),
      internalAttributes: buf.readUInt16LE(at + 36),
      externalAttributes: buf.readUInt32LE(at + 38),
      offset: buf.readUInt32LE(at + 42),
      name: buf.subarray(at + 46, at + 46 + nameLength),
    };
    at += 46 + nameLength;

    // Local entries are contiguous and in central directory order.
    expect(central.offset).toBe(expectedLocal);
    const local = central.offset;
    expect(buf.readUInt32LE(local)).toBe(0x04034b50);
    expect(buf.readUInt16LE(local + 4)).toBe(central.versionNeeded);
    expect(buf.readUInt16LE(local + 6)).toBe(central.flags);
    expect(buf.readUInt16LE(local + 8)).toBe(central.method);
    expect(buf.readUInt16LE(local + 10)).toBe(central.time);
    expect(buf.readUInt16LE(local + 12)).toBe(central.date);
    const described = (central.flags & 0x08) !== 0;
    expect(buf.readUInt32LE(local + 14)).toBe(described ? 0 : central.crc);
    expect(buf.readUInt32LE(local + 18)).toBe(described ? 0 : central.compressedSize);
    expect(buf.readUInt32LE(local + 22)).toBe(described ? 0 : central.size);
    expect(buf.readUInt16LE(local + 26)).toBe(nameLength);
    expect(buf.readUInt16LE(local + 28)).toBe(0);
    expect(buf.subarray(local + 30, local + 30 + nameLength)).toEqual(central.name);
    const start = local + 30 + nameLength;
    const raw = buf.subarray(start, start + central.compressedSize);
    expectedLocal = start + central.compressedSize;
    if (described) {
      expect(buf.readUInt32LE(expectedLocal)).toBe(0x08074b50);
      expect(buf.readUInt32LE(expectedLocal + 4)).toBe(central.crc);
      expect(buf.readUInt32LE(expectedLocal + 8)).toBe(central.compressedSize);
      expect(buf.readUInt32LE(expectedLocal + 12)).toBe(central.size);
      expectedLocal += 16;
    }

    expect([0, 8]).toContain(central.method);
    const data = central.method === 8 ? inflateRawSync(raw) : raw;
    expect(data.byteLength).toBe(central.size);
    expect(crc32(data)).toBe(central.crc);
    entries.push({
      path: new TextDecoder("utf-8", { fatal: true }).decode(central.name),
      data: new Uint8Array(data),
      method: central.method,
      flags: central.flags,
      time: central.time,
      date: central.date,
      versionMadeBy: central.versionMadeBy,
      versionNeeded: central.versionNeeded,
      externalAttributes: central.externalAttributes,
      internalAttributes: central.internalAttributes,
      compressedSize: central.compressedSize,
    });
  }
  expect(expectedLocal).toBe(directoryStart);
  return entries;
}

/** A package's ZIP in memory, as the job writes it to storage: one with no cited files. */
export async function packageZip(
  assembled: Parameters<typeof writePackageZip>[1],
  modifiedAt: Date,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  await writePackageZip(async (chunk) => void chunks.push(chunk), assembled, modifiedAt);
  return Buffer.concat(chunks);
}

/** A stored File's bytes, such as a package's ZIP or a renewed PDF. */
export async function storedPackage(h: Harness, fileId: string | null): Promise<Uint8Array> {
  const [file] = await h.sql("admin", (tx) =>
    rows<{ storage_key: string }>(tx, sql`SELECT storage_key FROM files WHERE id = ${fileId}`),
  );
  const stored = h.ports.storage.objects.get(file?.storage_key ?? "");
  if (!stored) throw new Error("The package is not in storage.");
  return stored.bytes;
}

/** A stored ZIP's files, such as a package or a legal hold export, by path. */
export async function packageFiles(
  h: Harness,
  fileId: string | null,
): Promise<Map<string, Uint8Array>> {
  return new Map(readZip(await storedPackage(h, fileId)).map((e) => [e.path, e.data]));
}

/**
 * A package as the person who asked reads it once it is generated: runs `operation`, drains the
 * jobs, gets the row and reads its files.
 */
export async function packageOf<Row extends { status: string; file_id: string | null }>(
  h: Harness,
  operation: "generate-audit-package" | "generate-cases-audit-package",
  person: Person,
  input: { project_id: string } & Record<string, unknown>,
): Promise<{ row: Row; files: Map<string, Uint8Array> }> {
  const asked = await h.run<{ id: string }>(operation, person, input);
  await h.drain();
  const row = await h.run<Row>("get-audit-package", person, {
    project_id: input.project_id,
    audit_package_id: asked.id,
  });
  expect(row.status).toBe("ready");
  return { row, files: await packageFiles(h, row.file_id) };
}

/**
 * A sealed package's entries as text with its two signatures taken out (docs/audit-package.md,
 * Determinism): ECDSA signs anew each time, so `manifest.sig`, the PDF's signature, the authority's
 * `package.tsr`, and their hashes in the manifest are the only parts two generations at one instant
 * may differ in.
 */
export function unsealed(zip: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readZip(zip)) {
    // The signature, and the authority's timestamp, which is signed anew each time too.
    if (e.path === "manifest.sig" || e.path === "package.tsr") continue;
    const text = Buffer.from(e.data).toString("latin1");
    out[e.path] =
      e.path === "package.pdf"
        ? sealedRevision(text).replace(/\/Contents <[0-9A-F]+>/, "/Contents <>")
        : e.path === "manifest.json"
          ? unsealedManifest(text)
          : text;
  }
  return out;
}

/**
 * The PDF up to the end of the revision its seal covers: the long-term validation data after it
 * holds revocation answers, which the responder signs anew each time.
 */
function sealedRevision(text: string): string {
  const range = /\/ByteRange \[\d+ \d+\s+(\d+)\s+(\d+)\s*\]/.exec(text);
  return range ? text.slice(0, Number(range[1]) + Number(range[2])) : text;
}

/** The manifest with the PDF's and the timestamp's hashes, and their sizes, taken out. */
function unsealedManifest(text: string): string {
  const manifest = JSON.parse(text) as {
    files: { path: string; sha256: string; size_bytes: number }[];
  };
  for (const f of manifest.files) {
    // The PDF's validation data carries revocation answers whose DER length varies too.
    if (f.path === "package.pdf") Object.assign(f, { sha256: "sealed", size_bytes: 0 });
    // A signature's DER length varies by a byte or two, so the timestamp's size does too.
    if (f.path === "package.tsr") Object.assign(f, { sha256: "sealed", size_bytes: 0 });
  }
  return JSON.stringify(manifest);
}

/** The entries of a ZIP by path, as text. */
export const zipText = (zip: Uint8Array): Record<string, string> =>
  Object.fromEntries(readZip(zip).map((e) => [e.path, new TextDecoder().decode(e.data)]));

/**
 * The PDF's numbered section titles, 2 to 13, in order, after the cover: the scenario's quote is
 * checked when it is added, so its package prints Automated checks before Integrity.
 */
export const SECTION_TITLES = [
  "Summary",
  "Timeline",
  "Decisions",
  "Evidence",
  "Attribute history",
  "Actors",
  "Policy versions",
  "Steps",
  "Shares and comments",
  "Automated checks",
  "Certificate",
  "Integrity",
] as const;

/**
 * The document's text cut into its sections by the "n. Title" headings, found in order, keyed by
 * section number. Whitespace is collapsed first, so a PDF text layer and the HTML's text cut alike.
 */
function sectionsOf(text: string): Map<number, string> {
  const flat = text.replace(/\s+/g, " ");
  const starts: number[] = [];
  let from = 0;
  SECTION_TITLES.forEach((title, i) => {
    const at = flat.indexOf(`${i + 2}. ${title}`, from);
    expect(at, `section ${i + 2}. ${title}`).toBeGreaterThanOrEqual(0);
    starts.push(at);
    from = at + 1;
  });
  return new Map(
    starts.map((start, i) => [i + 2, flat.slice(start, starts[i + 1] ?? flat.length)]),
  );
}

/** Cuts a section into blocks, one per heading, each heading found after the one before. */
function blocksOf(section: string, headings: string[]): string[] {
  const starts: number[] = [];
  let from = 0;
  for (const heading of headings) {
    const at = section.indexOf(heading, from);
    expect(at, heading).toBeGreaterThanOrEqual(0);
    starts.push(at);
    from = at + heading.length;
  }
  return starts.map((start, i) => section.slice(start, starts[i + 1] ?? section.length));
}

const noSpace = (s: string) => s.replace(/\s+/g, "");

/**
 * Acceptance criterion 2 (docs/phase-1-plan.md) against a package's text, the static renderer's or
 * Chromium's: inside section 4, per Decision, its Requirement and Outcome, the name the Decision
 * recorded for its actor, the authority in words, and each cited Policy version's citation and
 * version line; inside section 5, per Evidence item, its label and SHA-256 (compared without
 * whitespace, since a hash may wrap). And in the JSON, every Decision names its authority, every
 * Decision on a Requirement that asks for Evidence names the Evidence it cites, and every Decision
 * on a Requirement that cites a Policy names its version.
 */
export function expectCriterionTwo(bundle: AuditBundle, text: string): void {
  const c = bundle.cases[0];
  if (!c) throw new Error("The package holds no case.");
  // The page bands fall where a page breaks, which may be inside a block.
  const sections = sectionsOf(withoutBands(text));
  const decisions = sections.get(4) ?? "";
  const evidence = sections.get(5) ?? "";
  expect(c.decisions.length).toBeGreaterThan(0);
  const decisionBlocks = blocksOf(
    decisions,
    c.decisions.map((d) => `${d.requirement_name_snapshot}: ${d.outcome}`),
  );
  c.decisions.forEach((d, i) => {
    const block = decisionBlocks[i] ?? "";
    expect(block).toContain(d.actor_display_name_snapshot);
    expect(block).toContain(`Authority ${d.authority[0]?.toUpperCase()}${d.authority.slice(1)}`);
    for (const id of d.policy_version_ids) {
      const p = bundle.policy_versions.find((v) => v.id === id);
      expect(p, `policy version ${id}`).toBeDefined();
      if (p)
        expect(block).toContain(
          `${p.policy.citation ?? p.policy.name}, version ${p.version_number}, effective`,
        );
    }
  });
  expect(c.evidence.length).toBeGreaterThan(0);
  const evidenceBlocks = blocksOf(
    evidence,
    c.evidence.map((x) => evidenceLabel(c, x)),
  );
  c.evidence.forEach((x, i) => {
    const block = evidenceBlocks[i] ?? "";
    expect(block).toContain(evidenceLabel(c, x));
    if (x.document) expect(noSpace(block)).toContain(`SHA-256${x.document.file.sha256}`);
  });

  const specs = bundle.process_versions.flatMap((v) => v.definition.requirements);
  const cites = (requirementId: string) =>
    specs.some((r) => r.id === requirementId && (r.cites ?? []).length > 0);
  const needsEvidence = (requirementId: string) =>
    specs.some((r) => r.id === requirementId && r.requires !== undefined);
  expect(c.decisions.some((d) => needsEvidence(d.requirement_id))).toBe(true);
  for (const d of c.decisions) {
    expect(d.authority, d.id).not.toBe("");
    if (needsEvidence(d.requirement_id))
      expect(d.evidence_ids.length, `evidence cited by ${d.requirement_id}`).toBeGreaterThan(0);
    if (cites(d.requirement_id))
      expect(d.policy_version_ids.length, `policies cited by ${d.requirement_id}`).toBeGreaterThan(
        0,
      );
  }
}

/** A package's text without its page bands: "Package hash … · Page n of m" and "Case n · Case id … · As of …". */
const withoutBands = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .replace(/Package hash [0-9a-f]{64} · Page \d+ of \d+ ?/g, "")
    .replace(/Case \d+ · Case id [0-9a-f-]{36} · As of \d+ \w+ \d{4}, [\d:]+ UTC ?/g, "");

/** UUIDs anywhere in a text, in either case, not only whole values. */
export const uuidsIn = (text: string): string[] =>
  text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? [];

/**
 * Ids in the bundle with nothing in the same bundle to name them (docs/audit-package.md, Never in
 * a package: an id without a name beside it). An id is resolved when some object in the bundle has
 * it as its `id`, a Requirement at the instant has it as its `case_requirement_id`, a filter's
 * term gives it with a `text` other than itself, or the filter's tree holds it, which its `text`
 * names.
 */
export function unresolvedIds(bundle: AuditBundle): string[] {
  const defined = new Set<string>();
  const used = new Set<string>();
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      if (isRowId(value)) used.add(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      if (typeof record.id === "string") defined.add(record.id);
      for (const v of Object.values(record)) visit(v);
    }
  };
  visit(bundle);
  for (const c of bundle.cases) {
    for (const r of c.requirements_as_of)
      if (r.case_requirement_id) defined.add(r.case_requirement_id);
  }
  for (const t of bundle.filter.list_cases ?? [])
    if (typeof t.value === "string" && t.text !== t.value) defined.add(t.value);
  for (const id of uuidsIn(JSON.stringify(bundle.filter.tree?.filter ?? null))) defined.add(id);
  return [...used].filter((id) => !defined.has(id)).sort(byCodeUnit);
}

/** RFC 4180: fields separated by commas, records by CRLF, quoted fields double their quotes. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function parseCsv(text: string): string[][] {
  const records: string[][] = [];
  let fields: string[] = [];
  let i = 0;
  while (i < text.length) {
    let field = "";
    if (text[i] === '"') {
      i++;
      for (;;) {
        const next = text.indexOf('"', i);
        if (next < 0) throw new Error("unterminated quote");
        field += text.slice(i, next);
        i = next + 1;
        if (text[i] === '"') {
          field += '"';
          i++;
        } else break;
      }
    } else {
      while (i < text.length && text[i] !== "," && text[i] !== "\r") {
        if (text[i] === '"' || text[i] === "\n") throw new Error("bare quote or line feed");
        field += text[i++];
      }
    }
    fields.push(field);
    if (text[i] === ",") i++;
    else if (text.startsWith("\r\n", i)) {
      records.push(fields);
      fields = [];
      i += 2;
    } else throw new Error(`unexpected character at ${i}`);
  }
  if (fields.length) throw new Error("the last record has no CRLF");
  return records;
}
