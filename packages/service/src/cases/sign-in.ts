import type { Requirement } from "@ofrecord/schemas";
import type { ServiceDefaults } from "../registry/definition.ts";

/**
 * Whether deciding a Requirement from an emailed link needs a signed-in session as well
 * (docs/process-definition.md, `requireSignIn`; DECISIONS.md): the profile default is a
 * floor, and a Requirement may raise it, never lower it.
 */
export const requiresSignIn = (
  defaults: Pick<ServiceDefaults, "require_sign_in_for_decisions">,
  spec: Pick<Requirement, "requireSignIn"> | undefined,
): boolean => defaults.require_sign_in_for_decisions || spec?.requireSignIn === true;
