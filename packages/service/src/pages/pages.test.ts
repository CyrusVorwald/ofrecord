import { uuidv7 } from "@ofrecord/db/ids";
import { revisionPreimage } from "@ofrecord/engine";
import {
  type CitedByRow,
  type PageDetail,
  type PageDoc,
  type PageRevision,
  type PageRevisionRow,
  pageKindNames,
  type ReferenceAttrs,
  renderPageText,
  writeCitation,
} from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordContext } from "../context/store.ts";
import { isServiceError } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { appendSegments } from "../meetings/segments.ts";
import type { Tx } from "../session/index.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  type Person,
  refusedWith,
} from "../testing/harness.ts";
import { citedBy } from "./references.ts";
import { caseTargets, resolveTargets } from "./targets.ts";

const web = { channel: "web" as const };
const POLICY_TEXT = "Two written quotes are required above 10000. A sole source needs a reason.";

const para = (
  id: string,
  ...content: NonNullable<PageDoc["content"][number]["content"]>
): PageDoc["content"][number] =>
  ({ type: "paragraph", attrs: { id }, content }) as PageDoc["content"][number];
const text = (t: string) => ({ type: "text" as const, text: t });
const doc = (...content: PageDoc["content"]): PageDoc => ({ type: "doc", content });

describe.skipIf(!hasDatabase())("pages", () => {
  let h: Harness;
  let policyVersionId: string;
  beforeAll(async () => {
    h = await createHarness();
    const policy = await h.run<{ id: string }>("create-policy", "admin", {
      name: "Procurement policy",
      slug: "procurement",
      project_id: h.organization.projectId,
    });
    const version = await h.run<{ id: string }>("save-policy-version", "admin", {
      policy_id: policy.id,
      text: POLICY_TEXT,
      effective_from: "2024-01-01",
    });
    policyVersionId = version.id;
  });
  afterAll(async () => {
    await h?.close();
  });

  const quoteOf = (over: Partial<ReferenceAttrs> = {}): ReferenceAttrs => ({
    id: uuidv7(),
    target_kind: "policy_version",
    target_id: policyVersionId,
    target_version: 1,
    target_block_id: null,
    target_start: 0,
    target_end: 18,
    quote: "Two written quotes",
    label: "Procurement policy, version 1",
    ...over,
  });

  async function newCase() {
    const c = await h.submittedPurchase();
    return { project_id: c.project_id, case_id: c.id };
  }

  async function newPage(by: Person = "requester", content?: PageDoc) {
    const at = await newCase();
    const page = await h.run<PageDetail>("create-page", by, {
      ...at,
      kind: "determination",
      title: "Risk determination",
      ...(content ? { content } : {}),
    });
    return { at, page, onPage: { ...at, page_id: page.id } };
  }

  /** The plan of each statement `read` runs as the reviewer, explained as it ran. */
  const plansOf = (read: (tx: Tx) => Promise<unknown>) =>
    h.inContext("reviewer", async (ctx) => {
      const ran: SQL[] = [];
      const tx = new Proxy(ctx.tx, {
        get: (target, property, receiver) =>
          property === "execute"
            ? (query: SQL) => {
                ran.push(query);
                return target.execute(query);
              }
            : Reflect.get(target, property, receiver),
      });
      await read(tx);
      const out: string[] = [];
      for (const query of ran)
        out.push(JSON.stringify((await ctx.tx.execute(sql`EXPLAIN (FORMAT JSON) ${query}`)).rows));
      return out;
    });

  const save = (by: Person, onPage: Record<string, string>, base: string, content: PageDoc) =>
    h.run<PageDetail>("save-page-revision", by, { ...onPage, base_revision_id: base, content });

  it("starts a page as its first revision, its writer the one who started it", async () => {
    const { page, at } = await newPage("requester", doc(para("a", text("Budget is short."))));
    const listed = await h.run<{ items: { id: string; title: string }[] }>(
      "list-pages",
      "reviewer",
      at,
    );
    expect(listed.items.map((p) => [p.id, p.title])).toEqual([[page.id, "Risk determination"]]);
    expect(page).toMatchObject({
      kind: "determination",
      title: "Risk determination",
      head_number: 1,
      writer_actor_id: h.people.requester.id,
      frozen_version_number: null,
    });
    expect(page.head?.previous_hash).toBe("");
    expect(page.head?.spans).toEqual([
      { block_id: "a", start: 0, end: 16, by: "person", actor_id: h.people.requester.id },
    ]);
    expect(page.head?.changes.map((c) => [c.block_id, c.change])).toEqual([["a", "added"]]);
  });

  it("keeps every revision in a chain whose hashes verify, and credits each part to its writer", async () => {
    const { page, onPage } = await newPage("requester", doc(para("a", text("one quote short"))));
    await h.clock.advance(11 * 60_000);
    const second = await save(
      "reviewer",
      onPage,
      page.head?.id ?? "",
      doc(para("a", text("one second quote short"))),
    );
    expect(second.head?.spans.map((s) => [s.start, s.end, s.actor_id])).toEqual([
      [0, 4, h.people.requester.id],
      [4, 11, h.people.reviewer.id],
      [11, 22, h.people.requester.id],
    ]);
    const list = await h.run<{ items: PageRevisionRow[] }>("list-page-revisions", "admin", onPage);
    expect(list.items.map((r) => r.number)).toEqual([2, 1]);
    const [two, one] = await Promise.all(
      list.items.map((r) =>
        h.run<PageRevision>("get-page-revision", "admin", { ...onPage, revision_id: r.id }),
      ),
    );
    for (const r of [one, two]) {
      if (!r) throw new Error("missing revision");
      expect(r.text_hash).toBe(sha256Hex(renderPageText(r.content)));
      expect(r.hash).toBe(sha256Hex(revisionPreimage(r.previous_hash, r.text_hash, r.spans)));
    }
    expect(two?.previous_hash).toBe(one?.hash);
    expect(two?.changes.map((c) => [c.block_id, c.change])).toEqual([["a", "changed"]]);
    // The chain cannot be rewritten: no one may change a revision.
    await expect(
      h.sql("admin", (tx) =>
        tx.execute(sql`UPDATE page_revisions SET hash = previous_hash WHERE id = ${one?.id}`),
      ),
    ).rejects.toThrow();
  });

  it("refuses a save from a base that is no longer the head, and saves nothing for unchanged text", async () => {
    const { page, onPage } = await newPage();
    const first = page.head?.id ?? "";
    const next = await save("requester", onPage, first, doc(para("a", text("Changed"))));
    const stale = await failure(save("requester", onPage, first, doc(para("a", text("Other")))));
    expect(stale.code).toBe("conflict");
    const same = await save(
      "requester",
      onPage,
      next.head?.id ?? "",
      doc(para("a", text("Changed"))),
    );
    expect(same.head_number).toBe(2);
  });

  it("merges a change put back from an earlier revision onto the head block by block, keeping the other writer's blocks (E-7)", async () => {
    const { page, onPage } = await newPage(
      "requester",
      doc(para("a", text("Mine to change.")), para("b", text("Theirs to change."))),
    );
    const base = page.head?.id ?? "";
    // Another person saves on b once the requester's place as writer has lapsed.
    await h.clock.advance(11 * 60_000);
    await save(
      "reviewer",
      onPage,
      base,
      doc(para("a", text("Mine to change.")), para("b", text("Theirs, changed."))),
    );
    await h.clock.advance(11 * 60_000);
    const merged = await h.run<PageDetail>("save-page-revision", "requester", {
      ...onPage,
      base_revision_id: base,
      content: doc(para("a", text("Mine, changed.")), para("b", text("Theirs to change."))),
      merge: true,
    });
    expect(merged.head?.content).toEqual(
      doc(para("a", text("Mine, changed.")), para("b", text("Theirs, changed."))),
    );
    expect(merged.head?.base_revision_id).toBe(base);
    // The reader is credited with the blocks the merge took from them, the other writer keeps theirs.
    const who = (block: string) =>
      merged.head?.spans
        .filter((x) => x.block_id === block)
        .map((x) => [x.start, x.end, x.actor_id]);
    const [requester, reviewer] = [h.people.requester.id, h.people.reviewer.id];
    expect(who("a")).toEqual([[0, 14, requester]]);
    expect(who("b")).toEqual([
      [0, 6, requester],
      [6, 15, reviewer],
      [15, 16, requester],
    ]);
  });

  it("refuses a change put back where both changed one block, page-merge-conflict, saving nothing (E-7)", async () => {
    const { page, onPage } = await newPage("requester", doc(para("a", text("One."))));
    const base = page.head?.id ?? "";
    const theirs = await save("requester", onPage, base, doc(para("a", text("One, theirs."))));
    await expect(
      h.run("save-page-revision", "requester", {
        ...onPage,
        base_revision_id: base,
        content: doc(para("a", text("One, mine."))),
        merge: true,
      }),
    ).rejects.toSatisfy(refusedWith("page-merge-conflict"));
    const now = await h.run<PageDetail>("get-page", "requester", onPage);
    expect(now.head?.id).toBe(theirs.head?.id);
  });

  it("holds one writer's place, refuses everyone else while it holds, and lets it lapse after ten minutes", async () => {
    const { page, onPage } = await newPage("requester");
    const head = page.head?.id ?? "";
    const held = await failure(save("reviewer", onPage, head, doc(para("a", text("Mine")))));
    expect(held).toSatisfy(refusedWith("page-writer-held"));
    expect(held.message).toBe(
      `${h.people.requester.displayName} is editing this page. Suggest your change instead.`,
    );
    await expect(h.run("take-page-writer", "reviewer", onPage)).rejects.toSatisfy(
      refusedWith("page-writer-held"),
    );
    // Freezing and restoring write the page too, so they wait for the writer as a save does.
    await expect(
      h.run("freeze-page", "reviewer", {
        ...onPage,
        revision_id: head,
        text_hash: sha256Hex(renderPageText((page.head as PageRevision).content)),
      }),
    ).rejects.toSatisfy(refusedWith("page-writer-held"));
    await expect(
      h.run("restore-page-revision", "reviewer", {
        ...onPage,
        revision_id: head,
        base_revision_id: head,
      }),
    ).rejects.toSatisfy(refusedWith("page-writer-held"));
    await h.clock.advance(9 * 60_000);
    // A save keeps the place for ten minutes more.
    await save("requester", onPage, head, doc(para("a", text("Still mine"))));
    await h.clock.advance(9 * 60_000);
    await expect(h.run("take-page-writer", "reviewer", onPage)).rejects.toSatisfy(
      refusedWith("page-writer-held"),
    );
    await h.clock.advance(2 * 60_000);
    const taken = await h.run<PageDetail>("take-page-writer", "reviewer", onPage);
    expect(taken.writer_actor_id).toBe(h.people.reviewer.id);
  });

  it("lets exactly one of two writers racing one page through, and the other learns why (race)", async () => {
    const { page, onPage } = await newPage("requester");
    await h.clock.advance(11 * 60_000);
    const head = page.head?.id ?? "";
    // Two people take a free place at once: one holds it.
    const takes = await Promise.allSettled(
      (["requester", "reviewer"] as const).map((p) =>
        h.run<PageDetail>("take-page-writer", p, onPage),
      ),
    );
    expect(takes.filter((t) => t.status === "fulfilled")).toHaveLength(1);
    const lost = takes.find((t) => t.status === "rejected");
    expect(lost?.status === "rejected" && refusedWith("page-writer-held")(lost.reason)).toBe(true);
    const writer = takes.find(
      (t) => t.status === "fulfilled",
    ) as PromiseFulfilledResult<PageDetail>;
    const who = writer.value.writer_actor_id === h.people.requester.id ? "requester" : "reviewer";
    // The writer's two tabs save from one base at once: one revision, the other told to read again.
    const saves = await Promise.allSettled(
      ["Left tab", "Right tab"].map((t) => save(who, onPage, head, doc(para("a", text(t))))),
    );
    expect(saves.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    const refused = saves.find((s) => s.status === "rejected");
    expect(refused?.status === "rejected" && isServiceError(refused.reason, "conflict")).toBe(true);
    const revisions = await h.run<{ items: PageRevisionRow[] }>(
      "list-page-revisions",
      "admin",
      onPage,
    );
    expect(revisions.items.map((r) => r.number)).toEqual([2, 1]);
  });

  describe("suggestions", () => {
    it("makes a Draft for the writer, which sent becomes a revision crediting the head's, the suggester's, and the writer's amendment each to its own hand", async () => {
      const { page, onPage } = await newPage(
        "requester",
        doc(para("a", text("One")), para("b", text("Two"))),
      );
      const base = page.head?.id ?? "";
      const made = await h.run<{ draft_id: string; writer_actor_id: string }>(
        "suggest-page-edit",
        "reviewer",
        {
          ...onPage,
          base_revision_id: base,
          content: doc(para("a", text("One, suggested")), para("b", text("Two"))),
        },
      );
      expect(made.writer_actor_id).toBe(h.people.requester.id);
      // The suggester reads no Draft of theirs; the writer reads it on the page.
      const theirs = await h.run<PageDetail>("get-page", "requester", onPage);
      expect(theirs.suggestions.map((s) => [s.draft_id, s.suggested_by_actor_id])).toEqual([
        [made.draft_id, h.people.reviewer.id],
      ]);
      expect((await h.run<PageDetail>("get-page", "reviewer", onPage)).suggestions).toEqual([]);
      // The writer saves on meanwhile; sending merges the suggestion onto the newer head.
      const moved = await save(
        "requester",
        onPage,
        base,
        doc(para("a", text("One")), para("b", text("Two, by the writer"))),
      );
      const draft = await h.run<{ input: Record<string, unknown>; base_version: number | null }>(
        "get-draft",
        "requester",
        { draft_id: made.draft_id },
        web,
      );
      // The writer amends the suggestion before sending it.
      const amended = {
        ...draft.input,
        content: doc(para("a", text("One, suggested and checked")), para("b", text("Two"))),
      };
      await h.run("update-draft", "requester", { draft_id: made.draft_id, input: amended }, web);
      await h.run(
        "send-draft",
        "requester",
        { draft_id: made.draft_id, input: amended, base_version: draft.base_version },
        web,
      );
      const sent = await h.run<PageDetail>("get-page", "requester", onPage);
      expect(sent.head_number).toBe((moved.head_number ?? 0) + 1);
      expect(sent.head?.draft_id).toBe(made.draft_id);
      expect(sent.head?.content).toEqual(
        doc(para("a", text("One, suggested and checked")), para("b", text("Two, by the writer"))),
      );
      const who = (block: string) =>
        sent.head?.spans
          .filter((x) => x.block_id === block)
          .map((x) => [x.start, x.end, x.actor_id]);
      const [requester, reviewer] = [h.people.requester.id, h.people.reviewer.id];
      expect(who("a")).toEqual([
        [0, 3, requester],
        [3, 14, reviewer],
        [14, 26, requester],
      ]);
      expect(who("b")).toEqual([[0, 18, requester]]);
      expect(sent.suggestions).toEqual([]);
    });

    it("credits page text an MCP client drafted to the assistant, never to the Member who sent it", async () => {
      const { page, onPage } = await newPage("requester", doc(para("a", text("One"))));
      const held = await h.runFull<{ draft: { id: string } }>(
        "save-page-revision",
        "requester",
        {
          ...onPage,
          base_revision_id: page.head?.id ?? "",
          content: doc(para("a", text("One, from a client"))),
        },
        { channel: "mcp:claude-code" },
      );
      expect(held.status).toBe(202);
      const draft = await h.run<{ input: Record<string, unknown>; base_version: number | null }>(
        "get-draft",
        "requester",
        { draft_id: held.body.draft.id },
        web,
      );
      await h.run(
        "send-draft",
        "requester",
        { draft_id: held.body.draft.id, input: draft.input, base_version: draft.base_version },
        web,
      );
      const sent = await h.run<PageDetail>("get-page", "requester", onPage);
      expect(sent.head?.spans.map((s) => [s.start, s.end, s.by])).toEqual([
        [0, 3, "person"],
        [3, 18, "assistant"],
      ]);
    });

    it("refuses a suggestion with no writer to send it, and a sent one that collides with the writer's change", async () => {
      const { page, onPage } = await newPage("requester", doc(para("a", text("One"))));
      const base = page.head?.id ?? "";
      const made = await h.run<{ draft_id: string }>("suggest-page-edit", "reviewer", {
        ...onPage,
        base_revision_id: base,
        content: doc(para("a", text("One, suggested"))),
      });
      await save("requester", onPage, base, doc(para("a", text("One, written"))));
      const draft = await h.run<{ input: Record<string, unknown>; base_version: number | null }>(
        "get-draft",
        "requester",
        { draft_id: made.draft_id },
        web,
      );
      await expect(
        h.run(
          "send-draft",
          "requester",
          { draft_id: made.draft_id, input: draft.input, base_version: draft.base_version },
          web,
        ),
      ).rejects.toSatisfy(refusedWith("page-merge-conflict"));
      await h.clock.advance(11 * 60_000);
      await expect(
        h.run("suggest-page-edit", "reviewer", {
          ...onPage,
          base_revision_id: base,
          content: doc(para("a", text("x"))),
        }),
      ).rejects.toSatisfy(refusedWith("page-no-writer"));
    });
  });

  describe("references, Cited by, and Freeze", () => {
    it("writes a page's references with its revision, and lists the citing sentence under Cited by", async () => {
      const reference = quoteOf();
      const { onPage } = await newPage(
        "requester",
        doc(
          para(
            "a",
            text("The vendor gave one quote, short of "),
            { type: "reference", attrs: reference },
            text(". Ask again."),
          ),
        ),
      );
      const cited = await h.run<{ items: CitedByRow[]; total: number | null }>(
        "list-cited-by",
        "reviewer",
        {
          target_kind: "policy_version",
          target_id: policyVersionId,
        },
      );
      const mine = cited.items.find((c) => c.page_id === onPage.page_id);
      expect(mine).toMatchObject({
        source_kind: "page_revision",
        page_title: "Risk determination",
        target_version: 1,
        target_start: 0,
        target_end: 18,
        sentence: "The vendor gave one quote, short of Procurement policy, version 1.",
      });
      // A later revision replaces the page's citation; Cited by counts the page once.
      const page = await h.run<PageDetail>("get-page", "requester", onPage);
      await save(
        "requester",
        onPage,
        page.head?.id ?? "",
        doc(para("a", { type: "reference", attrs: reference }, text(" applies."))),
      );
      const again = await h.run<{ items: CitedByRow[]; total: number | null }>(
        "list-cited-by",
        "reviewer",
        {
          target_kind: "policy_version",
          target_id: policyVersionId,
        },
      );
      expect(
        again.items.filter((c) => c.page_id === onPage.page_id).map((c) => c.sentence),
      ).toEqual(["Procurement policy, version 1 applies."]);
      expect(again.total).toBe(cited.total);
    });

    it("refuses to cite what the writer cannot read, and shows a reader who cannot read it only that the source is unavailable", async () => {
      // A document the admin uploaded and added to no case: only they read it.
      const hidden = await h.seedDocument({
        name: "Board memo",
        typeSlug: "quote",
        projectId: h.organization.projectId,
        by: "admin",
      });
      const versionId = hidden.versionIds[0] as string;
      const secret = quoteOf({
        target_kind: "document_version",
        target_id: versionId,
        target_start: null,
        target_end: null,
        quote: null,
        label: "Board memo, version 1",
      });
      const { page, onPage } = await newPage("requester");
      await expect(
        save(
          "requester",
          onPage,
          page.head?.id ?? "",
          doc(para("a", { type: "reference", attrs: secret })),
        ),
      ).rejects.toSatisfy((e: unknown) => isServiceError(e, "invalid"));
      await h.clock.advance(11 * 60_000);
      const written = await save(
        "admin",
        onPage,
        page.head?.id ?? "",
        doc(para("a", text("See "), { type: "reference", attrs: secret })),
      );
      const read = await h.run<PageDetail>("get-page", "requester", onPage);
      const node = read.head?.content.content[0]?.content?.[1];
      expect(node).toEqual({
        type: "reference",
        attrs: { ...secret, label: "Source unavailable", quote: null, unavailable: true },
      });
      // Their save keeps the citation they could not read, as it was.
      await h.clock.advance(11 * 60_000);
      const kept = await save("requester", onPage, written.head?.id ?? "", {
        type: "doc",
        content: [...(read.head?.content.content ?? []), para("b", text("More."))],
      });
      const asAdmin = await h.run<PageDetail>("get-page", "admin", onPage);
      expect(asAdmin.head?.content.content[0]?.content?.[1]).toEqual({
        type: "reference",
        attrs: secret,
      });
      expect(kept.head_number).toBe(3);
      // Cited by the hidden version reads nothing to someone who cannot read it.
      const cited = await h.run<{ items: CitedByRow[]; total: number | null }>(
        "list-cited-by",
        "requester",
        {
          target_kind: "document_version",
          target_id: versionId,
        },
      );
      expect(cited).toEqual({ items: [], next_cursor: null, total: 0 });
    });

    it("freezes a page only when every quote equals what it cites, into a Version that becomes Evidence", async () => {
      const wrong = quoteOf({ quote: "Three written quotes" });
      const { page, onPage, at } = await newPage(
        "requester",
        doc(para("a", text("Short of "), { type: "reference", attrs: wrong })),
      );
      const head = page.head as PageRevision;
      const hashOf = (content: PageDoc) => sha256Hex(renderPageText(content));
      const refused = await failure(
        h.run("freeze-page", "requester", {
          ...onPage,
          revision_id: head.id,
          text_hash: hashOf(head.content),
        }),
      );
      expect(refused).toSatisfy(refusedWith("references-unresolved"));
      expect(refused.details.report).toMatchObject({
        blocking: true,
        findings: [
          { code: "quote-changed", level: "blocking", referenceIds: [wrong.id], blockIds: ["a"] },
        ],
      });
      const fixed = doc(
        para("a", text("Short of "), {
          type: "reference",
          attrs: { ...wrong, quote: "Two written quotes" },
        }),
      );
      const saved = await save("requester", onPage, head.id, fixed);
      const revision = saved.head?.id ?? "";
      // A hash of other text than the head's is refused: the client froze what it did not show.
      await expect(
        h.run("freeze-page", "requester", {
          ...onPage,
          revision_id: revision,
          text_hash: hashOf(head.content),
        }),
      ).rejects.toSatisfy((e: unknown) => isServiceError(e, "conflict"));
      const frozen = await h.run<{
        document_id: string;
        document_version_id: string;
        version_number: number;
        page: PageDetail;
      }>("freeze-page", "requester", {
        ...onPage,
        revision_id: revision,
        text_hash: hashOf(fixed),
      });
      expect(frozen.version_number).toBe(1);
      expect(frozen.page).toMatchObject({
        frozen_version_number: 1,
        frozen_revision_id: revision,
        document_id: frozen.document_id,
      });
      const version = await h.sql(
        "admin",
        async (tx) =>
          (
            await tx.execute(
              sql`SELECT v.source, v.source_item_id, v.source_version, v.status, r.content AS text, d.document_type_slug,
                         t.name AS document_type_name
                  FROM document_versions v JOIN documents d ON d.id = v.document_id
                  JOIN document_types t ON t.organization_id = d.organization_id AND t.slug = d.document_type_slug
                  JOIN renditions r ON r.document_version_id = v.id AND r.kind = 'text' WHERE v.id = ${frozen.document_version_id}`,
            )
          ).rows[0],
      );
      expect(version).toEqual({
        source: "authored",
        source_item_id: onPage.page_id,
        source_version: revision,
        status: "ready",
        text: renderPageText(fixed),
        document_type_slug: "determination",
        document_type_name: pageKindNames.determination,
      });
      // Freezing it again answers the same Version.
      const again = await h.run<{ document_version_id: string }>("freeze-page", "requester", {
        ...onPage,
        revision_id: revision,
        text_hash: hashOf(fixed),
      });
      expect(again.document_version_id).toBe(frozen.document_version_id);
      // Another reader of the case reads the frozen Version, and it is added as Evidence.
      await h.run("add-evidence", "requester", {
        ...at,
        kind: "document",
        document_version_id: frozen.document_version_id,
      });
      const detail = await h.run<{ evidence: { document_version_id: string | null }[] }>(
        "get-case",
        "reviewer",
        at,
      );
      expect(detail.evidence.map((e) => e.document_version_id)).toContain(
        frozen.document_version_id,
      );
    });

    it("restores an earlier revision as a new one, naming it", async () => {
      const { page, onPage } = await newPage("requester", doc(para("a", text("First"))));
      const first = page.head?.id ?? "";
      const second = await save("requester", onPage, first, doc(para("a", text("Second"))));
      const restored = await h.run<PageDetail>("restore-page-revision", "requester", {
        ...onPage,
        revision_id: first,
        base_revision_id: second.head?.id ?? "",
      });
      expect(restored.head).toMatchObject({
        number: 3,
        restored_from_revision_id: first,
        restored_from_number: 1,
      });
      expect(restored.head?.content).toEqual(doc(para("a", text("First"))));
    });

    it("writes a comment's and a reason's citations with them, and refuses one the writer cannot read", async () => {
      const at = await newCase();
      const target = {
        target_kind: "policy_version" as const,
        target_id: policyVersionId,
        target_version: 1,
        target_block_id: null,
        target_start: 0,
        target_end: 18,
      };
      const comment = await h.run<{ id: string }>("create-comment", "reviewer", {
        id: uuidv7(),
        case_id: at.case_id,
        body: `Two quotes are needed. ${writeCitation("Procurement policy, version 1", target)} says so.`,
      });
      await h.decide("reviewer", at.case_id, "budget", "Approve", {
        rationale: `Within budget, as ${writeCitation("Procurement policy, version 1", target)} asks.`,
      });
      const cited = await h.run<{ items: CitedByRow[] }>("list-cited-by", "reviewer", {
        target_kind: "policy_version",
        target_id: policyVersionId,
      });
      expect(cited.items.find((c) => c.comment_id === comment.id)?.sentence).toBe(
        "Procurement policy, version 1 says so.",
      );
      expect(
        cited.items.find((c) => c.source_kind === "case_history" && c.case_id === at.case_id)
          ?.sentence,
      ).toBe("Within budget, as Procurement policy, version 1 asks.");
      const hidden = await h.seedDocument({
        name: "Private",
        typeSlug: "quote",
        projectId: h.organization.projectId,
        by: "admin",
      });
      await expect(
        h.run("create-comment", "requester", {
          id: uuidv7(),
          case_id: at.case_id,
          body: writeCitation("Private", {
            ...target,
            target_kind: "document_version",
            target_id: hidden.versionIds[0] as string,
            target_start: null,
            target_end: null,
          }),
        }),
      ).rejects.toSatisfy((e: unknown) => isServiceError(e, "invalid"));
      // A cite link the comment shows as code is no citation: nothing to refuse, nothing cited.
      const private_ = writeCitation("Private", {
        ...target,
        target_kind: "document_version",
        target_id: hidden.versionIds[0] as string,
        target_start: null,
        target_end: null,
      });
      await h.run("create-comment", "requester", {
        id: uuidv7(),
        case_id: at.case_id,
        body: `Written as \`${private_}\` in the template.`,
      });
      // A citation drawn in a form the record cannot hold is refused, so none skips the read check.
      const href = private_.slice(private_.indexOf("](") + 2, -1);
      for (const body of [
        `[two\nlines](${href})`,
        `[a](${href} "title")`,
        `[a](<${href}>)`,
        `[${"a".repeat(501)}](${href})`,
      ])
        await expect(
          h.run("create-comment", "requester", { id: uuidv7(), case_id: at.case_id, body }),
          body.slice(0, 30),
        ).rejects.toSatisfy((e: unknown) => isServiceError(e, "invalid"));
    });

    it("lists a Comment's citation from its newest body alone, counts it once, and drops it once the comment is deleted", async () => {
      const at = await newCase();
      const policy = await h.run<{ id: string }>("create-policy", "admin", {
        name: "Travel policy",
        slug: `travel-${uuidv7()}`,
        project_id: h.organization.projectId,
      });
      const version = await h.run<{ id: string }>("save-policy-version", "admin", {
        policy_id: policy.id,
        text: "Book economy fares.",
        effective_from: "2024-01-01",
      });
      const cite = writeCitation("Travel policy, version 1", {
        target_kind: "policy_version",
        target_id: version.id,
        target_version: 1,
        target_block_id: null,
        target_start: 0,
        target_end: 12,
      });
      const comment = await h.run<{ id: string }>("create-comment", "reviewer", {
        id: uuidv7(),
        case_id: at.case_id,
        body: `First. ${cite} applies.`,
      });
      await h.run("update-comment", "reviewer", {
        comment_id: comment.id,
        body: `Second. ${cite} still applies.`,
      });
      const citing = () =>
        h.run<{ items: CitedByRow[]; total: number | null }>("list-cited-by", "reviewer", {
          target_kind: "policy_version",
          target_id: version.id,
        });
      const listed = await citing();
      expect(listed.total).toBe(1);
      expect(listed.items.map((c) => [c.comment_id, c.sentence])).toEqual([
        [comment.id, "Travel policy, version 1 still applies."],
      ]);
      await h.run("delete-comment", "reviewer", { comment_id: comment.id });
      expect(await citing()).toMatchObject({ items: [], total: 0 });
    });

    it("reads Cited by without working out every comment's newest version", async () => {
      // Each statement citedBy runs, explained as it ran: no Unique over every comment's versions.
      const plans = await plansOf((tx) =>
        citedBy(tx, { target_kind: "policy_version", target_id: policyVersionId, limit: 10 }),
      );
      expect(plans).toHaveLength(2);
      for (const plan of plans) expect(plan).not.toMatch(/"Unique"|"Subplan Name":"hashed/);
    });

    it("finds unlinked mentions of what the reader may read, whole names only, outside linked spans", async () => {
      const at = await newCase();
      const party = await h.run<{ id: string }>("create-record", "admin", {
        object_id: h.organization.partyObjectId,
        values: { name: "Ferncliff Housing" },
      });
      const number = (await h.run<{ case: { number: number } }>("get-case", "requester", at)).case
        .number;
      // A document only the admin reads is never offered.
      await h.seedDocument({
        name: "Board memo",
        typeSlug: "quote",
        projectId: h.organization.projectId,
        by: "admin",
      });
      const text = `ferncliff housing asked; the procurement policy applies. See case ${number}. Board memo and Ferncliff Housingville.`;
      const found = await h.run<{
        items: {
          block_id: string;
          start: number;
          end: number;
          text: string;
          target: { target_kind: string; target_id: string };
        }[];
      }>("find-unlinked-mentions", "requester", {
        ...at,
        blocks: [{ id: "b1", text, linked: [] }],
      });
      expect(found.items.map((m) => [m.text, m.target.target_kind])).toEqual([
        ["ferncliff housing", "record"],
        ["procurement policy", "policy_version"],
        [`case ${number}`, "case"],
      ]);
      expect(found.items[0]?.target.target_id).toBe(party.id);
      // A span already linked is never offered again.
      const linked = await h.run<{ items: unknown[] }>("find-unlinked-mentions", "requester", {
        ...at,
        blocks: [{ id: "b1", text, linked: [{ start: 0, end: 17 }] }],
      });
      expect(linked.items).toHaveLength(2);
    });

    it("offers the writer what they may cite on the case, with the text to quote from", async () => {
      const at = await newCase();
      const found = await h.run<{
        items: { target_kind: string; target_id: string; label: string; quotable: boolean }[];
      }>("list-reference-targets", "requester", { ...at, q: "procurement" });
      expect(found.items).toContainEqual(
        expect.objectContaining({
          target_kind: "policy_version",
          target_id: policyVersionId,
          quotable: true,
        }),
      );
      const one = await h.run<{ text: string | null }>("get-reference-target", "requester", {
        ...at,
        target_kind: "policy_version",
        target_id: policyVersionId,
      });
      expect(one.text).toBe(POLICY_TEXT);
      const evidence = await h.run<{ items: { target_kind: string }[] }>(
        "list-reference-targets",
        "requester",
        {
          ...at,
          kind: "document_version",
        },
      );
      expect(evidence.items.length).toBeGreaterThan(0);
    });

    it("cites a comment by its newest body, and not once deleted", async () => {
      const at = await newCase();
      const comment = await h.run<{ id: string }>("create-comment", "requester", {
        case_id: at.case_id,
        body: "The quote is late.",
      });
      await h.run("update-comment", "requester", {
        comment_id: comment.id,
        body: "The quote came in.",
      });
      const target = { ...at, target_kind: "comment", target_id: comment.id };
      const read = await h.run<{ text: string | null }>("get-reference-target", "reviewer", target);
      expect(read.text).toBe("The quote came in.");
      await h.run("delete-comment", "requester", { comment_id: comment.id });
      // Followed once it is gone, it is not found, as any read of a missing row is.
      await expect(h.run("get-reference-target", "reviewer", target)).rejects.toSatisfy(
        (e: unknown) => isServiceError(e, "not_found"),
      );
    });

    it("resolves a reference to a context item by its app and title, with its text", async () => {
      const at = await newCase();
      const [recorded] = await h.inContext("requester", (ctx) =>
        recordContext(
          ctx,
          {
            projectId: at.project_id,
            caseIds: [at.case_id],
            source: "teams",
            kinds: ["chat_thread"],
            connector: "fake",
            account: null,
            link: { by: "person" },
            visibility: "case",
          },
          [
            {
              kind: "chat_thread",
              externalId: `thread-${at.case_id}`,
              url: "https://teams.example/b",
              title: "Thread b",
              text: "The words of thread b.",
              author: { name: "Rowan Reviewer", address: null },
              occurredAt: new Date("2026-10-10T10:00:00Z"),
              outside: false,
            },
          ],
        ),
      );
      const id = recorded?.id as string;
      const found = await h.sql("reviewer", (tx) =>
        resolveTargets(tx, [{ target_kind: "context_item", target_id: id, target_block_id: null }]),
      );
      expect([...found.values()][0]).toMatchObject({
        label: "Microsoft Teams: Thread b",
        text: "The words of thread b.",
        caseId: at.case_id,
        editable: true,
      });
    });

    it("names where each citation opens, one link for every surface (landingHref)", async () => {
      const at = await newCase();
      const policy = await h.run<{ href: string | null }>("get-reference-target", "requester", {
        ...at,
        target_kind: "policy_version",
        target_id: policyVersionId,
      });
      // A Policy version belongs to no case, and still opens on its own page.
      expect(policy.href).toBe("/projects/purchasing/policies/procurement/versions/1");
      const comment = await h.run<{ id: string }>("create-comment", "requester", {
        case_id: at.case_id,
        body: "The quote is late.",
      });
      const said = await h.run<{ href: string | null }>("get-reference-target", "requester", {
        ...at,
        target_kind: "comment",
        target_id: comment.id,
      });
      expect(said.href).toBe(`/projects/purchasing/cases/${at.case_id}?tab=history`);
      // A reference on a page carries the same link in the copy its reader gets, never kept.
      const { page } = await newPage(
        "requester",
        doc(para("a", { type: "reference", attrs: quoteOf() })),
      );
      expect(JSON.stringify(page.head?.content)).toContain(`"href":"${policy.href}"`);
      const kept = await h.sql("requester", (tx) =>
        tx.execute(sql`SELECT content FROM page_revisions WHERE page_id = ${page.id}`),
      );
      expect(JSON.stringify(kept.rows[0])).not.toContain("href");
    });

    it("names a history entry by its Case", async () => {
      const at = await newCase();
      const { case: c } = await h.run<{ case: { number: number } }>("get-case", "requester", at);
      const history = await h.run<{ items: { id: string; sequence: number }[] }>(
        "get-case-history",
        "requester",
        at,
      );
      const entry = history.items[0];
      const named = await h.run<{ label: string }>("get-reference-target", "requester", {
        ...at,
        target_kind: "case_history",
        target_id: entry?.id,
      });
      expect(named.label).toBe(`History entry ${entry?.sequence} of Case ${c.number}`);
    });

    it("offers a meeting's transcript to cite on its case, never a gap where an attendee was left out", async () => {
      const at = await newCase();
      const meeting = await h.run<{
        id: string;
        attendees: { id: string; actor_id: string | null; name: string }[];
      }>("create-meeting", "requester", {
        ...at,
        title: "Risk review",
        starts_at: "2026-10-15T14:00:00Z",
        attendees: [{ actor_id: h.people.reviewer.id }],
      });
      const on = { project_id: at.project_id, meeting_id: meeting.id };
      await h.run("start-capture", "requester", on);
      const reviewer = meeting.attendees.find((a) => a.actor_id === h.people.reviewer.id);
      await h.run("record-consent", "requester", {
        ...on,
        kind: "speaker_excluded",
        attendee_id: reviewer?.id,
      });
      const cue = (startsMs: number, who: string, words: string) => ({
        startsMs,
        endsMs: startsMs + 1000,
        text: words,
        channel: null,
        speakerLabel: who,
        speakerSource: "platform" as const,
        model: { name: "teams", version: "webvtt" },
      });
      await h.inContext("requester", (ctx) =>
        appendSegments(
          ctx,
          { meetingId: meeting.id, projectId: at.project_id, adapter: "platform" },
          [
            cue(65_000, h.people.requester.displayName, "We take the lower quote."),
            cue(70_000, reviewer?.name ?? "", "Please leave me out."),
          ],
        ),
      );
      const segments = await h.run<{ items: { id: string; excluded: boolean }[] }>(
        "list-transcript-segments",
        "requester",
        on,
      );
      const said = segments.items.find((s) => !s.excluded)?.id as string;
      const gap = segments.items.find((s) => s.excluded)?.id as string;
      const offered = await h.run<{
        items: { target_kind: string; target_id: string; label: string; quotable: boolean }[];
      }>("list-reference-targets", "requester", { ...at, kind: "transcript_segment" });
      expect(offered.items).toEqual([
        expect.objectContaining({
          target_kind: "transcript_segment",
          target_id: said,
          label: "Risk review at 1:05",
          quotable: true,
        }),
      ]);
      const one = await h.run<{ text: string | null }>("get-reference-target", "requester", {
        ...at,
        target_kind: "transcript_segment",
        target_id: said,
      });
      expect(one.text).toBe("We take the lower quote.");
      await expect(
        h.run("get-reference-target", "requester", {
          ...at,
          target_kind: "transcript_segment",
          target_id: gap,
        }),
        // Followed, the gap is not found, as a target the reader may not read is.
      ).rejects.toSatisfy((e: unknown) => isServiceError(e, "not_found"));
      // A page quotes the segment's words; a citation of the gap is refused as unreadable.
      const segment = (id: string) =>
        quoteOf({
          target_kind: "transcript_segment",
          target_id: id,
          target_version: null,
          target_start: 0,
          target_end: 7,
          quote: "We take",
          label: "Risk review at 1:05",
        });
      const { page, onPage } = await newPage("requester");
      const head = page.head?.id ?? "";
      const cite = (id: string) =>
        save("requester", onPage, head, doc(para("a", { type: "reference", attrs: segment(id) })));
      await expect(cite(gap)).rejects.toSatisfy((e: unknown) => isServiceError(e, "invalid"));
      expect((await cite(said)).head_number).toBe(2);
    });

    it("offers a Case's other targets before its transcript lines, at most 50 in all, when a long meeting matches", async () => {
      const heading = doc({
        type: "heading",
        attrs: { id: "h", level: 2 },
        content: [text("Lower quote chosen")],
      } as PageDoc["content"][number]);
      const { page, onPage, at } = await newPage("requester", heading);
      await h.run("freeze-page", "requester", {
        ...onPage,
        revision_id: page.head?.id,
        text_hash: sha256Hex(renderPageText(heading)),
      });
      const meeting = await h.run<{ id: string }>("create-meeting", "requester", {
        ...at,
        title: "Vendor call",
        starts_at: "2026-10-15T14:00:00Z",
        attendees: [],
      });
      const on = { project_id: at.project_id, meeting_id: meeting.id };
      await h.run("start-capture", "requester", on);
      await h.inContext("requester", (ctx) =>
        appendSegments(
          ctx,
          { meetingId: meeting.id, projectId: at.project_id, adapter: "platform" },
          Array.from({ length: 60 }, (_, i) => ({
            startsMs: i * 1000,
            endsMs: i * 1000 + 900,
            text: `The lower quote, point ${i}.`,
            channel: null,
            speakerLabel: h.people.requester.displayName,
            speakerSource: "platform" as const,
            model: { name: "teams", version: "webvtt" },
          })),
        ),
      );
      const offered = await h.run<{ items: { target_kind: string; target_block_id: string }[] }>(
        "list-reference-targets",
        "requester",
        { ...at, q: "lower quote" },
      );
      expect(offered.items).toHaveLength(50);
      expect(offered.items[0]).toMatchObject({ target_kind: "page_block", target_block_id: "h" });
      expect(offered.items.slice(1).every((t) => t.target_kind === "transcript_segment")).toBe(
        true,
      );
      // The transcript's branch stops at the limit in SQL, never reading every line of the meeting.
      const [picked] = await plansOf((tx) =>
        caseTargets(tx, at.case_id, at.project_id, { q: "lower", kind: "transcript_segment" }),
      );
      expect(picked).toContain('"Node Type":"Limit"');
    });
  });
});
