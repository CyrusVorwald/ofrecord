import { uuidv7 } from "@ofrecord/db/ids";
import type { PageDoc } from "@ofrecord/schemas";
import { ServiceError } from "../errors.ts";
import {
  actionAsks,
  blockText,
  findBlock,
  type SelectionAction,
  sectionEdit,
} from "./page-edits.ts";
import { call } from "./reads.ts";
import type { Task } from "./turn.ts";

/**
 * The fixed tasks a person asks of the assistant from a control rather than in words (ADR 0013;
 * docs/client-architecture.md, The assistant and Pages). Each reads alone while the model works,
 * and writes once it answers, through the registry as the person on the assistant's channel, so
 * what it proposes is the person's Draft, never an act.
 */

type CaseAt = { projectId: string; caseId: string };

/** What "Draft my reason" asks beside the person's words: a reason, cited, and nothing else. */
const REASON =
  "Write only the reason for this decision, in two to four sentences the person can edit and send as their own. Rest each sentence on the case's results.";

/**
 * "Draft my reason": the reason for the Outcome the person chose, which the turn sends as a
 * `decide` the gateway holds as the person's Draft. The model chooses no Outcome.
 */
export function draftReason(at: CaseAt, requirementId: string, outcome: string): Task {
  return {
    async ask(run, text) {
      const key = [...run.sources.keys()].find((k) =>
        k.startsWith(`requirement:${at.caseId}/${requirementId}@`),
      );
      // The Requirement's whole label, "Budget review, Case 12", as the case page names it.
      const name = run.sources.get(key ?? "")?.label ?? requirementId;
      return {
        text: `Draft my reason for choosing ${outcome} on ${name}. ${REASON}\n${text}`,
        read: [],
      };
    },
    async finish(run, reason) {
      const read = run.ledger.cases[0];
      if (!read || !reason.trim()) return;
      await call(
        run,
        "decide",
        {
          project_id: at.projectId,
          case_id: at.caseId,
          expected_version: read.version,
          requirement_id: requirementId,
          outcome,
          rationale: reason.slice(0, 10_000),
        },
        () => "Decided as you",
      );
    },
  };
}

type PageRead = {
  id: string;
  title: string;
  head: { id: string; number: number; content: PageDoc } | null;
};

/**
 * A selection action on one block of a page (ADR 0016, section 3): the page read as the person,
 * the block handed to the model as the passage asked about, and the answer proposed as a section
 * operation, a `save-page-revision` the gateway holds as the person's suggestion Draft. Finding
 * citations proposes nothing: its answer is the cited list.
 */
export function pageSelection(
  at: CaseAt,
  pageId: string,
  blockId: string,
  action: SelectionAction,
): Task {
  let page: PageRead | null = null;
  return {
    async ask(run, text) {
      const input = { project_id: at.projectId, case_id: at.caseId, page_id: pageId };
      page = (await call(
        run,
        "get-page",
        input,
        () => "Read the page",
        () => [pageId],
      )) as PageRead | null;
      const passage = page?.head ? blockText(page.head.content, blockId) : null;
      if (!page?.head || passage === null)
        throw new ServiceError("not_found", "That part of the page could not be read.");
      // The passage is the person's own page, not a source: an answer cites the case's rows, which
      // the turn reads with its scope, and a page is cited only frozen, as every reference is.
      return { text: `${actionAsks[action]}\n\nThe passage:\n${passage}\n\n${text}`, read: [] };
    },
    async finish(run, answer) {
      const head = page?.head;
      if (action === "find_citations" || !head || !answer.trim()) return;
      const kind = findBlock(head.content, blockId)?.type;
      const op = action === "draft_section" && kind === "heading" ? "insert_after" : "replace";
      const content = sectionEdit(head.content, {
        op,
        blockId,
        text: answer.trim(),
        newId: uuidv7(),
      });
      if (!content) return;
      await call(
        run,
        "save-page-revision",
        {
          project_id: at.projectId,
          case_id: at.caseId,
          page_id: pageId,
          base_revision_id: head.id,
          content,
        },
        () => "Saved the page as you",
      );
    },
  };
}
