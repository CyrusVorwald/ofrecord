import { chatPlatforms, type IdentificationMethod } from "@ofrecord/schemas";
import { isClientChannel } from "../drafts/tiers.ts";
import type { CallerContext } from "../registry/definition.ts";

/** Kinds that act by machine: what identified them is their own kind, not a person's sign-in. */
const machineMethods: Partial<Record<CallerContext["actor"]["kind"], IdentificationMethod>> = {
  check: "check",
  system: "system",
  automation: "system",
  api_token: "api_token",
  // An Agent signs in nowhere and holds no token: it is identified as itself (ADR 0017, section 7).
  agent: "agent",
  // An App acts through its Installation's credential, as itself (ADR 0014, section 1).
  app: "app",
};

/** What a link's caller rests on: the participant's link, or the recipient's link and maybe their sign-in. */
const linkMethod = (caller: Pick<CallerContext, "actor" | "magicLink">): IdentificationMethod =>
  caller.actor.kind === "external_participant"
    ? caller.magicLink?.accessCode
      ? "participant_link_code"
      : "participant_link"
    : caller.magicLink?.signedInAs
      ? "email_link_signed_in"
      : "email_link";

/**
 * How the person recording a Decision was identified (docs/security.md, Identification at
 * decision), from the caller as the registry received it: a machine by its kind; a press on a chat
 * card, on the platform's own channel, by how its account was established (ADR 0014), never a call
 * through a chat platform's assistant to MCP, which is an outside client (ADR 0017, section 8); an
 * emailed link, with the recipient's own session when the Requirement needed one; an API call or an
 * outside client's by its token; otherwise a signed-in session in the web app.
 */
export function identificationOf(
  caller: Pick<CallerContext, "actor" | "channel" | "magicLink" | "chat">,
): IdentificationMethod {
  const machine = machineMethods[caller.actor.kind];
  if (machine) return machine;
  if (caller.chat && (chatPlatforms as readonly string[]).includes(caller.channel))
    return caller.chat.identity === "entra_same_tenant" ? "chat_same_tenant" : "chat_connected";
  if (caller.magicLink) return linkMethod(caller);
  if (caller.channel === "api" || isClientChannel(caller.channel)) return "api_token";
  return "signed_in";
}

/** The methods that rest on the Organization's identity provider, whose issuer the Decision keeps. */
export const restsOnSignIn = (method: IdentificationMethod): boolean =>
  method === "signed_in" || method === "email_link_signed_in" || method === "chat_same_tenant";
