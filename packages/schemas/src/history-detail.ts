import { z } from "zod";
import { since } from "./api-versions.ts";
import { Difference } from "./difference.ts";
import { RuleRef } from "./drafts.ts";
import { chatIdentityBases, chatPlatforms, finalStates, holidaySets } from "./lists.ts";
import { ConditionSpec, Requirement } from "./process-definition.ts";

/**
 * The `case_history.detail` column: what the engine recorded with a command and needs back when the
 * Case state is loaded (docs/data-model.md, History and Decisions). Dates are ISO strings.
 */
const base = {
  sequence: z.int(),
  at: z.string(),
  by: z.string(),
  reason: z.string().optional(),
};

export const HistoryChange = z
  .discriminatedUnion("kind", [
    /**
     * With `origin` `condition` (2): a Requirement of the Condition the Decision `decisionId`
     * created, and what the Condition blocks, as its Outcome said then.
     */
    z.object({
      kind: z.literal("added"),
      requirementId: z.string(),
      spec: Requirement.optional(),
      byMigration: z.boolean().optional(),
      origin: z.literal("condition").optional(),
      decisionId: z.string().optional(),
      blocks: ConditionSpec.shape.blocks.optional(),
      ...base,
    }),
    z.object({
      kind: z.literal("removed"),
      requirementId: z.string(),
      spec: Requirement.optional(),
      byMigration: z.boolean().optional(),
      ...base,
    }),
    z.object({ kind: z.literal("waived"), requirementId: z.string(), ...base, reason: z.string() }),
    z.object({
      kind: z.literal("reopened"),
      requirementId: z.string(),
      ...base,
      reason: z.string(),
    }),
    /** `override-veto` (2): the veto it set aside, which no longer holds. */
    z.object({
      kind: z.literal("overridden"),
      requirementId: z.string(),
      decisionId: z.string(),
      ...base,
      reason: z.string(),
    }),
    z.object({
      kind: z.literal("returned"),
      requirementId: z.string(),
      byRequirementId: z.string(),
      decisionId: z.string(),
      ...base,
    }),
    z.object({
      kind: z.literal("migrated"),
      requirementIds: z.array(z.string()),
      byMigration: z.boolean().optional(),
      ...base,
    }),
    z.object({
      kind: z.literal("ended"),
      state: z.enum(finalStates),
      ...base,
    }),
    /** `reopen-case` (2): the latest end before it no longer holds (docs/case-model.md, Case lifecycle). */
    z.object({ kind: z.literal("case_reopened"), ...base, reason: z.string() }),
  ])
  .meta({ id: "HistoryChange" });
export type HistoryChange = z.infer<typeof HistoryChange>;

/**
 * A working calendar as a Case keeps it (docs/process-definition.md, Deadlines): its zone, its
 * working days of the week (0 Sunday), its holidays, and its own closed days.
 */
export const CaseCalendar = z
  .object({
    timeZone: z.string(),
    workingDays: z.array(z.int().min(0).max(6)),
    holidays: z.enum(holidaySets),
    /** The Organization's own closed days, dates; absent when none. */
    closedDays: z.array(z.string()).optional(),
  })
  .meta({ id: "CaseCalendar" });
export type CaseCalendar = z.infer<typeof CaseCalendar>;

const deadline = { due_at: z.string().nullable(), due_on: z.string().optional() };

export const HistoryDetail = z
  .object({
    changes: z.array(HistoryChange),
    opened: z.array(z.object({ requirement_id: z.string(), at: z.string() })).optional(),
    reassignment: z.object({ actor_ids: z.array(z.string()).nullable() }).optional(),
    /**
     * On a `remind` (wave 7, CL-3): whom it reminded, the people its open Assignments named and the
     * Roles of their pools, never a pool's members.
     */
    reminded: since(
      z.object({ actor_ids: z.array(z.string()), roles: z.array(z.string()) }).optional(),
      "2026-10-21",
    ),
    changed_attributes: z.array(z.string()).optional(),
    migration: z
      .object({
        added: z.array(z.string()),
        removed: z.array(z.string()),
        migrated: z.array(z.string()),
        notReAdded: z.array(z.string()),
        difference: Difference,
      })
      .optional(),
    /**
     * The deadline of each Requirement the command set or moved: the instant it falls due, null for
     * none, and the day a deadline from a fact names; `was`, what it had before, when the
     * Requirement had already opened, so the command moved it.
     */
    deadlines: z
      .array(
        z.object({
          requirement_id: z.string(),
          ...deadline,
          was: z.object(deadline).optional(),
        }),
      )
      .optional(),
    /**
     * On a `reevaluate` that moved the Case onto the Organization's working calendar
     * (`recompute-deadlines`): the calendar it counted in before and after; null is UTC, every day.
     * A read as of an instant counts in the calendar the last such entry by then names.
     */
    calendar: z.object({ from: CaseCalendar.nullable(), to: CaseCalendar.nullable() }).optional(),
    /**
     * On a `reevaluate` an App's uninstalling recorded (ADR 0014, section 1): its App Actor and
     * name; each open Assignment that waited on it closed as cancelled.
     */
    uninstalled: z.object({ actor_id: z.string(), app: z.string() }).optional(),
    /**
     * On a waiver, removal, or veto override by an Organization owner whom separation of duties
     * bars from deciding the Requirement: the Requirement they decided, or null for having
     * submitted the case. The audit log records the same bypass (`separation.bypassed`).
     */
    separation_bypassed: z.object({ requirement_id: z.string().nullable() }).optional(),
    /** On a Check's Decision, the Checks it rested on, which its sentence names (A). */
    checks: z.array(z.object({ name: z.string(), confidence: z.number() })).optional(),
    /**
     * On a Decision from a button on an approval card (ADR 0014, Channel and record): the
     * platform's ids for where it was pressed, and how the person's chat identity was established.
     */
    chat: z
      .object({
        platform: z.enum(chatPlatforms),
        tenant_id: z.string(),
        conversation_id: z.string(),
        activity_id: z.string().nullable(),
        interaction_id: z.string(),
        identity: z.enum(chatIdentityBases),
      })
      .optional(),
    /**
     * On an act an outside client made by itself (ADR 0013, section 9; ADR 0017, section 7): the
     * rule that let it through, and every rule that matched.
     */
    permission: z.object({ rule: RuleRef, matched: z.array(RuleRef) }).optional(),
    /**
     * On an entry a sent Draft wrote (ADR 0013, section 6): the Draft, the channel that drafted
     * it, whether the person changed it, and the hash of the drafter's input, never its text.
     */
    draft: z
      .object({
        id: z.string(),
        drafted_via: z.string(),
        edited: z.boolean(),
        input_hash: z.string(),
      })
      .optional(),
  })
  .meta({ id: "HistoryDetail" });
export type HistoryDetail = z.infer<typeof HistoryDetail>;
