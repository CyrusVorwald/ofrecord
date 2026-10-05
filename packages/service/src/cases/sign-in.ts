import { ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { ServiceDefaults } from "../registry/definition.ts";
import { one, type Tx } from "../session/index.ts";
import { RequirementCatalog } from "./catalog.ts";

/**
 * Whether deciding a Requirement from an emailed link needs a signed-in session as well
 * (docs/process-definition.md, `requireSignIn`; DECISIONS.md): the profile default is a
 * floor, and a Requirement may raise it, never lower it.
 */
export const requiresSignIn = (
  defaults: Pick<ServiceDefaults, "require_sign_in_for_decisions">,
  spec: Pick<Requirement, "requireSignIn"> | undefined,
): boolean => defaults.require_sign_in_for_decisions || spec?.requireSignIn === true;

/**
 * One Case Requirement's spec, read from its row and the Case's Process version: from the version's
 * definition, else the inline spec an `add-requirement` stored on `case_requirements.spec`.
 */
export async function loadRequirementSpec(
  tx: Tx,
  caseRequirementRowId: string,
): Promise<Requirement | undefined> {
  const found = await one<{ requirement_id: string; spec: unknown; definition: unknown }>(
    tx,
    sql`SELECT cr.requirement_id, cr.spec, pv.definition
          FROM case_requirements cr
          JOIN cases c ON c.id = cr.case_id
          JOIN process_versions pv ON pv.id = c.process_version_id
         WHERE cr.id = ${caseRequirementRowId}`,
  );
  if (!found) return undefined;
  const spec = found.spec == null ? undefined : Requirement.parse(found.spec);
  const added = spec ? [{ kind: "added" as const, requirementId: spec.id, spec }] : [];
  return RequirementCatalog.of(ProcessDefinition.parse(found.definition), added).spec(
    found.requirement_id,
  );
}
