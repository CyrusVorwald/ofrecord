import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { contracts } from "./contracts/index.ts";
import { pathFields } from "./registry.ts";

/**
 * One operation's row of `operations.ts`, as its contract implies it: its method, path, path
 * fields, permissions, a soft write's confirmation template (a command's is taken from its dry
 * run), a command's tier where it does not turn on the requirement's kind, whether it is sent
 * against the version the caller saw (`versioned`), and why a tier 2 write is sensitive (2b),
 * which an administrator ticks by name for an App (ADR 0014).
 */
export const operationOf = (c: (typeof contracts)[number]) => ({
  method: c.method,
  path: c.path,
  pathFields: pathFields(c.path),
  permissions: c.permissions,
  ...(c.kind === "write" && "confirmation" in c ? { confirmation: c.confirmation } : {}),
  ...(c.kind === "command" && !("tierByRequirementKind" in c) ? { tier: c.tier } : {}),
  ...(c.kind === "command" && "versioned" in c ? { versioned: c.versioned } : {}),
  ...(c.tier === 2 && "sensitive" in c ? { sensitive: c.sensitive } : {}),
});

const HEADER = `/**
 * Each operation's method, path, the input fields its path names, the permissions it needs, a
 * soft write's confirmation template, a command's tier where it is fixed, \`versioned\` on a
 * command sent against the version its caller saw, and \`sensitive\` on a tier 2 write an App
 * holds only when ticked by name (ADR 0014), with its reasons (wave 7, SA-11), as plain data with
 * no zod, for the browser. Written from the contracts by
 * \`pnpm --filter @ofrecord/schemas operations:write\` and held equal to them by operations.test.ts.
 * A client types an operation's input and output with \`InputOf\` and \`OutputOf\` of its
 * contract, which a bundler erases.
 */`;

/**
 * `pnpm --filter @ofrecord/schemas operations:write`: writes `operations.ts` from the contracts as
 * data, and Biome lays it out, as it lays out every other file.
 */
if (import.meta.main) {
  const file = fileURLToPath(new URL("./operations.ts", import.meta.url));
  const table = Object.fromEntries(contracts.map((c) => [c.name, operationOf(c)]));
  writeFileSync(
    file,
    `${HEADER}\nexport const operations = ${JSON.stringify(table, null, 2)} as const;\n\nexport type OperationName = keyof typeof operations;\n`,
  );
  execFileSync("pnpm", ["exec", "biome", "format", "--write", file], { stdio: "inherit" });
}
