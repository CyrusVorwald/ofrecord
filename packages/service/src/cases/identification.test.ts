import type { IdentificationMethod } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import type { CallerContext } from "../registry/definition.ts";
import { identificationOf } from "./identification.ts";

type Caller = Pick<CallerContext, "actor" | "channel" | "magicLink" | "chat">;

const member = { id: "a", kind: "member" as const, displayName: "Ana" };
const base: Caller = { actor: member, channel: "web" };
const chat = (identity: "connected" | "entra_same_tenant") => ({
  platform: "teams" as const,
  tenant_id: "t",
  conversation_id: "c",
  activity_id: "1",
  interaction_id: "2",
  identity,
});

/** How each caller shape is identified at decision (docs/security.md, Identification at decision). */
describe("identificationOf", () => {
  it.each<[string, Caller, IdentificationMethod]>([
    ["a signed-in session", base, "signed_in"],
    ["an emailed link", { ...base, channel: "email", magicLink: { id: "l" } }, "email_link"],
    [
      "an emailed link with the recipient's session",
      { ...base, channel: "email", magicLink: { id: "l", signedInAs: "a" } },
      "email_link_signed_in",
    ],
    [
      "a participant's link",
      {
        actor: { ...member, kind: "external_participant" },
        channel: "email",
        magicLink: { id: "l" },
      },
      "participant_link",
    ],
    [
      "a card press from a connected account",
      { ...base, channel: "teams", chat: chat("connected") },
      "chat_connected",
    ],
    [
      "a card press from the same tenant",
      { ...base, channel: "teams", chat: chat("entra_same_tenant") },
      "chat_same_tenant",
    ],
    ["an API token", { ...base, channel: "api" }, "api_token"],
    ["an MCP client", { ...base, channel: "mcp:claude" }, "api_token"],
    ["the check", { actor: { ...member, kind: "check" }, channel: "check" }, "check"],
    ["the System", { actor: { ...member, kind: "system" }, channel: "system" }, "system"],
    // An Agent is identified as itself, never as a token or a person (ADR 0017, section 7).
    ["an Agent", { actor: { ...member, kind: "agent" }, channel: "api" }, "agent"],
    // A chat platform's assistant calling MCP is an outside client, never a press on a card.
    [
      "a chat platform's assistant through MCP",
      { ...base, channel: "mcp:copilot", chat: chat("connected") },
      "api_token",
    ],
  ])("identifies %s", (_, caller, method) => {
    expect(identificationOf(caller)).toBe(method);
  });
});
