import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every deletion path in the service, and what a legal hold does to it (ADR 0018, section 8;
 * docs/security.md, Retention). A site is a statement that deletes rows, marks one deleted,
 * overwrites a row's words, or removes stored bytes. Each file's sites are counted, so a new one
 * fails here until it is classified: the material a hold covers goes only through the database's
 * owner functions and triggers, which ask the one hold check (`hold_ids_covering`); everything else
 * is said to be no such material, and why.
 */
type Verdict =
  /** The owner's function or trigger refuses it under a hold. */
  | "refused"
  /** The hold check passes the row over, and the rest goes on. */
  | "skipped"
  /** The earlier words are kept unread first, in `held_copies`. */
  | "kept"
  /** Not material a hold covers; the reason says why. */
  | "not material"
  /** Nothing is destroyed: the row or every earlier version stays. */
  | "nothing destroyed";

interface Path {
  sites: number;
  verdict: Verdict;
  why: string;
  /**
   * Where the verdict is proved, for the paths a hold reaches: a test file, from the repository's
   * root, and the titles of the tests or describe blocks in it that prove it.
   */
  proof?: { file: string; tests: string[] };
}

const register: Record<string, Path> = {
  "maintenance.ts": {
    sites: 4,
    verdict: "skipped",
    why: "The 30-day unsent purge: a held row is passed over by the trigger unsent_texts_hold_delete. The webhook delivery log (two) and expired tokens, links, and sessions are not material: ids and headers, never content, and what an event said stays in the change feed.",
    proof: {
      file: "packages/service/src/retention/holds.test.ts",
      tests: ["passes a held unsent text over in the maintenance purge, and purges the rest"],
    },
  },
  "unsent/index.ts": {
    sites: 4,
    verdict: "kept",
    why: "A writer clearing or rewriting unsent words, a started case clearing its intake form's words in the start's transaction, a saved version clearing its saver's editor draft in the save's (AU-11), and a made record clearing its maker's New record in the create's (OR-9): the trigger unsent_texts_hold_update keeps the earlier words of held ones.",
    proof: {
      file: "packages/db/src/holds.test.ts",
      tests: ["a held intake form", "a held New record (OR-9)", "a held editor's draft (AU-11)"],
    },
  },
  "meetings/case-meetings.ts": {
    sites: 1,
    verdict: "kept",
    why: "A writer saving Your notes over earlier ones: the trigger personal_notes_hold_guard keeps the earlier words of held notes, and refuses their delete.",
    proof: {
      file: "packages/service/src/retention/holds.test.ts",
      tests: ["keeps a held writer's notes' earlier words when a save removes most of them"],
    },
  },
  "context/store.ts": {
    sites: 1,
    verdict: "kept",
    why: "A connector's refresh, the Case mailbox's merge of a thread included: the trigger context_items_hold_update keeps the earlier words of a held item at every change.",
    proof: {
      file: "packages/service/src/retention/holds.test.ts",
      tests: ["keeps a held context item's words when the Case mailbox's merge changes them"],
    },
  },
  "comments/index.ts": {
    sites: 1,
    verdict: "nothing destroyed",
    why: "A Comment's delete marks it; every body it had stays in comment_versions.",
  },
  "webhooks/operations.ts": {
    sites: 1,
    verdict: "not material",
    why: "A webhook's delete marks a subscription, not content.",
  },
  "apps/uninstall.ts": {
    sites: 1,
    verdict: "not material",
    why: "Uninstalling an App marks its webhooks deleted, not content.",
  },
  "records/display-name.ts": {
    sites: 1,
    verdict: "not material",
    why: "A Case's title is derived from its Record's name, which history keeps.",
  },
  "organization/audit-watch.ts": {
    sites: 1,
    verdict: "not material",
    why: "Turning a Project's audit watch off deletes a setting.",
  },
  "permissions/operations.ts": {
    sites: 1,
    verdict: "not material",
    why: "Clearing a permission mode deletes a setting.",
  },
  "registry/idempotency.ts": {
    sites: 2,
    verdict: "not material",
    why: "A request's in-flight key, never content.",
  },
  "jobs/queue.ts": { sites: 1, verdict: "not material", why: "Finished jobs." },
  "jobs/worker.ts": { sites: 1, verdict: "not material", why: "Expired request keys." },
  "imports/purge.ts": {
    sites: 2,
    verdict: "not material",
    why: "An import draft untouched for 30 days, or one its importer discarded a day ago: a copy of a file nothing was written from; the records an applied import wrote keep their own retention and holds (wave 7, OR-7; records-lists part 4).",
  },
  "views/preferences.ts": { sites: 1, verdict: "not material", why: "A reader's display." },
  "views/index.ts": { sites: 1, verdict: "not material", why: "A View's definition." },
  "organization/join.ts": {
    sites: 1,
    verdict: "not material",
    why: "A domain people join by, removed by an administrator: who may join, never a record (owner, 22 October).",
  },
  "views/audit-views.ts": {
    sites: 1,
    verdict: "not material",
    why: "A saved view of the audit log: its filters, never the log (owner, 22 October).",
  },
  "views/tabs.ts": { sites: 3, verdict: "not material", why: "Pinned Views." },
  "views/follows.ts": { sites: 2, verdict: "not material", why: "Favourites and subscriptions." },
  "documents/files.ts": {
    sites: 5,
    verdict: "not material",
    why: "Bytes never confirmed as a File (an abandoned upload, or a capped put that failed), or a duplicate of bytes another File keeps.",
  },
  "context/attachments.ts": {
    sites: 1,
    verdict: "not material",
    why: "A duplicate of kept bytes; bytes nothing kept are removed with the abandoned uploads.",
  },
  "pages/freeze.ts": {
    sites: 1,
    verdict: "not material",
    why: "Bytes stored by a Freeze that rolled back; revisions are append-only.",
  },
  "audit-package/stored.ts": {
    sites: 1,
    verdict: "not material",
    why: "Bytes stored by a package that rolled back.",
  },
  "exports/assemble.ts": {
    sites: 1,
    verdict: "not material",
    why: "An export's file 7 days after it is ready, deleted before the row says so: a copy, whose records stay where retention and legal holds keep them.",
  },
  "email/add-evidence.ts": {
    sites: 1,
    verdict: "not material",
    why: "Bytes stored by an emailed upload that rolled back.",
  },
  "email/staged.ts": {
    sites: 2,
    verdict: "not material",
    why: "Bytes an emailed page staged and the post did not add, or whose read back failed: never confirmed as a File.",
  },
  "email/submit.ts": {
    sites: 1,
    verdict: "not material",
    why: "Bytes stored by an emailed page's files whose submit rolled back (wave 7).",
  },
  "inbox/remind-me.ts": {
    sites: 2,
    verdict: "not material",
    why: "A person's own reminder about a case, removed when they cancel it or when it comes: personal state, never a record of the case.",
  },
  "retention/disposal.ts": {
    sites: 2,
    verdict: "skipped",
    why: "The disposal job calls dispose_transcript and dispose_deleted_notes, which remove nothing a hold covers.",
    proof: { file: "packages/service/src/retention/holds.test.ts", tests: ["the disposal job"] },
  },
};

