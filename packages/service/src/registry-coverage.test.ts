import { templateUrl } from "@ofrecord/db/testing";
import { engineProvenRefusals } from "@ofrecord/engine/fixtures/refusal-proofs";
import { contracts } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { operations } from "./index.ts";
import { jobKinds } from "./jobs/kinds/index.ts";
import { RECORD_JOB_FAILURE_JOB } from "./jobs/record-failure.ts";
import { Registry, reservedOutputKeys } from "./registry/index.ts";
import { coveredOperations, coveredRuns, EMITTED, emitters } from "./testing/coverage.ts";

/**
 * The writes and jobs that emit no event, each with why: none changes a row a client holds, or the
 * change reaches clients through an event of another write or job (ADR 0011).
 */
const emitsNothing: Record<string, string> = {
  "operation:end-other-sessions":
    "Sessions are no row a client store holds; the ended ones are refused on their next request, and the audit log records it (wave 7, SA-13).",
  "operation:create-audit-view":
    "The audit log's views are read through list-audit-views alone, which the page reads again after each write; no client store holds them (owner, 22 October).",
  "operation:update-audit-view":
    "The audit log's views are read through list-audit-views alone, which the page reads again after each write; no client store holds them (owner, 22 October).",
  "operation:delete-audit-view":
    "The audit log's views are read through list-audit-views alone, which the page reads again after each write; no client store holds them (owner, 22 October).",
  "operation:place-legal-hold":
    "Legal holds are read through list-legal-holds alone, by records officers; no client store holds them, the change feed must not tell others a hold exists, and the audit log records each one (wave 6, slice F).",
  "operation:release-legal-hold": "As place-legal-hold.",
  "operation:reactivate-legal-hold": "As place-legal-hold.",
  "operation:end-hold-protection": "As place-legal-hold.",
  "operation:export-held-material":
    "An export is read by the records officer who made it, from its answer and list-legal-holds; the audit log records it (wave 6, slice F).",
  "job:dispose-material":
    "What it removed no client holds: the segments' readers find them gone on their next read, and disposals and the audit log record it (wave 6, slice F).",
  "operation:keep-query-run":
    "A query run is read through get-query-run alone, by its runner or whoever reads every case; no client store holds it, and it changes no row a client holds.",
  "operation:replay-query-run": "As keep-query-run: a replay is a new run, read the same way.",
  "operation:ask-assistant":
    "A conversation is its owner's alone and the answer carries both turns; no one else reads it, and every write the turn made emitted its own.",
  "operation:allow-oauth-client":
    "The organization's list of MCP clients is read through list-oauth-clients alone; no client store holds it, and the audit log records the change.",
  "operation:revoke-oauth-client":
    "As allow-oauth-client: the list is not replicated, and revoking ends the tokens on the next request.",
  "operation:export-members":
    "An export changes no row a client holds; its answer carries the file, and the audit log records it (wave 7, SA-2).",
  "operation:export-cases":
    "An export changes no row a client holds; its answer carries the file, and the audit log records it (wave 7, RL-1).",
  "operation:export-records": "As export-cases.",
  "operation:update-role":
    "Roles are read through list-roles alone, which the Roles page reads again after the write; each holder's permissions are read afresh on their next request, and the audit log records the change (owner, 27 October).",
  "operation:export-audit-log":
    "An export is read through list-exports and get-export alone, which the exports page reads again while one is built; no client store holds it, and the audit log records it (wave 7, SA-3).",
  "operation:export-organization": "As export-audit-log (wave 7, SET-X6).",
  "operation:download-export":
    "A download records itself in the audit log and changes no row a client holds.",
  "job:expire-export":
    "The exports page reads the expired export again when shown; no client store holds an export.",
  "operation:audit-draft":
    "It records an opening in the audit log and changes no row a client holds.",
  "job:count-draft-discard":
    "The outcome it writes is read by process health and Insights alone, on each read; no client store holds it, and the Draft's own discard emitted draft.changed (eow-c C8).",
  "operation:save-permission-rule":
    "Rules are read through list-permission-rules and explain-permission alone, on every call; no client store holds them, and the audit log records the change.",
  "operation:remove-permission-rule": "As save-permission-rule.",
  "operation:set-permission-mode": "As save-permission-rule: modes are read on every call.",
  "operation:disconnect-connection":
    "A person's connections are read through list-connections alone; the tokens stop on the next request, and the audit log records it.",
  "operation:record-case-open":
    "A first open is read by the Audit package alone; no client holds it as a row (docs/audit-package.md, Certificate).",
  "operation:create-document-type":
    "A document type is read whole by the editors that offer it; no client holds it as a row.",
  "operation:update-document-type":
    "As create-document-type: the settings list reads the types again after the change (wave 7, review B2).",
  "operation:create-document-version":
    "A version is processed by its job, which emits `document_version.ready` or `.failed`.",
  "operation:create-upload": "A pending upload is its uploader's alone until it is confirmed.",
  "operation:read-upload":
    "What it reads is kept on the uploader's own pending upload, which no client holds until a case binds it.",
  "operation:generate-audit-package":
    "The package is made by its job, which emits `audit_package.generated` or `.failed`.",
  "operation:generate-cases-audit-package":
    "The package is made by its job, which emits `audit_package.generated` or `.failed`.",
  "operation:save-unsent-text":
    "Unsent words are the writer's alone, never a row of events: their own streams alone hear which place changed, with no words and nothing stored (wave 4).",
  "operation:follow-case":
    "Following is the caller's own, and the answer carries it; no one else reads it, and the notices it brings emit their own.",
  "operation:unfollow-case":
    "Following is the caller's own, and the answer carries it; no one else reads it.",
  "operation:submit-form":
    "A form response joins a case only through the command that binds it, which emits.",
  "operation:suggest-return-asks":
    "It records runs and changes no case; the decision that uses its asks emits.",
  "job:reproject-open-cases":
    "It queues a `reevaluate-case` job for each open case, and each emits what it changed.",
  "job:renew-expiring-link":
    "A new link goes by email as a resent notice, which no inbox lists; it changes no row a client holds (wave 7, ET-8).",
  "operation:update-my-preferences":
    "A home view and the single-key switch are the caller's own, and the answer carries them and where they land; whoami reads them again, and no client holds them as a row (wave 7).",
  "operation:remind-me":
    "A reminder about a case is the caller's own, and the answer carries it; no client holds it as a row, and the notice it brings at its time emits its own (wave 7, IW-7).",
  "operation:cancel-reminder": "As remind-me.",
  "operation:mark-work-seen":
    "When the caller last looked at My work is their own, read with My work's first page; no client holds it as a row (wave 7).",
  "operation:update-notification-preferences":
    "Notice settings and the time zone are the caller's own, and the answer carries them; no client holds them as a row.",
  "operation:set-view-preference":
    "A reader's display of a list is their own, and the answer carries it; no other reader holds it, and their own other pages hear of it as `view_preference.changed`, which is no row of events (wave 6).",
  "operation:reset-view-preference":
    "A reader's display of a list is their own, and the answer says it was reset; no other reader holds it (wave 6).",
  "operation:favourite-view":
    "A reader's favourite Views are their own, and the answer carries the row; no other reader holds them, and the sidebar reads them again (wave 6).",
  "operation:file-favourite-view":
    "A reader's favourite Views are their own, and the answer carries the row filed; the sidebar reads them again (wave 6).",
  "operation:rename-favourite-folder":
    "A reader's favourite folders are their own names on their favourites; the sidebar reads them again (wave 6).",
  "operation:unfavourite-view":
    "A reader's favourite Views are their own; the View itself is unchanged (wave 6).",
  "operation:subscribe-view":
    "A reader's subscription is their own, and the answer carries it; what it tells reaches them as notices (wave 6).",
  "operation:unsubscribe-view":
    "A reader's subscription is their own; the View itself is unchanged (wave 6).",
  "operation:pin-view":
    "A page's tabs are read whole when the page opens, and the answer carries the tab; no client holds them as rows (wave 6).",
  "operation:move-view-tab":
    "A page's tabs are read whole when the page opens, and the answer carries them in order (wave 6).",
  "operation:unpin-view":
    "A page's tabs are read whole when the page opens; the View itself is unchanged (wave 6).",
  "job:send-digests": "A daily summary goes by email; it changes no row a client holds.",
  "job:send-digest": "As send-digests: one Member's summary.",
  "operation:connect-chat-identity":
    "A Teams or Slack account is the caller's own, and the answer carries it; no client holds it as a row.",
  "operation:disconnect-chat-identity":
    "A Teams or Slack account is the caller's own, and the answer carries it; no client holds it as a row.",
  "operation:add-chat-workspace":
    "A Slack workspace is the organization's setting, read in settings and audited; the answer carries it, and no client holds it as a row.",
  "operation:remove-chat-workspace":
    "A Slack workspace is the organization's setting, read in settings and audited; no client holds it as a row.",
  "job:chat-revoke-workspace-token":
    "It ends a removed workspace's token at Slack; it changes no row a client holds.",
  "job:chat-decide":
    "It runs `decide` through the registry, which emits as any decision does; the card's copy is no row a client holds.",
  "job:chat-post-card": "A card goes to Teams or Slack; it changes no row a client holds.",
  "job:chat-cards-sync": "It rewrites cards in Teams and Slack; it changes no row a client holds.",
  "job:webhooks-dispatch":
    "It makes deliveries, which no client holds as a row; their log is read through list-webhook-deliveries (ADR 0014).",
  "operation:ping-webhook":
    "It queues a test delivery, whose log is read through list-webhook-deliveries; no client holds it as a row.",
  "operation:redeliver-webhook":
    "It queues another try at a delivery, whose log is read through list-webhook-deliveries; no client holds it as a row.",
  "operation:cancel-case-callback":
    "A callback is its App's and its waiting system's, which hear of it by a signed message; no client holds it as a row.",
  "operation:save-personal-notes":
    "Your notes are their writer's alone, and the answer carries them; no other reader holds them (wave 6).",
  "operation:connect-calendar":
    "It answers where the browser goes; the calendar is connected on the provider's return (wave 6).",
  "operation:disconnect-calendar":
    "A calendar is its owner's alone, and the answer carries it; no client holds it as a row (wave 6).",
  "operation:connect-context-account":
    "It answers where the browser goes; the account is connected on the provider's return (wave 6, slice K2).",
  "operation:disconnect-context-account":
    "A connected account is its owner's alone, and the answer carries it; no client holds it as a row (wave 6, slice K2).",
  "job:teams-subscribe":
    "A Graph subscription is the System's; no client holds it as a row (wave 6).",
  "job:teams-subscription-renew":
    "It renews a Graph subscription, the System's; no client holds it as a row (wave 6).",
  "operation:create-import":
    "An import is its own row, read by get-import; no record is written until it is applied (wave 7).",
  "operation:review-import":
    "It changes what one value of an import's file imports as, read by get-import; no record is written until it is applied (wave 7).",
  "operation:map-import":
    "It changes an import's mapping, read by get-import; no record is written until it is applied (wave 7).",
  "operation:discard-import":
    "It sets a draft import aside, read by get-import and list-imports; no record is written (records-lists part 4).",
  "operation:restore-import":
    "It brings a discarded draft import back, read by get-import and list-imports; no record is written (records-lists part 4).",
  "operation:send-notice-again":
    "A notice goes by email again; the case does not change, and the answer carries what was sent.",
};

