import { memoryTenantConsent } from "@ofrecord/ports/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { isServiceError } from "../errors.ts";
import type { CallerContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotPermitted,
  refusedWith,
} from "../testing/harness.ts";

/**
 * An Organization's Microsoft tenant, claimed through its administrator's consent (static review
 * SB-1): never typed, kept only once Entra's sign-in names it and the app holds a token there, and
 * one Organization's at a time across the deployment.
 */
const TENANT = "11111111-2222-4333-8444-555555555555";
const isInvalid = (e: unknown) => isServiceError(e, "invalid");

describe.skipIf(!hasDatabase())("connecting the organization's Microsoft tenant", () => {
  let h: Harness;
  let other: CallerContext;
  const consent = memoryTenantConsent(TENANT);
  beforeAll(async () => {
    h = await createHarness();
    h.deps.ports.microsoftTenant = consent;
    const created = await h.service.createOrganization({
      name: "Another agency",
      slug: `other-${crypto.randomUUID().slice(0, 8)}`,
      admin: {
        email: "chief@other.example",
        displayName: "Casey Chief",
        issuer: "https://idp.test",
        subject: "chief",
      },
    });
    other = {
      session: { organizationId: created.organizationId, actorId: created.admin.actorId },
      actor: { id: created.admin.actorId, kind: "member", displayName: "Casey Chief" },
      channel: "api",
    };
  });
  afterAll(() => h?.close());

  /** The browser's trip: the consent page, then the sign-in to the tenant it named. */
  async function connect(caller: CallerContext, account = "admin@agency.example", tenant = TENANT) {
    const { authorize_url } = await h.run<{ authorize_url: string }>(
      "connect-microsoft-tenant",
      caller,
      {},
    );
    const consented = new URL(authorize_url);
    expect(consented.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3000/microsoft/consented",
    );
    const signIn = new URL(
      await h.service.microsoftTenant.consented(caller, {
        state: consented.searchParams.get("state") ?? "",
        tenant,
        adminConsent: true,
      }),
    );
    const state = signIn.searchParams.get("state") ?? "";
    const nonce = signIn.searchParams.get("nonce") ?? "";
    const finish = () =>
      h.service.microsoftTenant.finish(caller, { code: `${account}|${tenant}|${nonce}`, state });
    return { finish };
  }
  const settings = (caller: CallerContext | "admin") =>
    h.run<{ meetings: { teams_tenant_id: string | null } }>(
      "get-organization-settings",
      caller,
      {},
    );

  it("never takes a typed tenant id", async () => {
    await expect(
      h.run("update-organization-settings", "admin", { meetings: { teams_tenant_id: TENANT } }),
    ).rejects.toSatisfy(isInvalid);
  });

  it("says so when the deployment reads no Microsoft tenant", async () => {
    delete h.deps.ports.microsoftTenant;
    onTestFinished(() => {
      h.deps.ports.microsoftTenant = consent;
    });
    await expect(h.run("connect-microsoft-tenant", "admin", {})).rejects.toSatisfy(
      refusedWith("microsoft-tenant-unavailable"),
    );
  });

  it("is an administrator's to start", async () => {
    await expect(h.run("connect-microsoft-tenant", "requester", {})).rejects.toSatisfy(
      isNotPermitted,
    );
  });

  it("refuses a sign-in to another tenant than the one consented, and one without the app's consent", async () => {
    const elsewhere = await connect(h.caller("admin"));
    // The consent page named one tenant; the sign-in's token names another.
    await expect(
      h.service.microsoftTenant.finish(h.caller("admin"), {
        code: "x|22222222-2222-4222-8222-222222222222|n",
        state: "not sealed",
      }),
    ).rejects.toSatisfy(isInvalid);
    consent.unconsented.add(TENANT);
    await expect(elsewhere.finish()).rejects.toSatisfy(isInvalid);
    consent.unconsented.delete(TENANT);
    expect((await settings("admin")).meetings.teams_tenant_id).toBeNull();
  });

  it("refuses the claim to an administrator demoted since they started it", async () => {
    await h.grantRole("approver", "Admin", null);
    const trip = await connect(h.caller("approver"));
    await h.revokeGrants("approver", { role: "Admin", projectId: null });
    await expect(trip.finish()).rejects.toSatisfy(isNotPermitted);
    expect((await settings("admin")).meetings.teams_tenant_id).toBeNull();
  });

  it("keeps the tenant Entra proved, audited, and its state works once", async () => {
    const trip = await connect(h.caller("admin"));
    // The sign-in comes back a minute later: the claim is stamped with the operation's clock.
    h.clock.advance(60_000);
    expect(await trip.finish()).toBe(TENANT);
    expect((await settings("admin")).meetings.teams_tenant_id).toBe(TENANT);
    const [claimed] = await h.sql("system", (tx) =>
      rows<{ at: Date }>(
        tx,
        sql`SELECT teams_tenant_claimed_at AS at FROM organization_settings
             WHERE organization_id = ${h.organization.organizationId}`,
      ),
    );
    expect(claimed?.at).toEqual(h.clock.now());
    await expect(trip.finish()).rejects.toSatisfy(isInvalid);
    // Another administrator's state is not this one's.
    await expect(
      h.service.microsoftTenant.consented(h.caller("reviewer"), {
        state: "x",
        tenant: TENANT,
        adminConsent: true,
      }),
    ).rejects.toSatisfy(isInvalid);
  });

  it("refuses the tenant to a second organization until the first disconnects it", async () => {
    const second = await connect(other, "chief@other.example");
    await expect(second.finish()).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "conflict") &&
        e.message ===
          "That Microsoft tenant is already connected to another OfRecord organization.",
    );
    expect((await settings(other)).meetings.teams_tenant_id).toBeNull();
    await h.run("disconnect-microsoft-tenant", "admin", {});
    expect((await settings("admin")).meetings.teams_tenant_id).toBeNull();
    expect(await (await connect(other, "chief@other.example")).finish()).toBe(TENANT);
  });
});
