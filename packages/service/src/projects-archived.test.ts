import { uuidv7 } from "@ofrecord/db/ids";
import { refusals } from "@ofrecord/engine";
import type { ProcessDefinition } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { operations } from "./index.ts";
import { createHarness, type Harness, hasDatabase, refusedWith } from "./testing/harness.ts";

/** The rows of the archived Project that the writes reaching it through a row name. */
interface Fixture {
  projectId: string;
  objectId: string;
  attributeId: string;
  recordId: string;
  commentId: string;
  importId: string;
  formId: string;
  policyId: string;
  documentId: string;
  processId: string;
  definition: ProcessDefinition;
  otherActorId: string;
}

const NAME = "Shut works";
const id = uuidv7;
const doc = { type: "doc", content: [] };
const later = "2026-12-01T00:00:00Z";

/** What names a Case, a step on it, and a step with a reason, in the archived Project. */
const onCase = (f: Fixture, more: Record<string, unknown> = {}) => ({
  project_id: f.projectId,
  case_id: id(),
  ...more,
});
const onStep = (f: Fixture, more: Record<string, unknown> = {}) =>
  onCase(f, { requirement_id: "budget", ...more });
const reasoned = (f: Fixture) => onStep(f, { reason: "Archived." });
const onPage = (f: Fixture, more: Record<string, unknown> = {}) =>
  onCase(f, { page_id: id(), ...more });
const inProject = (f: Fixture, more: Record<string, unknown> = {}) => ({
  project_id: f.projectId,
  ...more,
});
const onProcess = (f: Fixture, more: Record<string, unknown> = {}) =>
  inProject(f, { process_id: f.processId, ...more });
const onMeeting = (f: Fixture, more: Record<string, unknown> = {}) =>
  inProject(f, { meeting_id: id(), ...more });
const onImport = (f: Fixture, more: Record<string, unknown> = {}) => ({
  import_id: f.importId,
  ...more,
});

/**
 * A valid input for every write that lists `project-archived`, aimed at the archived Project. A
 * write that names `project_id` is refused by the registry before its handler reads anything, so
 * its other ids need not exist; one that reaches the Project through a row names a row made there.
 */
