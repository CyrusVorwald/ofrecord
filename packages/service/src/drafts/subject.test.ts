import { recordStatements } from "@ofrecord/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OperationContext } from "../registry/definition.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { type PartyFixture, partyFixture } from "../testing/participants.ts";
import { draftOperations } from "./operations.ts";

/**
 * A Draft names what it acts on and who outside would see it (ADR 0013, section 4; DECISIONS.md,
 * the Draft page strings): its subject on every row and page, as Attio's card heads itself with
 * its target, and its audience, "Visible to Ferncliff Housing Alliance", before the person sends.
 */

interface Subject {
  kind: string;
  id: string;
  label: string;
  project_slug: string | null;
  case_number: number | null;
  object_slug: string | null;
  requirement_id: string | null;
  requirement_name: string | null;
}
interface Drafted {
  draft: { id: string };
}

describe.skipIf(!hasDatabase())("what a Draft acts on and who would see it", () => {
  let h: Harness;
  let f: PartyFixture;
  beforeAll(async () => {
    h = await createHarness();
    f = await partyFixture(h);
  });
  afterAll(() => h?.close());

  const mcp = { channel: "mcp:claude-code" as const };
  const draftOf = async (operation: string, input: Record<string, unknown>) => {
    const answer = await h.runFull<Drafted>(operation, "admin", input, mcp);
    expect(answer.status).toBe(202);
    return answer.body.draft.id;
  };
  const listed = async (id: string) =>
    (
      await h.run<{ items: { id: string; subject: Subject | null }[] }>("list-drafts", "admin", {})
    ).items.find((d) => d.id === id);

  it("names the case a comment is on, and the party outside who would see it", async () => {
    await f.invite(f.ferncliff, "dana@ferncliff.example", "Dana Reyes");
    const c = await f.start(f.ferncliff);
    const id = await draftOf("create-comment", { case_id: c.id, body: "Please add the report." });
    const subject = { kind: "case", id: c.id, case_number: c.number, object_slug: null };
    expect((await listed(id))?.subject).toMatchObject(subject);
    const detail = await h.run<{ subject: Subject; audience: string[] }>("get-draft", "admin", {
      draft_id: id,
    });
    expect(detail.subject).toMatchObject(subject);
    expect(detail.subject.label).not.toBe("");
    expect(detail.audience).toEqual(["Ferncliff Housing Alliance"]);
  });

  it("names the record a change of values is on, by its display name, with no case", async () => {
    const id = await draftOf("update-record", {
      record_id: f.ferncliff,
      values: { name: "Ferncliff Housing Alliance Inc." },
    }).catch(() => null);
    // A change to a party's values reaches its invited people, so it waits as a Draft.
    if (id === null) return expect.fail("update-record was not drafted");
    const subject = (await listed(id))?.subject;
    expect(subject).toMatchObject({ kind: "record", id: f.ferncliff, case_number: null });
    expect(subject?.label).toBe("Ferncliff Housing Alliance");
    expect(subject?.object_slug).not.toBeNull();
  });

  it("names no audience for a case no one outside is asked on", async () => {
    const c = await h.purchaseToApproval();
    const id = await draftOf("create-comment", { case_id: c.case.id, body: "Looks right." });
    const detail = await h.run<{ audience: string[]; subject: Subject }>("get-draft", "admin", {
      draft_id: id,
    });
    expect(detail.audience).toEqual([]);
    expect(detail.subject).toMatchObject({ kind: "case", project_slug: expect.any(String) });
  });

  it("names the added requirement a decision Draft is on", async () => {
    const c = await h.purchaseToApproval();
    await h.run("add-requirement", "admin", {
      project_id: h.organization.projectId,
      case_id: c.case.id,
      reason: "The admin confirms delivery.",
      requirement: {
        id: "delivery",
        name: "Delivery confirmed",
        kind: "acknowledgement",
        satisfiedBy: { any: true },
        assignment: { members: [h.people.admin.email] },
      },
    });
    const id = await draftOf("decide", {
      project_id: h.organization.projectId,
      case_id: c.case.id,
      requirement_id: "delivery",
      outcome: "Acknowledge",
    });
    expect((await listed(id))?.subject).toMatchObject({
      requirement_id: "delivery",
      requirement_name: "Delivery confirmed",
    });
  });

  it("lists a page of Drafts in the same number of statements however many it holds", async () => {
    const list = draftOperations.find((o) => o.name === "list-drafts");
    if (!list?.handler) return expect.fail("list-drafts has no handler");
    const handler = list.handler as (ctx: OperationContext, input: object) => Promise<unknown>;
    const statementsFor = (caseId: string) => {
      const statements: string[] = [];
      return h
        .inContext("admin", (ctx) =>
          handler(
            { ...ctx, tx: recordStatements(ctx.tx, statements) },
            list.input.parse({ case_id: caseId }),
          ),
        )
        .then(() => statements.length);
    };
    const one = await h.purchaseToApproval();
    await draftOf("create-comment", { case_id: one.case.id, body: "One." });
    const many = await h.purchaseToApproval();
    for (const body of ["One.", "Two.", "Three.", "Four."])
      await draftOf("create-comment", { case_id: many.case.id, body });
    expect(await statementsFor(many.case.id)).toBe(await statementsFor(one.case.id));
  });
});
