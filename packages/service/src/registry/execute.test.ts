import { contract } from "@ofrecord/schemas";
import { rowId } from "@ofrecord/schemas/inputs";
import type { PermissionName } from "@ofrecord/schemas/lists";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { boundary } from "../drafts/boundary.ts";
import { isServiceError, notPermitted } from "../errors.ts";
import type { EffectivePermissions } from "../permissions.ts";
import { scopeOf } from "../scope.ts";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";
import { recorded } from "./context.ts";
import { implement, type Operation, type OperationContext } from "./definition.ts";
import { type Executor, execute } from "./execute.ts";
import { Registry } from "./index.ts";

const write = {
  group: "test",
  kind: "write",
  tier: 1,
  method: "POST",
  input: z.strictObject({ project_id: rowId }),
  output: z.strictObject({ ok: z.boolean() }),
  description: "A write the registry's own tests run.",
} as const;

/** A write declaring a permission its handler must decide, with a dry run the registry rehearses. */
const managed = contract({
  ...write,
  name: "test-managed",
  path: "/test/managed",
  dryRun: true,
  permissions: ["project.manage"],
});
/** A write on the caller's own rows, which declares no permission. */
const mine = contract({ ...write, name: "test-mine", path: "/test/mine", permissions: [] });
const command = contract({
  ...write,
  kind: "command",
  name: "test-command",
  path: "/test/command",
  permissions: [],
});

const marker = "registry-execute-test";
/** Writes one audit row the test can count, as any handler's write would. */
const wrote = async (ctx: OperationContext) => {
  await audit(ctx.tx, scopeOf(ctx), {
    kind: "command_refused",
    actorId: ctx.actor.id,
    channel: ctx.channel,
    detail: { marker },
  });
  return { ok: true };
};

const unchecked = implement(managed, { scope: "handler", handler: wrote });
const decided = implement(
  { ...managed, name: "test-decided", path: "/test/decided" },
  {
    scope: "handler",
    async handler(ctx, input) {
      if (!ctx.permissions.holds("project.manage", input.project_id)) throw notPermitted();
      return wrote(ctx);
    },
  },
);
const own = implement(mine, { scope: "own", handler: wrote });
const neverRun = implement(
  { ...mine, name: "test-never-run", path: "/test/never-run", input: z.looseObject({}) },
  {
    scope: "own",
    handler() {
      throw new Error("The handler ran.");
    },
  },
);

/** The kinds and scopes a contract allows its implementation, checked by the compiler. */
function scopeTypes() {
  // A read or a write names its scope.
  // @ts-expect-error scope is required for a write
  implement(managed, { handler: wrote });
  // A command names none: the engine checks it.
  // @ts-expect-error a command takes no scope
  implement(command, { scope: "handler", handler: wrote });
  // Only a contract that declares no permission acts on the caller's own rows.
  // @ts-expect-error own needs a contract that declares no permission
  implement(managed, { scope: "own", handler: wrote });
  // A write that declares no permission acts on the caller's rows or decides in its handler.
  // @ts-expect-error organization would check nothing
  implement(mine, { scope: "organization", handler: wrote });
  // @ts-expect-error project would check nothing
  implement(mine, { scope: "project", handler: wrote });
  // Widened, a contract falls on the safe side: its permissions may be any, so never own.
  const widened = mine as Omit<typeof mine, "permissions"> & {
    permissions: readonly PermissionName[];
  };
  // @ts-expect-error own needs permissions known to be none
  implement(widened, { scope: "own", handler: wrote });
  // A kind that may be a command or a write still names a scope.
  const either = command as Omit<typeof command, "kind"> & { kind: "command" | "write" };
  // @ts-expect-error scope is required unless the kind is known to be a command
  implement(either, { handler: wrote });
  return implement(mine, { scope: "own", handler: wrote });
}

describe("a contract's scope", () => {
  it("is named by a read or a write, absent from a command, and own only without a permission", () => {
    expect(scopeTypes().scope).toBe("own");
  });
});

