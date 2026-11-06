import type { PermissionName } from "@ofrecord/schemas/lists";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ResolvedLink } from "../auth/magic-links.ts";
import { isServiceError } from "../errors.ts";
import { ensureRole } from "../organization/writes.ts";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import {
  addByEmail,
  emailFile,
  type PartyFixture,
  partyFixture,
  REPORTS,
} from "../testing/participants.ts";

/**
 * The access code (wave 7; DECISIONS.md, outside participants get an access-code level of identity
 * proof): an ask that needs one waits for it, and the person the case is for is asked at once; it is
 * set by them or whoever manages assignments, never answered, and sends what waited; entered on the
 * page in constant time, five wrong tries lock it and tell the setter on the case; only the current
 * code's proof lets a page or a post through; and a Decision made with it says so.
 */
describe.skipIf(!hasDatabase())("an access code for an outside participant", () => {
  let h: Harness;
  let f: PartyFixture;
  let caseId: string;
  let dana: string;
  const address = "dana@ferncliff.example";

  beforeAll(async () => {
    h = await createHarness();
    f = await partyFixture(h, { [REPORTS]: { requireAccessCode: true } });
    await f.invite(f.ferncliff, address, "Dana Reyes");
    const [person] = await h.sql("system", (tx) =>
      rows<{ actor_id: string }>(
        tx,
        sql`SELECT actor_id FROM external_participants WHERE email = ${address}`,
      ),
    );
    dana = person?.actor_id as string;
    caseId = (await f.start(f.ferncliff)).id;
    await h.drain();
  });
  afterAll(async () => {
    await h?.close();
  });

  const setOn = (on: string, by: "admin" | "reviewer" | "requester", code: string) =>
    h.run("set-access-code", by, { project_id: f.projectId, case_id: on, actor_id: dana, code });
  const set = (by: "admin" | "reviewer" | "requester", code: string) => setOn(caseId, by, code);
  const link = async (): Promise<ResolvedLink> => (await f.linkTo(address)).link;
  const audited = () =>
    h.sql("system", (tx) =>
      rows<{ kind: string; detail: Record<string, unknown>; affected_actor_id: string | null }>(
        tx,
        sql`SELECT kind, detail, affected_actor_id FROM audit_events WHERE kind LIKE 'access_code.%' ORDER BY occurred_at, id`,
      ),
    );
  const raised = (on: string, prefix: string) =>
    h.sql("system", (tx) =>
      rows<{ name: string; status: string }>(
        tx,
        sql`SELECT spec->>'name' AS name, status FROM case_requirements WHERE case_id = ${on} AND requirement_id LIKE ${`${prefix}%`}`,
      ),
    );
  const proofOf = async (l: ResolvedLink, code: string) => {
    const gate = await h.service.tryAccessCode(l, code);
    return gate.state === "proven" ? gate.proof : "";
  };

  it("holds her email until a code is set, and asks the person the case is for at once", async () => {
    expect(f.mailTo(address)).toEqual([]);
    const held = await h.sql("system", (tx) =>
      rows<{ drop_reason: string | null }>(
        tx,
        sql`SELECT drop_reason FROM notifications WHERE actor_id = ${dana} AND case_id = ${caseId}`,
      ),
    );
    expect(held.map((n) => n.drop_reason)).toEqual(["access_code_unset"]);
    await h.drain();
    expect(await raised(caseId, "access-code-needed-")).toEqual([
      { name: "Set Dana Reyes's access code", status: "open" },
    ]);
    const detail = await h.run<{
      access_codes: unknown[];
      evaluation: { headline: string | null; requirements: { id: string; outcomes: unknown[] }[] };
    }>("get-case", "admin", { project_id: f.projectId, case_id: caseId });
    expect(detail.access_codes).toEqual([
      expect.objectContaining({ name: "Dana Reyes", state: "unset", waiting: true, may_set: true }),
    ]);
    // The case waits on whoever sets the code, not on Dana, and says the task once (O15).
    expect(detail.evaluation.headline).toBe(
      "Waiting on you to set the access code Dana Reyes of Ferncliff Housing Alliance needs for Quarter 2 reports.",
    );
    // A case-list row says the same, naming her alone where the row's title is her Party (S4).
    const listed = await h.run<{
      items: {
        id: string;
        summary: { open_requirements: Record<string, unknown>[] };
      }[];
    }>("list-cases", "admin", { project_id: f.projectId, limit: 200 });
    const row = listed.items.find((c) => c.id === caseId);
    expect(row?.summary.open_requirements.find((r) => r.id === REPORTS)).toMatchObject({
      waiting_on: "waiting on you to set the access code Dana Reyes needs",
      waiting_on_you: true,
      waiting_on_actor_ids: [h.people.admin.id],
    });
    // The requirements list words it by the same builder (final review I1).
    const requirements = await h.run<{
      items: { case_id: string; requirement_id: string; waiting_on: string | null }[];
    }>("list-requirements", "admin", { project_id: f.projectId, limit: 200 });
    expect(
      requirements.items.find((r) => r.case_id === caseId && r.requirement_id === REPORTS)
        ?.waiting_on,
    ).toMatch(/^waiting on you to set the access code Dana Reyes/);
  });

  it("makes setting the code a task no decision completes, its email through sign-in to the code", async () => {
    const task = `access-code-needed-${dana}`;
    await h.drain();
    const [mail] = h.ports.email.sent.filter((m) =>
      m.subject.startsWith("Set Dana Reyes's access code: "),
    );
    expect(mail?.to.map((t) => t.address)).toEqual([h.people.admin.email]);
    expect(mail?.text).toContain("Dana Reyes's email is held until you set their access code.");
    expect(mail?.text).toContain("Set the code");
    expect(mail?.text).not.toContain("Acknowledge");
    // A forwarded link must never set a code: the button signs in, and no emailed link is minted.
    const url = new URL(mail?.text.match(/https?:\/\/\S+\/auth\/sign-in\?\S+/)?.[0] ?? "");
    expect(url.searchParams.get("return_to")).toBe(
      `/projects/purchasing/cases/${caseId}?requirement=${task}`,
    );
    expect(mail?.text).not.toMatch(/\/email\//);
    const detail = await h.run<{ evaluation: { requirements: Record<string, unknown>[] } }>(
      "get-case",
      "admin",
      { project_id: f.projectId, case_id: caseId },
    );
    expect(detail.evaluation.requirements.find((r) => r.id === task)).toMatchObject({
      outcomes: [],
      completedBy: { setAccessCode: dana },
    });
    await expect(h.decide("admin", caseId, task, "Acknowledge")).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "refused") &&
        e.message === "Set Dana Reyes's access code is done by setting the access code.",
    );
  });

  it("lets only the person the case is for or a manager set it, never answers it, and sends what waited", async () => {
    // Who cannot read the case is not told it is there; who reads it but manages nothing is refused.
    await expect(set("requester", "ABC123")).rejects.toSatisfy((e) =>
      isServiceError(e, "not_found"),
    );
    await expect(set("reviewer", "ABC123")).rejects.toSatisfy((e) =>
      isServiceError(e, "not_permitted"),
    );
    await expect(set("admin", "12 3")).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    const state = await set("admin", "kb7-42q x");
    expect(state).toMatchObject({
      actor_id: dana,
      state: "set",
      set_by_name: "Avery Admin",
      waiting: false,
    });
    expect(JSON.stringify(state)).not.toMatch(/KB742QX|kb7/i);
    const [stored] = await h.sql("system", (tx) =>
      rows<{ code_hash: string }>(
        tx,
        sql`SELECT code_hash FROM access_codes WHERE case_id = ${caseId} AND replaced_at IS NULL`,
      ),
    );
    expect(stored?.code_hash).toMatch(/^scrypt\$[\w-]+\$[\w-]+$/);
    expect(JSON.stringify(await audited())).not.toMatch(/KB742QX/i);
    // Each names the person the code is for (owner, 22 October).
    expect(new Set((await audited()).map((a) => a.affected_actor_id))).toEqual(new Set([dana]));
    // The ask that waited goes now, saying a code is needed and carrying none.
    const { message } = await f.linkTo(address);
    // Who gives it, by name (outside O17).
    expect(message.text).toContain("You need an access code, which Avery Admin at");
    expect(message.text).toContain("gives you by phone or in person. It is not in this email.");
    expect(message.text).not.toMatch(/KB742QX/i);
    // Setting the code completes the task, as the System records it done, not withdrawn.
    expect(await raised(caseId, "access-code-needed-")).toEqual([
      { name: "Set Dana Reyes's access code", status: "satisfied" },
    ]);
  });

  it("refuses the page and every post without the code's proof, and records the code on the decision", async () => {
    const l = await link();
    await expect(h.service.participantView(l)).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "not_permitted") && e.details.link_rejection === "access_code_required",
    );
    await expect(
      addByEmail(h, l, {
        file: emailFile("q2."),
        documentTypeSlug: "financial-report",
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "not_permitted") && e.details.link_rejection === "access_code_required",
    );
    expect(await h.service.tryAccessCode(l, "WRONG1")).toMatchObject({ state: "ask", left: 4 });
    const proof = await proofOf(l, " KB7 42QX ");
    expect(proof).not.toBe("");
    // A right code clears no wrong try: the count is the code's.
    expect(await h.service.accessCodeGate(l, undefined)).toMatchObject({ state: "ask", left: 4 });
    expect((await h.service.participantView(l, proof)).requirement.name).toBe("Quarter 2 reports");
    for (const type of ["financial-report", "performance-report"])
      await addByEmail(h, l, {
        file: emailFile(`${type}.`),
        documentTypeSlug: type,
        accessCode: proof,
      });
    await h.runFull(
      "decide",
      {
        session: l.session,
        actor: l.actor,
        channel: "email",
        magicLink: { id: l.id, accessCode: proof },
      },
      {
        project_id: l.projectId,
        case_id: l.caseId,
        requirement_id: l.requirementId,
        outcome: "Submit",
      },
    );
    const [decision] = await h.sql("system", (tx) =>
      rows<{ identification_method: string }>(
        tx,
        sql`SELECT d.identification_method FROM decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id WHERE d.case_id = ${caseId} AND cr.requirement_id = ${REPORTS}`,
      ),
    );
    expect(decision?.identification_method).toBe("participant_link_code");
    // Its used link, which takes no code now, says only that it was used (review S4).
    const used = await h.service.emailUsedLink({
      organizationId: h.organization.organizationId,
      actorId: l.actor.id,
      linkId: l.id,
    });
    expect(used).toEqual({
      recipient: "Dana Reyes",
      title: null,
      caseLine: "",
      files: [],
      again: true,
      held: true,
    });
  });

  it("counts wrong tries sent at once one by one, locks at five, and tells the setter on the case", async () => {
    const c = (await f.start(f.ferncliff)).id;
    await h.drain();
    await setOn(c, "admin", "RIGHT77");
    const l = await link();
    expect(l.caseId).toBe(c);
    const tries = await Promise.all(
      Array.from({ length: 8 }, (_, i) => h.service.tryAccessCode(l, `WRONG${i}`)),
    );
    expect(tries.filter((t) => t.state === "locked")).not.toHaveLength(0);
    const [row] = await h.sql("system", (tx) =>
      rows<{ failed_attempts: number; locked: boolean }>(
        tx,
        sql`SELECT failed_attempts, locked_at IS NOT NULL AS locked FROM access_codes WHERE case_id = ${c} AND replaced_at IS NULL`,
      ),
    );
    expect(row).toEqual({ failed_attempts: 5, locked: true });
    // Locked, even the right code opens nothing.
    expect((await h.service.tryAccessCode(l, "RIGHT77")).state).toBe("locked");
    const kinds = (await audited()).filter((a) => a.detail.case_id === c).map((a) => a.kind);
    expect(kinds.filter((k) => k === "access_code.locked")).toHaveLength(1);
    expect(await raised(c, "access-code-locked-")).toEqual([
      { name: "Set a new access code for Dana Reyes", status: "open" },
    ]);
    // A new code completes the task, and voids every earlier proof, through the link check too.
    await setOn(c, "admin", "NEWCODE8");
    expect(await raised(c, "access-code-locked-")).toEqual([
      { name: "Set a new access code for Dana Reyes", status: "satisfied" },
    ]);
    const old = await proofOf(l, "newcode8");
    await setOn(c, "admin", "THIRD999");
    await expect(
      addByEmail(h, l, {
        file: emailFile("q2."),
        documentTypeSlug: "financial-report",
        accessCode: old,
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "not_permitted") && e.details.link_rejection === "access_code_required",
    );
  });

  it("withdraws the task once no ask is held for the code, and still sets the code after (S2)", async () => {
    const c = (await f.start(f.ferncliff)).id;
    await h.drain();
    expect(await raised(c, "access-code-needed-")).toEqual([
      { name: "Set Dana Reyes's access code", status: "open" },
    ]);
    await h.run("waive-requirement", "admin", {
      project_id: f.projectId,
      case_id: c,
      requirement_id: REPORTS,
      reason: "The reports came by post.",
    });
    expect(await raised(c, "access-code-needed-")).toEqual([
      { name: "Set Dana Reyes's access code", status: "withdrawn" },
    ]);
    await expect(setOn(c, "admin", "LATE4CODE")).resolves.toMatchObject({ state: "set" });
  });

  it("tells whoever manages the case of a lock when the setter can no longer complete it", async () => {
    const c = (await f.start(f.ferncliff)).id;
    await h.drain();
    const { organizationId } = h.organization;
    const keeper: PermissionName[] = [
      "project.read",
      "project.cases.read_all",
      "project.assignments.manage",
    ];
    await h.sql("admin", (tx) =>
      ensureRole(tx, { organizationId, actorId: h.people.admin.id }, "Code keeper", [
        ...keeper,
        "project.assignments.complete",
      ]),
    );
    await h.revokeGrants("reviewer");
    await h.grantRole("reviewer", "Code keeper");
    await setOn(c, "reviewer", "KEEPER99");
    // The setter's grants change so they can no longer complete an assignment here.
    await h.sql("admin", (tx) =>
      ensureRole(tx, { organizationId, actorId: h.people.admin.id }, "Code reader", keeper),
    );
    await h.revokeGrants("reviewer");
    await h.grantRole("reviewer", "Code reader");
    const l = await link();
    for (const code of ["A00001", "A00002", "A00003", "A00004", "A00005"])
      await h.service.tryAccessCode(l, code);
    const asked = await h.sql("system", (tx) =>
      rows<{ assignee: string }>(
        tx,
        sql`SELECT ac.display_name AS assignee FROM assignments a
              JOIN case_requirements cr ON cr.id = a.case_requirement_id
              JOIN actors ac ON ac.id = a.assignee_actor_id
             WHERE a.case_id = ${c} AND cr.requirement_id LIKE 'access-code-locked-%'`,
      ),
    );
    expect(asked.map((a) => a.assignee)).toEqual(["Avery Admin"]);
  });
});
