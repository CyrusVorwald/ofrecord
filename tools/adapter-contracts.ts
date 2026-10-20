/**
 * Every adapter that implements a port with a contract suite runs that suite (ADR 0006: ports are
 * designed to the least-capable provider, and the suite is what says an adapter meets the port).
 * A function declaration or arrow const under packages/adapters/<name>/src, or a fake under
 * packages/<name>/src/testing, whose return type is StoragePort, KmsPort, DocumentSourcePort, DocumentProcessingPort,
 * PdfRendererPort, ModelPort, TextCompletionPort, AuditFilingsPort, ChatPort, EmailPort, TimestampPort, TranscriptionPort, ContextSourcePort, MeetingPlatformPort, or CalendarPort (or a Promise of one, or one joined with more fields) must run the
 * matching contract in a test in the same package: one test file calls both. An exported function
 * named like a factory of one (`localStorage`, `memorySource`) must declare that return type, so
 * leaving the annotation off cannot drop it from the check.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { files } from "./lib/files.ts";

const contracts: Record<string, string> = {
  StoragePort: "storageContract",
  KmsPort: "kmsContract",
  DocumentSourcePort: "documentSourceContract",
  DocumentProcessingPort: "documentProcessingContract",
  PdfRendererPort: "pdfRendererContract",
  ModelPort: "modelDecisionsContract",
  TextCompletionPort: "textCompletionContract",
  AuditFilingsPort: "auditFilingsContract",
  ChatPort: "chatContract",
  EmailPort: "emailContract",
  TimestampPort: "timestampsContract",
  TranscriptionPort: "transcriptionContract",
  ContextSourcePort: "contextSourceContract",
  ContextSearchPort: "contextSearchContract",
  MeetingPlatformPort: "meetingPlatformContract",
  CalendarPort: "calendarContract",
};

/**
 * Fakes that stand in for a port without claiming to meet it. Each is named, so a new fake is
 * checked by default.
 */
const exempt: Record<string, string> = {
  memoryKms: "encrypts to the plaintext, so the service tests can read what they stored",
  recordingChat:
    "records the cards the chat core sends and reads a request's body as the inbound itself, so the service tests drive the core without a platform",
};

const ports = Object.keys(contracts).join("|");
/**
 * `function name(...)` or `const name = (...)` typed `: Port`, `: Promise<Port>`, or `: Port & {...}`,
 * within one declaration: never across another `function`, `const`, or `let`.
 */
const signature = new RegExp(
  `(?:function\\s+(\\w+)|(?:const|let)\\s+(\\w+)\\s*=\\s*(?:async\\s*)?)\\s*(?:<[^>]*>)?\\s*\\(((?!\\b(?:function|const|let)\\b)[\\s\\S])*?\\)\\s*:\\s*(?:Promise<\\s*)?(${ports})\\b`,
  "g",
);

/** An exported function or const whose name ends in a port's name, as every factory's does. */
const factoryName = new RegExp(
  `export\\s+(?:(?:async\\s+)?function\\s+|const\\s+)(\\w+(?:${Object.keys(contracts)
    .map((p) => p.replace(/Port$/, ""))
    .join("|")}))\\b`,
  "g",
);

type Package = { root: string; sources: string[] };

function* packages(): Generator<Package> {
  for (const adapter of readdirSync("packages/adapters")) {
    const src = join("packages/adapters", adapter, "src");
    if (!isDir(src)) continue;
    yield { root: src, sources: [...files(src, { match: /\.ts$/ })] };
  }
  for (const name of readdirSync("packages")) {
    const testing = join("packages", name, "src", "testing");
    if (!isDir(testing)) continue;
    yield { root: join("packages", name, "src"), sources: [...files(testing, { match: /\.ts$/ })] };
  }
}

function isDir(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

const failures: string[] = [];
const covered: string[] = [];
for (const { root, sources } of packages()) {
  const tests = [...files(root, { match: /\.test\.tsx?$/ })].map((f) => readFileSync(f, "utf8"));
  for (const file of sources.filter((f) => !/\.test\.tsx?$/.test(f))) {
    const text = readFileSync(file, "utf8");
    const typed = new Set([...text.matchAll(signature)].map((m) => m[1] ?? m[2]));
    for (const [, name] of text.matchAll(factoryName)) {
      if (!typed.has(name) && !((name as string) in exempt))
        failures.push(`${file}: ${name} is named like a port factory but declares no port type`);
    }
    for (const match of text.matchAll(signature)) {
      const name = (match[1] ?? match[2]) as string;
      const port = match[4] as string;
      if (name in exempt) continue;
      const contract = contracts[port] as string;
      // One test file both runs the contract and builds this function's port.
      const runs = (t: string) => t.includes(`${contract}(`) && new RegExp(`\\b${name}\\(`).test(t);
      if (tests.some(runs)) covered.push(name);
      else failures.push(`${file}: ${name} returns ${port} but no test runs ${contract}(...)`);
    }
  }
}
if (failures.length || !covered.length) {
  console.error(
    failures.length
      ? `Adapters without their contract suite:\n  ${failures.join("\n  ")}`
      : "Found no function returning a port; the signature pattern no longer matches.",
  );
  process.exit(1);
}
console.log(
  `adapter-contracts: ${covered.length} adapters and fakes run their contract suites: ${covered.sort().join(", ")}`,
);