describe("the recorded decisions", () => {
  const none: EffectivePermissions = {
    organization: new Set(),
    project: () => new Set(),
    require: () => {
      throw notPermitted();
    },
    requireOn: () => {
      throw notPermitted();
    },
    projectFilter: () => sql`false`,
    projects: () => ({}),
  };
  const me = "0190d4c8-0000-7000-8000-000000000001";

  it("records nothing when the caller is not the owner, and owns answers false", () => {
    const permissions = recorded(none, me);
    expect(permissions.owns("0190d4c8-0000-7000-8000-000000000002")).toBe(false);
    expect(permissions.decided).toBe(false);
    expect(permissions.owns(me)).toBe(true);
    expect(permissions.decided).toBe(true);
  });

  it("records a holding that answers no, which is a decision too", () => {
    for (const decide of [
      (p: ReturnType<typeof recorded>) => p.holds("project.manage", null),
      (p: ReturnType<typeof recorded>) => p.holds("project.manage", me),
      (p: ReturnType<typeof recorded>) => p.holdsAnywhere("project.manage"),
    ]) {
      const permissions = recorded(none, me);
      expect(decide(permissions)).toBe(false);
      expect(permissions.decided).toBe(true);
    }
  });
});

describe.skipIf(!hasDatabase())("the registry's check that a handler decided", () => {
  let h: Harness;
  let executor: Executor;
  beforeAll(async () => {
    h = await createHarness();
    const registry = new Registry([unchecked, decided, own, neverRun] as Operation[]);
    executor = { ...h.deps, registry, boundary };
  });
  afterAll(async () => {
    await h?.close();
  });

  const run = (name: string, person: Person, input: unknown, dryRun = false) =>
    execute(executor, name, h.caller(person, dryRun ? { dryRun } : {}), input);
  const written = () =>
    h.sql("admin", async (tx) =>
      Number(
        (
          await rows<{ n: string }>(
            tx,
            sql`SELECT count(*) AS n FROM audit_events WHERE detail->>'marker' = ${marker}`,
          )
        )[0]?.n,
      ),
    );
  const projectId = () => h.organization.projectId;

  it("refuses a handler-scoped write whose handler decided nothing, and stores nothing", async () => {
    const before = await written();
    await expect(run("test-managed", "requester", { project_id: projectId() })).rejects.toThrow(
      "test-managed ran no permission check.",
    );
    expect(await written()).toBe(before);
  });

  it("refuses the same write's dry run, which rehearses the handler", async () => {
    await expect(
      run("test-managed", "requester", { project_id: projectId() }, true),
    ).rejects.toThrow("test-managed ran no permission check.");
  });

  it("counts a decision a handler makes by holding, and keeps its answer", async () => {
    const before = await written();
    await expect(run("test-decided", "requester", { project_id: projectId() })).rejects.toSatisfy(
      (e) => isServiceError(e, "not_permitted"),
    );
    expect((await run("test-decided", "admin", { project_id: projectId() })).body).toEqual({
      ok: true,
    });
    expect(await written()).toBe(before + 1);
  });

  it("asks no decision of a write on the caller's own rows", async () => {
    const answer = await run("test-mine", "requester", { project_id: projectId() });
    expect(answer.status).toBe(200);
  });

  it("refuses a NUL in any text at its field before the operation runs", async () => {
    const nul = "Text cannot hold a null character.";
    for (const [input, path] of [
      [{ "a\u0000b": "x" }, "a\u0000b"],
      [{ form: { label: "x\u0000y" } }, "form.label"],
      [{ tags: ["ok", "a\u0000b"] }, "tags.1"],
    ] as const) {
      await expect(run("test-never-run", "requester", input)).rejects.toSatisfy(
        (e) =>
          isServiceError(e, "invalid") &&
          (e.details.issues as { path: PropertyKey[]; message: string }[]).some(
            (i) => i.path.join(".") === path && i.message === nul,
          ),
      );
    }
  });
});

/**
 * export-records answers an Organization's records of no Project to a caller who may export. Once
 * it declares `project.export` (wave 7) the check-ran guard covers it, and this path must decide
 * through a recorded call, `holdsAnywhere`, or it answers 500.
 */
describe.skipIf(!hasDatabase())("an organization-wide export under the guard", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("answers the file to an administrator exporting records of no project", async () => {
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Grant",
      plural_name: "Grants",
      slug: "grant",
    });
    await h.run("create-record", "admin", { object_id: object.id, values: {} });
    const answer = await h.run<{ delivery: string; count: number }>("export-records", "admin", {
      object_id: object.id,
    });
    expect(answer).toMatchObject({ delivery: "file", count: 1 });
  });
});
