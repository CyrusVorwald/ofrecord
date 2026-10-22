/**
 * Every adapter that implements a port with a contract suite runs that suite (ADR 0006, section 7:
 * the suite is what says an adapter meets the port, its required core and each optional member it
 * declares).
 * The type checker decides what implements a port, not a name or an annotation: every export of a
 * module under `packages/adapters/<name>/src`, or of a fake under `packages/<name>/src/testing`,
 * whose value, instance, or call's awaited return, null aside, is assignable to a port in `contracts` must run
 * that port's contract in a test in the same package: one test file names both. A class, a
 * `satisfies`, and a factory with its return type left off are each checked like an annotated one.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";

/** Each port with a contract suite, and the suite's function in `@ofrecord/ports/testing`. */
export const contracts: Record<string, string> = {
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
  TenantConsentPort: "tenantConsentContract",
};

/**
 * Fakes that stand in for a port without claiming to meet it. Each is named, so a new fake is
 * checked by default.
 */
const exempt: Record<string, string> = {
  memoryKms: "encrypts to the plaintext, so the service tests can read what they stored",
  recordingChat:
    "records the cards the chat core sends and reads a request's body as the inbound itself, so the service tests drive the core without a platform",
  answersOnTerms:
    "a scriptedModel (packages/ports/src/testing/model.ts), which runs the contract, given the checks' answers",
  scriptedText:
    "follows its script like a careless or a hijacked model, citing what it is told to, which the injection tests need and the contract refuses",
};

const isDir = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
const isTest = (file: string) => /\.test\.tsx?$/.test(file);
/** Every `.ts` file under `dir`, by path from the repository root. */
const sources = (dir: string) =>
  readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => join(dir, f));

/** A package's root, whose tests may run the contract, and the modules that may implement a port. */
interface Package {
  root: string;
  modules: string[];
}

function packages(): Package[] {
  const out: Package[] = [];
  for (const adapter of readdirSync("packages/adapters")) {
    const src = join("packages/adapters", adapter, "src");
    if (isDir(src)) out.push({ root: src, modules: sources(src).filter((f) => !isTest(f)) });
  }
  for (const name of readdirSync("packages")) {
    const testing = join("packages", name, "src", "testing");
    if (isDir(testing))
      out.push({
        root: join("packages", name, "src"),
        modules: sources(testing).filter((f) => !isTest(f)),
      });
  }
  return out;
}

/** The types an export may implement a port as: itself, a class's instance, a call's result. */
function candidates(checker: ts.TypeChecker, symbol: ts.Symbol, at: ts.Node): ts.Type[] {
  const type = checker.getTypeOfSymbolAtLocation(symbol, at);
  const out = [type];
  if (symbol.flags & ts.SymbolFlags.Class) out.push(checker.getDeclaredTypeOfSymbol(symbol));
  for (const signature of type.getCallSignatures()) {
    const returned = signature.getReturnType();
    // A factory may answer null when its provider is not configured.
    out.push(checker.getNonNullableType(checker.getAwaitedType(returned) ?? returned));
  }
  return out.filter(
    (t) => !(t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)),
  );
}

/**
 * Whether `type` implements `port`: assignable to it, and sharing one of its members, since a
 * port whose members are all optional (`ModelPort`) takes any object, a record of strings included.
 */
function implementsPort(checker: ts.TypeChecker, type: ts.Type, port: ts.Type): boolean {
  const members = new Set(checker.getPropertiesOfType(port).map((p) => p.name));
  return (
    checker.getPropertiesOfType(type).some((p) => members.has(p.name)) &&
    checker.isTypeAssignableTo(type, port)
  );
}

interface Port {
  name: string;
  type: ts.Type;
}