/**
 * Why a listed refusal waits: no test answers it yet, and the sub-lane that will add one, by the
 * operation's group, or `project-archived`, the guard every write in a Project shares.
 */
const noTestYet = (lane: string) => `No test yet (sub-lane ${lane}).`;

/**
 * The refusals an operation lists that no test answers yet, each `<operation>:<code>` with why. It
 * only shrinks: an entry a test answers, or the engine's command tests prove, fails until it is
 * removed (quality T:T1-d1, part 2).
 */
const refusalsNotYetTested: Record<string, string> = {
  "add-evidence:case-ended": noTestYet("cases"),
  "add-evidence:document-archived": noTestYet("cases"),
  "add-evidence:project-archived": noTestYet("project-archived"),
  "add-evidence:requirement-removed": noTestYet("cases"),
  "add-evidence:upload-confirmed": noTestYet("cases"),
  "add-requirement:case-ended": noTestYet("cases"),
  "add-requirement:project-archived": noTestYet("project-archived"),
  "apply-import:project-archived": noTestYet("project-archived"),
  "archive-form:project-archived": noTestYet("project-archived"),
  "archive-policy:project-archived": noTestYet("project-archived"),
  "archive-process:project-archived": noTestYet("project-archived"),
  "attach-lead:project-archived": noTestYet("project-archived"),
  "claim-assignment:case-ended": noTestYet("cases"),
  "claim-assignment:project-archived": noTestYet("project-archived"),
  "claim-assignment:requirement-removed": noTestYet("cases"),
  "claim-assignment:unknown-requirement": noTestYet("cases"),
  "close-case:case-ended": noTestYet("cases"),
  "confirm-context:context-not-linked-here": noTestYet("context"),
  "confirm-context:project-archived": noTestYet("project-archived"),
  "confirm-document-version:project-archived": noTestYet("project-archived"),
  "connect-microsoft-tenant:microsoft-tenant-taken": noTestYet("organization"),
  "create-import:project-archived": noTestYet("project-archived"),
  "create-meeting:project-archived": noTestYet("project-archived"),
  "create-page:project-archived": noTestYet("project-archived"),
  "decide:project-archived": noTestYet("project-archived"),
  "delegate-across-projects:project-archived": noTestYet("project-archived"),
  "delegate:project-archived": noTestYet("project-archived"),
  "discard-import:project-archived": noTestYet("project-archived"),
  "duplicate-process:blocking-findings": noTestYet("processes"),
  "duplicate-process:project-archived": noTestYet("project-archived"),
  "enable-template:blocking-findings": noTestYet("processes"),
  "enable-template:unknown-object": noTestYet("processes"),
  "export-cases:export-in-progress": noTestYet("cases"),
  "export-cases:export-too-large": noTestYet("cases"),
  "export-records:export-too-large": noTestYet("data"),
  "freeze-page:page-writer-held": noTestYet("pages"),
  "freeze-page:project-archived": noTestYet("project-archived"),
  "import-source-item:project-archived": noTestYet("project-archived"),
  "import-source-item:source-missing": noTestYet("documents"),
  "link-context:project-archived": noTestYet("project-archived"),
  "link-meeting:project-archived": noTestYet("project-archived"),
  "list-calendar-events:calendar-off": noTestYet("meetings"),
  "list-source-items:source-missing": noTestYet("documents"),
  "map-import:project-archived": noTestYet("project-archived"),
  "migrate-case:condition-blocks-missing": noTestYet("cases"),
  "migrate-case:project-archived": noTestYet("project-archived"),
  "override-veto:case-ended": noTestYet("cases"),
  "override-veto:project-archived": noTestYet("project-archived"),
  "override-veto:requirement-removed": noTestYet("cases"),
  "override-veto:unknown-requirement": noTestYet("cases"),
  "pause-capture:not-attendee": noTestYet("meetings"),
  "read-upload:project-archived": noTestYet("project-archived"),
  "read-upload:upload-confirmed": noTestYet("documents"),
  "read-upload:upload-missing": noTestYet("documents"),
  "reassign:case-ended": noTestYet("cases"),
  "reassign:project-archived": noTestYet("project-archived"),
  "reassign:requirement-removed": noTestYet("cases"),
  "reconfirm:already-decided": noTestYet("cases"),
  "reconfirm:case-ended": noTestYet("cases"),
  "reconfirm:no-delegation": noTestYet("cases"),
  "reconfirm:project-archived": noTestYet("project-archived"),
  "reconfirm:separation-of-duties": noTestYet("cases"),
  "reconfirm:unknown-requirement": noTestYet("cases"),
  "record-consent:capture-not-running": noTestYet("meetings"),
  "remind:case-ended": noTestYet("cases"),
  "remind:project-archived": noTestYet("project-archived"),
  "remind:requirement-removed": noTestYet("cases"),
  "remind:unknown-requirement": noTestYet("cases"),
  "remove-requirement:case-ended": noTestYet("cases"),
  "remove-requirement:project-archived": noTestYet("project-archived"),
  "remove-requirement:requirement-removed": noTestYet("cases"),
  "rename-form:project-archived": noTestYet("project-archived"),
  "rename-policy:project-archived": noTestYet("project-archived"),
  "rename-process:project-archived": noTestYet("project-archived"),
  "reopen-case:project-archived": noTestYet("project-archived"),
  "reopen-requirement:case-ended": noTestYet("cases"),
  "reopen-requirement:project-archived": noTestYet("project-archived"),
  "reopen-requirement:requirement-removed": noTestYet("cases"),
  "resolve-comment:project-archived": noTestYet("project-archived"),
  "restore-form:project-archived": noTestYet("project-archived"),
  "restore-import:import-done": noTestYet("data"),
  "restore-import:project-archived": noTestYet("project-archived"),
  "restore-page-revision:page-writer-held": noTestYet("pages"),
  "restore-page-revision:project-archived": noTestYet("project-archived"),
  "restore-policy:project-archived": noTestYet("project-archived"),
  "restore-process:policy-archived": noTestYet("processes"),
  "restore-process:project-archived": noTestYet("project-archived"),
  "resume-capture:capture-blocked": noTestYet("meetings"),
  "resume-capture:capture-not-running": noTestYet("meetings"),
  "resume-capture:capture-off": noTestYet("meetings"),
  "resume-capture:capture-unavailable": noTestYet("meetings"),
  "resume-capture:not-attendee": noTestYet("meetings"),
  "resume-capture:project-archived": noTestYet("project-archived"),
  "review-import:import-done": noTestYet("data"),
  "review-import:project-archived": noTestYet("project-archived"),
  "run-checks:project-archived": noTestYet("project-archived"),
  "run-checks:upload-missing": noTestYet("checks"),
  "run-checks:version-not-ready": noTestYet("checks"),
  "save-page-revision:page-merge-conflict": noTestYet("pages"),
  "save-page-revision:project-archived": noTestYet("project-archived"),
  "send-notice-again:project-archived": noTestYet("project-archived"),
  "set-access-code:project-archived": noTestYet("project-archived"),
  "set-fact:project-archived": noTestYet("project-archived"),
  "start-capture:project-archived": noTestYet("project-archived"),
  "start-case:evidence-missing": noTestYet("cases"),
  "start-case:not-eligible": noTestYet("cases"),
  "start-case:submit-not-asked": noTestYet("cases"),
  "start-case:upload-confirmed": noTestYet("cases"),
  "stop-capture:capture-not-running": noTestYet("meetings"),
  "stop-capture:not-attendee": noTestYet("meetings"),
  "suggest-page-edit:project-archived": noTestYet("project-archived"),
  "suggest-return-asks:blocked": noTestYet("checks"),
  "suggest-return-asks:case-ended": noTestYet("checks"),
  "suggest-return-asks:no-policy-version": noTestYet("checks"),
  "suggest-return-asks:not-a-person": noTestYet("checks"),
  "suggest-return-asks:not-open": noTestYet("checks"),
  "suggest-return-asks:not-permitted": noTestYet("checks"),
  "suggest-return-asks:project-archived": noTestYet("project-archived"),
  "suggest-return-asks:requirement-removed": noTestYet("checks"),
  "suggest-return-asks:unknown-outcome": noTestYet("checks"),
  "suggest-return-asks:unknown-requirement": noTestYet("checks"),
  "take-page-writer:project-archived": noTestYet("project-archived"),
  "undo-import:project-archived": noTestYet("project-archived"),
  "unlink-context:project-archived": noTestYet("project-archived"),
  "upload-transcript:project-archived": noTestYet("project-archived"),
  "waive-requirement:case-ended": noTestYet("cases"),
  "waive-requirement:project-archived": noTestYet("project-archived"),
  "waive-requirement:requirement-removed": noTestYet("cases"),
};

