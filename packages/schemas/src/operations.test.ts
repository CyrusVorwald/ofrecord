import { describe, expect, it } from "vitest";
import { contracts } from "./contracts/index.ts";
import { pathFields } from "./registry.ts";

/**
 * `operations.ts` is the contracts' method, path, path fields, permissions, a soft write's
 * confirmation template (a command's is taken from its dry run), a command's tier where it
 * does not turn on the requirement's kind, and whether a tier 2 write is sensitive (2b), which an
 * administrator ticks by name for an App (ADR 0014), as plain data, so the browser reads them without zod
 * (docs/client-architecture.md). It is written from the contracts and held equal to them here;
 * `pnpm --filter @ofrecord/schemas operations:write` writes it again.
 */
const key = (name: string) => (/^[a-z]+$/.test(name) ? name : JSON.stringify(name));

/** A value after its key, on a line of its own where the two would pass 100 columns, as Biome lays it out. */
const wrapped = (value: string) =>
  value.length > 100 - "    confirmation: ,".length ? `\n      ${value}` : ` ${value}`;

function render(): string {
  const entries = contracts.map(
    (c) => `  ${key(c.name)}: {
    method: ${JSON.stringify(c.method)},
    path: ${JSON.stringify(c.path)},
    pathFields: ${JSON.stringify(pathFields(c.path)).replaceAll(",", ", ")},
    permissions: ${JSON.stringify(c.permissions).replaceAll(",", ", ")},${
      c.kind === "write" && "confirmation" in c
        ? `\n    confirmation:${wrapped(JSON.stringify(c.confirmation))},`
        : ""
    }${c.kind === "command" && !("tierByRequirementKind" in c) ? `\n    tier: ${c.tier},` : ""}${
      c.tier === 2 && "assistant" in c && c.assistant === "draft" ? "\n    sensitive: true," : ""
    }
  },`,
  );
  return `/**
 * Each operation's method, path, the input fields its path names, the permissions it needs, a
 * soft write's confirmation template, a command's tier where it is fixed, and \`sensitive\` on a
 * tier 2 write an App holds only when ticked by name (ADR 0014), as plain data with
 * no zod, for the browser. Written from the contracts by \`pnpm --filter @ofrecord/schemas
 * operations:write\` and held equal to them by operations.test.ts. A client types an operation's
 * input and output with \`InputOf\` and \`OutputOf\` of its contract, which a bundler erases.
 */
export const operations = {
${entries.join("\n")}
} as const;

export type OperationName = keyof typeof operations;
`;
}

describe("the operation table", () => {
  it("is the contracts' method, path, path fields, permissions, confirmation, tier, and sensitivity", async () => {
    await expect(render()).toMatchFileSnapshot("./operations.ts");
  });
});