const inputs: Record<string, (f: Fixture) => Record<string, unknown>> = {
  "add-evidence": (f) =>
    onStep(f, { requirement_id: "documents", kind: "document", document_version_id: id() }),
  "add-requirement": reasoned,
  "apply-import": (f) =>
    onImport(f, { expected: { create: 0, update: 0, skip: 0 }, plan_version: 0 }),
  "archive-attribute": (f) => ({ attribute_id: f.attributeId }),
  "archive-document": (f) => ({ document_id: f.documentId }),
  "archive-form": (f) => ({ form_id: f.formId }),
  "archive-policy": (f) => ({ policy_id: f.policyId }),
  "archive-process": onProcess,
  "attach-lead": (f) => onCase(f, { provider: "memory", ref: "lead" }),
  "claim-assignment": onStep,
  "close-case": (f) => onCase(f, { reason: "Archived." }),
  "confirm-context": (f) => onCase(f, { context_item_id: id() }),
  "confirm-document-version": (f) => ({
    document_id: f.documentId,
    file_id: id(),
    original_name: "quote.txt",
  }),
  "create-attribute": (f) => ({ object_id: f.objectId, name: "Note", slug: "note", type: "text" }),
  "create-comment": (f) => ({ record_id: f.recordId, body: "After." }),
  "create-document": (f) => inProject(f, { document_type_slug: "quote", name: "Quote" }),
  "create-document-version": (f) => ({
    document_id: f.documentId,
    content_type: "text/plain",
    size_bytes: 1,
  }),
  "create-form": (f) => inProject(f, { name: "Late", slug: "late" }),
  "create-import": (f) => ({ object_id: f.objectId, file_name: "late.csv", text: "Name\nLate" }),
  "create-meeting": (f) => onCase(f, { title: "Kickoff", starts_at: later }),
  "create-object": (f) => inProject(f, { name: "Site", plural_name: "Sites", slug: "late-site" }),
  "create-page": (f) => onCase(f, { kind: "memo", title: "Memo" }),
  "create-policy": (f) => inProject(f, { name: "Late", slug: "late" }),
  "create-process": (f) => inProject(f, { name: "Late", slug: "late" }),
  "create-record": (f) => ({ object_id: f.objectId, values: {} }),
  "create-upload": (f) => inProject(f, { content_type: "text/plain", size_bytes: 1 }),
  decide: (f) => onStep(f, { outcome: "Approve" }),
  delegate: (f) =>
    inProject(f, { to_actor_id: f.otherActorId, requirement_kinds: ["review"], ends_at: later }),
  "delegate-across-projects": (f) => ({
    project_ids: [f.projectId],
    to_actor_id: f.otherActorId,
    requirement_kinds: ["review"],
    ends_at: later,
  }),
  "delete-comment": (f) => ({ comment_id: f.commentId }),
  "discard-import": onImport,
  "duplicate-process": (f) => onProcess(f, { name: "Copy", slug: "copy" }),
  "enable-template": (f) => inProject(f, { template: "purchase-request" }),
  "freeze-page": (f) => onPage(f, { revision_id: id(), text_hash: "a".repeat(64) }),
  "import-source-item": (f) => ({
    document_id: f.documentId,
    provider: "memory",
    item_id: "item",
    version: "v-1",
  }),
  "link-context": (f) => onCase(f, { url: "https://example.com/brief" }),
  "link-meeting": (f) => onCase(f, { join_url: "https://zoom.us/j/1" }),
  "map-import": (f) => onImport(f, { mapping: [null] }),
  "migrate-case": (f) => onCase(f, { process_version_id: id() }),
  "override-veto": reasoned,
  "read-upload": (f) => inProject(f, { file_id: id() }),
  reassign: (f) => onStep(f, { assignee_actor_ids: null }),
  reconfirm: (f) => onCase(f, { decision_id: id() }),
  remind: onStep,
  "remove-requirement": reasoned,
  "rename-form": (f) => ({ form_id: f.formId, name: "Renamed" }),
  "rename-policy": (f) => ({ policy_id: f.policyId, name: "Renamed" }),
  "rename-process": (f) => onProcess(f, { name: "Renamed" }),
  "reopen-case": (f) => onCase(f, { reason: "Archived." }),
  "reopen-requirement": reasoned,
  "resolve-comment": (f) => ({ comment_id: f.commentId, resolved: true }),
  "restore-attribute": (f) => ({ attribute_id: f.attributeId }),
  "restore-form": (f) => ({ form_id: f.formId }),
  "restore-import": onImport,
  "restore-page-revision": (f) => onPage(f, { revision_id: id(), base_revision_id: id() }),
  "restore-policy": (f) => ({ policy_id: f.policyId }),
  "restore-process": onProcess,
  "resume-capture": onMeeting,
  "review-import": (f) => onImport(f, { column: 0, raw: "Acme" }),
  "run-checks": onStep,
  "save-form-version": (f) => ({
    form_id: f.formId,
    schema: { schemaVersion: 1, fields: [{ slug: "why", label: "Why", type: "text" }] },
  }),
  "save-page-revision": (f) => onPage(f, { base_revision_id: id(), content: doc }),
  "save-policy-version": (f) => ({
    policy_id: f.policyId,
    text: "Archived.",
    effective_from: "2026-01-01",
  }),
  "save-process-version": (f) => onProcess(f, { definition: f.definition }),
  "send-notice-again": (f) => onCase(f, { delivery_failure_id: id() }),
  "set-access-code": (f) => onCase(f, { actor_id: f.otherActorId, code: "123456" }),
  "set-fact": (f) => onCase(f, { attribute: "amount", value: "1" }),
  "start-capture": onMeeting,
  "start-case": (f) => inProject(f, { process_id: f.processId, intake_values: { item: "Desk" } }),
  "submit-form": (f) => inProject(f, { form_id: f.formId, values: {} }),
  "suggest-page-edit": (f) => onPage(f, { base_revision_id: id(), content: doc }),
  "suggest-return-asks": (f) => onStep(f, { outcome: "Return" }),
  "take-page-writer": onPage,
  "undo-import": onImport,
  "unlink-context": (f) => onCase(f, { context_item_id: id() }),
  "update-attribute": (f) => ({ attribute_id: f.attributeId, name: "Renamed" }),
  "update-comment": (f) => ({ comment_id: f.commentId, body: "Changed." }),
  "update-document": (f) => ({ document_id: f.documentId, name: "Renamed" }),
  "update-object": (f) => ({ object_id: f.objectId, name: "Renamed" }),
  "update-record": (f) => ({ record_id: f.recordId, values: {} }),
  "update-records": (f) => ({ records: [{ record_id: f.recordId, values: {} }] }),
  "upload-transcript": (f) =>
    onMeeting(f, { format: "webvtt", body: "WEBVTT\n\n00:00.000 --> 00:01.000\nHello.\n" }),
  "waive-requirement": reasoned,
};