/**
 * Runs last, as its own project in a later group (vitest.config.ts): every registered operation
 * answered a success in some test of this run (CLAUDE.md, Tests).
 */
describe.skipIf(!templateUrl())("registry coverage", () => {
  it("every operation has a test that ran it to a success", () => {
    const covered = coveredOperations();
    const missing = operations.map((o) => o.name).filter((n) => !covered.has(n));
    expect(missing).toEqual([]);
  });

  /**
   * The change feed covers every write (ADR 0011): each write operation and each job kind wrote an
   * event in some test of this run, or is listed in `emitsNothing` with the reason it writes no
   * row a client holds. An entry that does emit is taken off the list.
   */
  it("every write and job emits an event, or says why it does not", () => {
    const emitted = emitters();
    const writes = operations.filter((o) => o.kind !== "read").map((o) => `operation:${o.name}`);
    const jobs = [...Object.keys(jobKinds), RECORD_JOB_FAILURE_JOB].map((k) => `job:${k}`);
    const silent = [...writes, ...jobs].filter(
      (name) => !emitted.has(name) && !(name in emitsNothing),
    );
    expect(silent.sort()).toEqual([]);
    expect(Object.keys(emitsNothing).filter((name) => emitted.has(name))).toEqual([]);
    const known = new Set([...writes, ...jobs]);
    expect(Object.keys(emitsNothing).filter((name) => !known.has(name))).toEqual([]);
  });

  it("every refusal an operation answered is one it lists", () => {
    const runs = coveredRuns();
    const unlisted: string[] = [];
    for (const run of runs) {
      if (run.startsWith(EMITTED)) continue;
      const [op, , code] = run.split(":");
      if (!code) continue;
      const entry = operations.find((o) => o.name === op);
      if (entry && !(entry.errors ?? []).some((listed) => listed === code)) unlisted.push(run);
    }
    expect(unlisted.sort()).toEqual([]);
  });

  /**
   * The reverse: each refusal an operation lists is answered by a test of this run, or is one the
   * engine's command tests draw from that command (`engineProvenRefusals`), which the service
   * passes through as the engine answers it. What is left waits, named, in `refusalsNotYetTested`.
   * Not checked here, only by reading (2026-10-31, no such raise found): a code the service raises
   * itself for that command, around `run`, needs a service test whatever the engine proves, since
   * the engine's list proves only the engine's own path.
   */
  it("every refusal an operation lists is answered by a test, or proven by the engine", () => {
    const answered = new Set(
      [...coveredRuns()].flatMap((run) => {
        const [op, status, code] = run.split(":");
        return status === "refused" && code ? [`${op}:${code}`] : [];
      }),
    );
    const listed = operations.flatMap((o) => (o.errors ?? []).map((code) => `${o.name}:${code}`));
    const proven = (pair: string) => answered.has(pair) || engineProvenRefusals.has(pair);
    expect(listed.filter((pair) => !proven(pair) && !(pair in refusalsNotYetTested))).toEqual([]);
    expect(
      Object.keys(refusalsNotYetTested).filter((pair) => !listed.includes(pair) || proven(pair)),
    ).toEqual([]);
  });
});

