import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ResolvedLink } from "../auth/magic-links.ts";
import type { CallerContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, isNotFound } from "../testing/harness.ts";
import { identificationOf } from "./identification.ts";

/**
 * Opened and the identification method (docs/audit-package.md, Certificate; docs/security.md,
 * Identification at decision): the first open of an Assignment and of a cited Version, once per
 * person, from the web app, a Teams card's link, and the emailed page; and how each Decision's
 * person was identified.
 */
describe.skipIf(!hasDatabase())("first opens and identification", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h.close();
  });

  const project_id = () => h.organization.projectId;
  const open = (person: "requester" | "reviewer" | "approver", input: Record<string, unknown>) =>
    h.run<{ recorded: number }>("record-case-open", person, { project_id: project_id(), ...input });
  const opens = (caseId: string) =>
    h.sql("admin", (tx) =>
      rows<{
        actor_id: string;
        assignment_id: string | null;
        document_version_id: string | null;
        channel: string;
      }>(
        tx,
        sql`SELECT actor_id, assignment_id, document_version_id, channel FROM case_opens WHERE case_id = ${caseId} ORDER BY opened_at, id`,
      ),
    );
  const decisionOf = (caseId: string, requirementId: string) =>
    h.sql("admin", async (tx) => {
      const [found] = await rows<{
        identification_method: string;
        identity_provider: string | null;
        reauthenticated_at: Date | null;
        signature_meaning: string | null;
      }>(
        tx,
        sql`SELECT d.identification_method, d.identity_provider, d.reauthenticated_at, d.signature_meaning
              FROM decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id
             WHERE d.case_id = ${caseId} AND cr.requirement_id = ${requirementId} ORDER BY d.occurred_at DESC LIMIT 1`,
      );
      return found;
    });

  it("records the first open of each assignment waiting on the person, once, and nothing for anyone not asked", async () => {
    const submitted = await h.submittedPurchase();
    // Budget review and Legal review both wait on the reviewer, a pool by Role.
    expect(await open("reviewer", { case_id: submitted.id })).toEqual({ recorded: 2 });
    expect(await open("reviewer", { case_id: submitted.id })).toEqual({ recorded: 0 });
    expect(await open("approver", { case_id: submitted.id })).toEqual({ recorded: 0 });
    const shown = await opens(submitted.id);
    expect(shown).toHaveLength(2);
    expect(shown.every((o) => o.actor_id === h.people.reviewer.id && o.channel === "web")).toBe(
      true,
    );
    // A case named under another Project is not found.
    await expect(
      open("reviewer", { case_id: submitted.id, project_id: h.organization.organizationId }),
    ).rejects.toSatisfy(isNotFound);
  });

  it("records the first open of a cited version, from a Teams card's link when it came from one", async () => {
    const submitted = await h.submittedPurchase();
    const items = await h.run<{ items: { id: string; kind: string }[] }>(
      "list-evidence",
      "reviewer",
      { project_id: project_id(), case_id: submitted.id },
    );
    const quote = items.items.find((x) => x.kind === "document");
    if (!quote) throw new Error("no document evidence");
    const viaTeams = { case_id: submitted.id, evidence_id: quote.id, from: "teams" };
    expect(await open("reviewer", viaTeams)).toEqual({ recorded: 1 });
    expect(await open("reviewer", viaTeams)).toEqual({ recorded: 0 });
    // Anyone who reads the case may open its files; the requester's first open is theirs.
    expect(await open("requester", { case_id: submitted.id, evidence_id: quote.id })).toEqual({
      recorded: 1,
    });
    const shown = (await opens(submitted.id)).filter((o) => o.document_version_id);
    expect(shown.map((o) => [o.actor_id, o.channel])).toEqual([
      [h.people.reviewer.id, "teams"],
      [h.people.requester.id, "web"],
    ]);
    await expect(
      open("reviewer", { case_id: submitted.id, evidence_id: h.organization.projectId }),
    ).rejects.toSatisfy(isNotFound);
  });

  it("records an emailed page's open and its file download on channel email, and the decision's link", async () => {
    const at = await h.purchaseToApproval();
    await h.drain();
    const { link } = await h.linkFor("approver", "Approval is waiting on you.");
    await h.service.emailOpened(link);
    await h.service.emailOpened(link);
    const [first] = await opens(at.case.id).then((all) =>
      all.filter((o) => o.actor_id === h.people.approver.id),
    );
    expect(first).toMatchObject({ assignment_id: link.assignmentId, channel: "email" });
    const evidence = await h.run<{ items: { id: string; kind: string }[] }>(
      "list-evidence",
      "approver",
      { project_id: project_id(), case_id: at.case.id },
    );
    const item = evidence.items.find((x) => x.kind === "document");
    expect(await h.service.emailEvidenceUrl(link, item?.id ?? "")).toBeTruthy();
    const approverOpens = (await opens(at.case.id)).filter(
      (o) => o.actor_id === h.people.approver.id,
    );
    expect(approverOpens.map((o) => o.channel)).toEqual(["email", "email"]);
    await h.service.execute("decide", emailCaller(link), {
      project_id: link.projectId,
      case_id: link.caseId,
      requirement_id: link.requirementId,
      outcome: "Approve",
    });
    expect(await decisionOf(at.case.id, "approval")).toEqual({
      identification_method: "email_link",
      identity_provider: null,
      reauthenticated_at: null,
      signature_meaning: null,
    });
  });

  it("records how the person signed in, as the provider said, and what that makes of it", async () => {
    const submitted = await h.submittedPurchase();
    const at = new Date(h.clock.now().getTime() - 4 * 60_000);
    await h.run(
      "decide",
      h.caller("reviewer", {
        channel: "web",
        signIn: { methods: ["pwd", "otp"], contextClass: "1", at },
      }),
      {
        project_id: project_id(),
        case_id: submitted.id,
        requirement_id: "legal",
        outcome: "Approve",
      },
    );
    const [stored] = await h.sql("admin", (tx) =>
      rows<Record<string, unknown>>(
        tx,
        sql`SELECT sign_in_methods, sign_in_context_class, signed_in_at, sign_in_factors FROM decisions
             WHERE case_id = ${submitted.id} ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      ),
    );
    expect(stored).toEqual({
      sign_in_methods: ["pwd", "otp"],
      sign_in_context_class: "1",
      signed_in_at: at,
      sign_in_factors: "multi",
    });
    // A link that rests on no sign-in records none, whatever the caller carried.
    const other = await h.submittedPurchase();
    await h.run(
      "decide",
      h.caller("reviewer", {
        channel: "api",
        signIn: { methods: ["mfa"], contextClass: null, at },
      }),
      { project_id: project_id(), case_id: other.id, requirement_id: "legal", outcome: "Approve" },
    );
    const [token] = await h.sql("admin", (tx) =>
      rows<Record<string, unknown>>(
        tx,
        sql`SELECT identification_method, sign_in_factors, signed_in_at FROM decisions WHERE case_id = ${other.id}`,
      ),
    );
    expect(token).toEqual({
      identification_method: "api_token",
      sign_in_factors: null,
      signed_in_at: null,
    });
  });

  it("records a web decision as signed in, with the issuer the person signs in with", async () => {
    const submitted = await h.submittedPurchase();
    await h.run("decide", h.caller("reviewer", { channel: "web" }), {
      project_id: project_id(),
      case_id: submitted.id,
      requirement_id: "legal",
      outcome: "Approve",
    });
    const issuer = await h.sql("admin", async (tx) => {
      const [m] = await rows<{ idp_issuer: string }>(
        tx,
        sql`SELECT idp_issuer FROM members WHERE actor_id = ${h.people.reviewer.id}`,
      );
      return m?.idp_issuer;
    });
    expect(await decisionOf(submitted.id, "legal")).toMatchObject({
      identification_method: "signed_in",
      identity_provider: issuer,
    });
    // The history entry carries the method and the issuer beside its Decision.
    const history = await h.run<{
      items: { decision_id: string | null; identification: unknown }[];
    }>("get-case-history", "reviewer", { project_id: project_id(), case_id: submitted.id });
    const decided = history.items.filter((e) => e.decision_id);
    expect(decided.at(-1)?.identification).toEqual({ method: "signed_in", provider: issuer });
    expect(history.items.find((e) => !e.decision_id)?.identification).toBeNull();
  });

  it("names each way a person can be identified, from the caller", () => {
    const member = { id: "a", kind: "member" as const, displayName: "Ana" };
    const base: Pick<CallerContext, "actor" | "channel"> = { actor: member, channel: "web" };
    const chat = (identity: "connected" | "entra_same_tenant") => ({
      platform: "teams" as const,
      tenant_id: "t",
      conversation_id: "c",
      activity_id: "1",
      interaction_id: "2",
      identity,
    });
    expect(identificationOf(base)).toBe("signed_in");
    expect(identificationOf({ ...base, channel: "email", magicLink: { id: "l" } })).toBe(
      "email_link",
    );
    expect(
      identificationOf({ ...base, channel: "email", magicLink: { id: "l", signedInAs: "a" } }),
    ).toBe("email_link_signed_in");
    expect(
      identificationOf({
        actor: { ...member, kind: "external_participant" },
        channel: "email",
        magicLink: { id: "l" },
      }),
    ).toBe("participant_link");
    expect(identificationOf({ ...base, channel: "teams", chat: chat("connected") })).toBe(
      "chat_connected",
    );
    expect(identificationOf({ ...base, channel: "teams", chat: chat("entra_same_tenant") })).toBe(
      "chat_same_tenant",
    );
    expect(identificationOf({ ...base, channel: "api" })).toBe("api_token");
    expect(identificationOf({ ...base, channel: "mcp:claude" })).toBe("api_token");
    expect(identificationOf({ actor: { ...member, kind: "check" }, channel: "check" })).toBe(
      "check",
    );
    expect(identificationOf({ actor: { ...member, kind: "system" }, channel: "system" })).toBe(
      "system",
    );
    // An Agent is identified as itself, never as a token or a person (ADR 0017, section 7).
    expect(identificationOf({ actor: { ...member, kind: "agent" }, channel: "api" })).toBe("agent");
    // A chat platform's assistant calling MCP is an outside client, never a press on a card.
    expect(identificationOf({ ...base, channel: "mcp:copilot", chat: chat("connected") })).toBe(
      "api_token",
    );
  });
});

/** A request through an emailed link, as the API builds it. */
const emailCaller = (link: ResolvedLink): CallerContext => ({
  session: link.session,
  actor: link.actor,
  channel: "email",
  magicLink: { id: link.id },
});