/** Every write that does not declare `archived: "allowed"`: the registry's own list, not a copy. */
const guarded = operations
  .filter((o) => o.kind !== "read" && (o.errors ?? []).includes("project-archived"))
  .map((o) => o.name)
  .sort();

/**
 * Nothing changes in an archived Project (DECISIONS.md): every write that names it or reaches it
 * through a row is refused `project-archived`, whichever way it meets the guard (registry/execute.ts
 * `archivedGuard`, or its handler's `refuseArchived` after the read).
 */
describe("an archived project", () => {
  it("has an input here for exactly the writes that list project-archived", () => {
    expect(Object.keys(inputs).sort()).toEqual(guarded);
  });

  describe.skipIf(!hasDatabase())("refuses", () => {
    let h: Harness;
    let f: Fixture;
    beforeAll(async () => {
      h = await createHarness();
      const project = await h.run<{ id: string }>("create-project", "admin", { name: NAME });
      const enabled = await h.enable("purchase-request", project.id);
      const at = { project_id: project.id, process_id: enabled.process.id };
      const { current_version } = await h.run<{
        current_version: { definition: ProcessDefinition };
      }>("get-process", "admin", at);
      const object = await h.run<{ id: string }>("create-object", "admin", {
        project_id: project.id,
        name: "Vendor",
        plural_name: "Vendors",
        slug: "vendor",
      });
      const attribute = await h.run<{ id: string }>("create-attribute", "admin", {
        object_id: object.id,
        name: "Name",
        slug: "name",
        type: "text",
      });
      const record = await h.run<{ id: string }>("create-record", "admin", {
        object_id: object.id,
        values: {},
      });
      const comment = await h.run<{ id: string }>("create-comment", "admin", {
        record_id: record.id,
        body: "Before the archive.",
      });
      const imported = await h.run<{ id: string }>("create-import", "admin", {
        object_id: object.id,
        file_name: "vendors.csv",
        text: "Name\nAcme",
      });
      const policy = await h.run<{ id: string }>("create-policy", "admin", {
        project_id: project.id,
        name: "Spending",
        slug: "spending",
      });
      const document = await h.run<{ id: string }>("create-document", "admin", {
        project_id: project.id,
        document_type_slug: "quote",
        name: "Quote",
      });
      await h.run("archive-project", "admin", { project_id: project.id });
      f = {
        projectId: project.id,
        objectId: object.id,
        attributeId: attribute.id,
        recordId: record.id,
        commentId: comment.id,
        importId: imported.id,
        formId: enabled.form_id,
        policyId: policy.id,
        documentId: document.id,
        processId: enabled.process.id,
        definition: current_version.definition,
        otherActorId: h.people.reviewer.id,
      };
    });
    afterAll(async () => {
      await h?.close();
    });

    /** The sentence each write answers: the guard's, or, where a write words its own, that. */
    const sentence = refusals.projectArchived(NAME).message;
    const sentences: Record<string, string> = {
      // Delegating across Projects names the archived one in a sentence of its own.
      "delegate-across-projects": `${NAME} is archived, so no one delegates in it.`,
    };
    it.each(guarded)("%s", async (name) => {
      const input = inputs[name];
      if (!input) throw new Error(`${name} has no input`);
      const refused = h.run(name, "admin", input(f));
      await expect(refused).rejects.toSatisfy(refusedWith("project-archived"));
      await expect(refused).rejects.toMatchObject({ message: sentences[name] ?? sentence });
    });
  });
});