describe("registry shape", () => {
  it("names are unique kebab-case and paths name only input fields", () => {
    const names = operations.map((o) => o.name);
    expect(new Set(names).size).toBe(names.length);
    for (const op of operations) {
      expect(op.name).toMatch(/^[a-z]+(-[a-z]+)*$/);
      expect(op.path.startsWith("/")).toBe(true);
      if (op.tier >= 2) expect(op.confirmation, op.name).toBeTruthy();
    }
    const [first] = operations;
    if (!first) throw new Error("no operations");
    expect(() => new Registry([first, first])).toThrow(/registered twice/);
    expect(
      () => new Registry([{ ...first, name: "bad-path", path: "/projects/{nope}/x" }]),
    ).toThrow(/names nope/);
    expect(() => new Registry([{ ...first, name: "not-flat", input: z.string() }])).toThrow(
      /flat object/,
    );
    expect(
      () =>
        new Registry([
          { ...first, name: "no-project", path: "/x", scope: "project", input: z.object({}) },
        ]),
    ).toThrow(/does not name/);
    for (const overdue of [
      z.coerce.boolean().optional(),
      z.boolean().default(false),
      z.boolean().nullable(),
    ]) {
      expect(
        () =>
          new Registry([
            { ...first, name: "coerced", method: "GET", path: "/x", input: z.object({ overdue }) },
          ]),
      ).toThrow(/use queryBoolean/);
    }
    for (const key of reservedOutputKeys) {
      expect(
        () =>
          new Registry([{ ...first, name: "reserved", output: z.object({ [key]: z.string() }) }]),
      ).toThrow(/reserves/);
    }
  });
});

describe("contracts", () => {
  it("every contract has exactly one implementation and every implementation has a contract", () => {
    const contractNames = contracts.map((c) => c.name);
    expect(new Set(contractNames).size).toBe(contractNames.length);
    expect(operations.map((o) => o.name)).toEqual(contractNames);
    for (const op of operations) {
      const declared = contracts.find((c) => c.name === op.name);
      if (!declared) throw new Error(`${op.name} has no contract`);
      // The entry is the contract as declared, the same schemas included, plus what the service adds.
      const {
        handler: _h,
        scope: _s,
        prepare: _p,
        retryWhenBusy: _r,
        storedAnswer: _a,
        projectLock: _l,
        ...definition
      } = op;
      expect(Object.keys(definition).sort(), op.name).toEqual(Object.keys(declared).sort());
      for (const [key, value] of Object.entries(declared)) {
        expect((definition as Record<string, unknown>)[key], `${op.name} ${key}`).toBe(value);
      }
    }
  });
});
