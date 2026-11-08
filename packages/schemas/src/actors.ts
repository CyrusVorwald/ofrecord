import { z } from "zod";
import { authorities, identificationMethods } from "./lists.ts";

/** Who acts, and on what ground (docs/tenancy-and-authorization.md, Actors; docs/case-model.md, Authority). */
export const actorKinds = [
  "member",
  "external_participant",
  "agent",
  "automation",
  "api_token",
  "system",
  /** The Actor every Check of an Organization decides as (A). */
  "check",
  /** An App acting as itself through its Installation (ADR 0014, section 1); one per Installation. */
  "app",
] as const;
export type ActorKind = (typeof actorKinds)[number];

/** The Authority enum as the API answers it. */
export const authorityEnum = z.enum(authorities);

/** How a Decision's person was identified, as the API answers it. */
export const identificationMethodEnum = z.enum(identificationMethods);