/** What counts as a site: deleting rows or bytes, marking deleted, or overwriting words. */
const SITE =
  /DELETE FROM|storage\.delete\(|deleted_at = |SET (body|content|text|title) ?=|dispose_(transcript|deleted_notes)\(/g;

/** The titles of the tests and describe blocks in `source`, in double quotes as Biome writes them. */
const titlesIn = (source: string) =>
  new Set(
    [...source.matchAll(/\b(?:it|describe)\(\s*("(?:[^"\\]|\\.)*")/g)].map(
      ([, quoted]) => JSON.parse(quoted as string) as string,
    ),
  );

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "testing" ? [] : sources(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });
}

describe("every deletion path, classified (ADR 0018, section 8)", () => {
  const root = join(import.meta.dirname, "..");
  const found = Object.fromEntries(
    sources(root).flatMap((path) => {
      const n = readFileSync(path, "utf8").match(SITE)?.length ?? 0;
      return n ? [[relative(root, path), n]] : [];
    }),
  );

  it("names each file that deletes, with as many sites as it has", () => {
    expect(found).toEqual(
      Object.fromEntries(Object.entries(register).map(([f, p]) => [f, p.sites])),
    );
  });

  it("proves each path a hold reaches", () => {
    const reached = Object.values(register).filter(
      (p) => p.verdict !== "not material" && p.verdict !== "nothing destroyed",
    );
    expect(reached.filter((p) => !p.proof)).toEqual([]);
  });

  it("names, as each proof, tests that exist under those titles", () => {
    const repo = join(root, "../../..");
    const missing = Object.values(register).flatMap(({ proof }) => {
      if (!proof) return [];
      const titles = titlesIn(readFileSync(join(repo, proof.file), "utf8"));
      return proof.tests
        .filter((title) => !titles.has(title))
        .map((title) => `${proof.file}: ${title}`);
    });
    expect(missing).toEqual([]);
  });
});
