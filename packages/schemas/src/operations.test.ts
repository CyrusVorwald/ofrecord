import { describe, expect, it } from "vitest";
import { contracts } from "./contracts/index.ts";
import { operations } from "./operations.ts";
import { pathFields } from "./registry.ts";

/**
 * `operations.ts` is the contracts' method, path, path fields, kind, permissions, and a soft
 * write's confirmation template (a command's is taken from its dry run) as plain data, so the browser reads them without zod (docs/client-architecture.md). It
 * is written from the contracts and held equal to them here; `pnpm --filter @ofrecord/schemas
 * operations:write` writes it again.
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
    kind: ${JSON.stringify(c.kind)},
    permissions: ${JSON.stringify(c.permissions).replaceAll(",", ", ")},${
      c.kind === "write" && "confirmation" in c
        ? `\n    confirmation:${wrapped(JSON.stringify(c.confirmation))},`
        : ""
    }
  },`,
  );
  return `/**
 * Each operation's method, path, the input fields its path names, kind, the permissions it needs,
 * and a soft write's confirmation template, as plain data with no zod, for the browser. Written
 * from the contracts by \`pnpm --filter @ofrecord/schemas operations:write\` and held equal to
 * them by operations.test.ts. A client types an operation's input and output with \`InputOf\` and
 * \`OutputOf\` of its contract, which a bundler erases.
 */
export const operations = {
${entries.join("\n")}
} as const;

export type OperationName = keyof typeof operations;
`;
}

describe("the operation table", () => {
  it("is the contracts' method, path, path fields, kind, permissions, and confirmation", async () => {
    await expect(render()).toMatchFileSnapshot("./operations.ts");
  });

  it("names the permissions each operation needs, so a client spells none", () => {
    expect(operations["start-case"].permissions).toEqual(["project.write"]);
    expect(operations.whoami.permissions).toEqual([]);
  });
});
