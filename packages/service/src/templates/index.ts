import type { FormSchema, ProcessDefinition } from "@ofrecord/schemas";
import type { PermissionName } from "@ofrecord/schemas/lists";
import type { ObjectSeed } from "../records/index.ts";
import { purchaseRequestTemplate } from "./purchase-request.ts";
import { singleAuditFollowUpTemplate } from "./single-audit-follow-up.ts";
import { subawardMonitoringTemplate } from "./subaward-monitoring.ts";

/**
 * A Template: a Process with the Forms, Policies, Roles, Object, and document types it names,
 * installable in one step (docs/glossary.md).
 */
export interface Template {
  /** What `enable-template` takes as `template`. */
  name: string;
  title: string;
  /** One line saying what the template is for, as `list-templates` shows it. */
  description: string;
  /**
   * Who reviews, asked before the first case (docs/process-definition.md, Separation of duties):
   * where the person who starts a case is kept from its reviews, the second person to name.
   */
  whoReviews?: string;
  object: ObjectSeed;
  /** Each Role by name, with the permissions it is created with where the Organization has none. */
  roles: Record<string, readonly PermissionName[]>;
  /** `outside: true`: an outside party sends it, so their page offers it unasked (wave 7, ET-10). */
  documentTypes: { slug: string; name: string; outside?: boolean }[];
  policies: {
    slug: string;
    name: string;
    citation?: string;
    text: string;
    effectiveFrom: string;
  }[];
  form: { slug: string; name: string; schema: FormSchema };
  process: { slug: string; definition: ProcessDefinition };
}

/** The templates `enable-template` installs, by name. */
export const templates: Record<string, Template> = Object.fromEntries(
  [purchaseRequestTemplate, subawardMonitoringTemplate, singleAuditFollowUpTemplate].map((t) => [
    t.name,
    t,
  ]),
);