/** The ports in `contracts`, as `@ofrecord/ports` declares them. */
function portsIn(program: ts.Program, checker: ts.TypeChecker): Port[] {
  const file = program.getSourceFile("packages/ports/src/index.ts");
  const module = file && checker.getSymbolAtLocation(file);
  if (!module) throw new Error("packages/ports/src/index.ts did not load.");
  const exported = new Map(checker.getExportsOfModule(module).map((s) => [s.name, s]));
  return Object.keys(contracts).map((name) => {
    const symbol = exported.get(name);
    if (!symbol) throw new Error(`@ofrecord/ports exports no ${name}; update contracts.`);
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    return { name, type: checker.getDeclaredTypeOfSymbol(target) };
  });
}

/** Each export a module declares, but the exempt fakes, and the ports it implements. */
function implementations(checker: ts.TypeChecker, source: ts.SourceFile, ports: Port[]) {
  const module = checker.getSymbolAtLocation(source);
  return (module ? checker.getExportsOfModule(module) : []).flatMap((symbol) => {
    const declaration = symbol.declarations?.[0];
    // A re-export is checked where it is declared.
    if (!declaration || declaration.getSourceFile() !== source || symbol.name in exempt) return [];
    const types = candidates(checker, symbol, declaration);
    return ports
      .filter((p) => types.some((t) => implementsPort(checker, t, p.type)))
      .map((port) => ({ name: symbol.name, port: port.name }));
  });
}

/** The compiler options the adapters build with (packages/typescript-config/node.json). */
function compilerOptions(): ts.CompilerOptions {
  const config = resolve(import.meta.dirname, "../packages/typescript-config/node.json");
  const parsed = ts.getParsedCommandLineOfConfigFile(
    config,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) => {
        throw new Error(ts.flattenDiagnosticMessageText(d.messageText, " "));
      },
    },
  );
  if (!parsed) throw new Error(`${config} did not parse.`);
  return parsed.options;
}

/** The program over the ports and `modules`, refusing a module it cannot resolve. */
function programOf(modules: string[]): ts.Program {
  const program = ts.createProgram({
    rootNames: ["packages/ports/src/index.ts", ...modules],
    options: {
      ...compilerOptions(),
      paths: { "@ofrecord/ports": [resolve("packages/ports/src/index.ts")] },
    },
  });
  // A module the program cannot find types as `any`, which implements nothing: refuse it.
  const unresolved = ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.code === 2307)
    .map(
      (d) => `${d.file?.fileName ?? ""}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`,
    );
  if (unresolved.length)
    throw new Error(`adapter-contracts cannot resolve:\n  ${unresolved.join("\n  ")}`);
  return program;
}

/** Each export that implements a port no test in its package runs the contract on. */
export function uncovered(): { failures: string[]; covered: string[] } {
  const all = packages();
  const program = programOf(all.flatMap((p) => p.modules));
  const checker = program.getTypeChecker();
  const ports = portsIn(program, checker);
  const failures: string[] = [];
  const covered: string[] = [];
  for (const { root, modules } of all) {
    const tests = sources(root)
      .filter(isTest)
      .map((f) => readFileSync(f, "utf8"));
    for (const file of modules) {
      const source = program.getSourceFile(file);
      for (const { name, port } of source ? implementations(checker, source, ports) : []) {
        const contract = contracts[port] as string;
        const named = new RegExp(`\\b${name}\\b`);
        if (tests.some((t) => t.includes(`${contract}(`) && named.test(t))) covered.push(name);
        else
          failures.push(
            `${file}: ${name} implements ${port} but no test runs ${contract}(...) on it`,
          );
      }
    }
  }
  return { failures, covered: [...new Set(covered)].sort() };
}

if (import.meta.main) {
  const { failures, covered } = uncovered();
  if (failures.length || !covered.length) {
    console.error(
      failures.length
        ? `Adapters without their contract suite:\n  ${failures.join("\n  ")}`
        : "Found nothing that implements a port; the program no longer loads the adapters.",
    );
    process.exit(1);
  }
  console.log(
    `adapter-contracts: ${covered.length} adapters and fakes run their contract suites: ${covered.join(", ")}`,
  );
}
