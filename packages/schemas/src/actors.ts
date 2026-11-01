import { z } from "zod";
import { identificationMethods } from "./lists.ts";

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

/**
 * The authority a history entry or an action records. The stored values keep both of their forms as
 * written: a permission name for the data commands (`project.write`), and a short form for the rest,
 * naming the permission (`route`, `waive`, `assignments.manage`) or the ground (`eligibility`,
 * `assignee`, `system`), `check` for a Check whose setting in force is `decide` (A), `override`
 * for setting a veto aside (2), and `delegation` for deciding on another Actor's behalf (2).
 */
export const authorities = [
  "eligibility",
  "route",
  "waive",
  "assignments.manage",
  "assignee",
  "project.write",
  /** A remind by whoever started the case, which `project.read` allows (wave 7, CL-3). */
  "project.read",
  "system",
  "check",
  "override",
  "delegation",
] as const;
export type Authority = (typeof authorities)[number];

/** The Authority enum as the API answers it. */
export const authorityEnum = z.enum(authorities);

/** How a Decision's person was identified, as the API answers it. */
export const identificationMethodEnum = z.enum(identificationMethods);
