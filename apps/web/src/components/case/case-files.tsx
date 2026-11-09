import type { CaseDetail, RequirementEvaluation, TypeSource } from "@ofrecord/schemas";
import { guessedByRule, typesForFiles } from "@ofrecord/schemas/file-type";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { OfflineNote } from "@/components/command-button";
import { Section } from "@/components/section";
import { ApiError, apiFetch, type Output } from "@/lib/api";
import { commandRequest, sendCommand } from "@/lib/command";
import { focusShown } from "@/lib/focus";
import { uuidv7 } from "@/lib/ids";
import { isSignedOut, setSessionEnded } from "@/lib/session";
import { putFile } from "@/lib/upload";
import { type Chip, ChooseFiles, FileChips } from "./file-drop";

// Files added to a requirement after its case started (wave 7; docs/client/case-page.md, Adding
// a file; docs/interaction-standard.md, IN-1, EF-1, EF-5): dropped anywhere on the requirement's
// detail, pasted, or chosen several at once. Each uploads as it lands, a soft write; its type is
// the requirement's own rule (the only type, or the one still missing), else proposed by its name,
// else asked; then each is added by `add-evidence`, a command per file, never optimistic, its chip
// saying Adding until the server answers. A file of a type already here asks first: Replace makes
// it that document's new version, Add as new a document beside it.

const CHOOSE_FILE = "add-file";
const OFFLINE = "You are offline. Adding a file needs a connection.";

/** Puts focus on Choose files, for a reader who turns to add a file. */
export const focusAddFile = () => focusShown(document.getElementById(CHOOSE_FILE));

type Added = Extract<Output<"add-evidence">, { history_id: string | null }>;

interface CaseFile extends Chip {
  fileId: string | null;
  source: TypeSource | null;
  /** The person answered the replace prompt: a new document beside the one there. */
  asNew: boolean | null;
}

const upd = (files: CaseFile[], key: string, patch: Partial<CaseFile>) =>
  files.map((f) => (f.key === key ? { ...f, ...patch } : f));

const problemOf = (error: unknown) =>
  error instanceof ApiError
    ? (error.issues?.[0]?.message ?? error.message)
    : "The upload stopped. Check your connection, then try again.";

/** The `add-evidence` body for one uploaded, typed file. */
const addBody = (
  detail: CaseDetail,
  requirementId: string,
  f: CaseFile,
  fileId: string,
  type: string,
) => ({
  project_id: detail.case.project_id,
  case_id: detail.case.id,
  kind: "document" as const,
  requirement_id: requirementId,
  file_id: fileId,
  document_type_slug: type,
  original_name: f.name,
  type_source: f.source ?? ("person" as const),
  ...(f.asNew ? { as_new: true } : {}),
  ...(f.rename ? { name: f.rename } : {}),
});

/**
 * Uploaded files not added yet, by case and requirement, kept for the session's life, so a person
 * who leaves the page and comes back finds them as they left them (S4); their uploads are kept on
 * the server an hour.
 */
const waiting = new Map<string, CaseFile[]>();

/** Forgets every file waiting to be added, as a story starts afresh. */
export const forgetWaitingFiles = () => waiting.clear();

/** The files a requirement's detail holds until each is added, and what adds them. */
export function useCaseFiles({
  detail,
  requirement,
  onAdded,
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  onAdded: (result: Added) => void;
}) {
  const queryClient = useQueryClient();
  const place = `${detail.case.id}:${requirement.id}`;
  const [files, setFiles] = useState<CaseFile[]>(() => waiting.get(place) ?? []);
  const current = useRef(files);
  useLayoutEffect(() => {
    current.current = files;
  });
  const bytes = useRef(new Map<string, File>());
  const aborts = useRef(new Map<string, AbortController>());
  const queue = useRef(Promise.resolve());
  useEffect(
    () => () => {
      for (const a of aborts.current.values()) a.abort();
    },
    [],
  );
  const { accepts } = requirement.evidence;
  // Applied at once, so a settle right after reads the files as now.
  const set = (next: (was: CaseFile[]) => CaseFile[]) => {
    const now = next(current.current);
    current.current = now;
    setFiles(now);
    // Uploaded files not added yet wait here for the person's return to the page (S4).
    const kept = now.filter((f) => f.fileId && (f.status === "ready" || f.status === "failed"));
    if (kept.length) waiting.set(place, kept);
    else waiting.delete(place);
  };

  /** Adds one ready file, one command after another, so each reads the case the last one left. */
  const send = (key: string) => {
    queue.current = queue.current.then(async () => {
      const f = current.current.find((x) => x.key === key);
      if (!f?.fileId || !f.type) return;
      set((was) => upd(was, key, { status: "adding", problem: null }));
      try {
        const input = addBody(detail, requirement.id, f, f.fileId, f.type);
        const { result } = await sendCommand(
          queryClient,
          commandRequest("add-evidence", input, uuidv7()),
          input.case_id,
        );
        set((was) => was.filter((x) => x.key !== key));
        bytes.current.delete(key);
        onAdded(result as Added);
      } catch (error) {
        if (isSignedOut(error)) setSessionEnded(true);
        set((was) => upd(was, key, { status: "ready", problem: problemOf(error) }));
      }
    });
  };

  /**
   * Where a typed, uploaded file goes next: added; a prompt when it would replace a document, whose
   * Replace or Add as new also takes a proposed type; or, for a proposed type, Add as its type, one
   * press (S4, EF-5), so a replace is two presses at most with the drop.
   */
  const settle = (key: string) => {
    const f = current.current.find((x) => x.key === key);
    if (f?.status !== "ready" || !f.type) return;
    const replaces = accepts.find((a) => a.slug === f.type)?.replaces;
    if (replaces && f.asNew === null) {
      set((was) => upd(was, key, { replaces: replaces.sentence }));
      return;
    }
    if (!f.proposed) send(key);
  };

  const upload = async (key: string, file: File) => {
    const controller = new AbortController();
    aborts.current.set(key, controller);
    const { signal } = controller;
    set((was) => upd(was, key, { status: "uploading", progress: 0, problem: null }));
    try {
      const reserved = await apiFetch(
        "create-upload",
        {
          project_id: detail.case.project_id,
          content_type: file.type,
          size_bytes: file.size,
          original_name: file.name,
        },
        { idempotencyKey: uuidv7(), signal },
      );
      await putFile(reserved.upload, file, {
        signal,
        onProgress: (share) => set((was) => upd(was, key, { progress: share })),
      });
      set((was) => upd(was, key, { status: "ready", progress: null, fileId: reserved.file_id }));
      settle(key);
    } catch (error) {
      if (signal.aborted) return;
      if (isSignedOut(error)) setSessionEnded(true);
      set((was) => upd(was, key, { status: "failed", progress: null, problem: problemOf(error) }));
    } finally {
      aborts.current.delete(key);
    }
  };

  return {
    files,
    accepts: accepts.map((a) => ({ slug: a.slug, name: a.name })),
    add(chosen: Iterable<File>) {
      const landed = [...chosen];
      const typed = typesForFiles(accepts, [
        ...current.current.map((f) => ({ name: f.name, type: f.type ?? undefined })),
        ...landed.map((f) => ({ name: f.name })),
      ]).slice(current.current.length);
      const added = landed.map(
        (file, i): CaseFile => ({
          key: uuidv7(),
          fileId: null,
          name: file.name,
          rename: null,
          size: file.size,
          status: "uploading",
          progress: 0,
          problem: null,
          type: typed[i]?.slug ?? null,
          source: typed[i]?.source ?? null,
          // A guess is added only once the person says so (EF-5), never unseen.
          proposed:
            typed[i]?.source === "file_name" ||
            (typed[i]?.source === "only_type" &&
              guessedByRule(file.name, typed[i]?.slug ?? "", accepts)),
          asNew: null,
        }),
      );
      set((was) => [...was, ...added]);
      added.forEach((f, i) => {
        bytes.current.set(f.key, landed[i] as File);
        void upload(f.key, landed[i] as File);
      });
    },
    acts: {
      choose: (key: string, slug: string) => {
        set((was) =>
          upd(was, key, {
            type: slug,
            source: "person",
            proposed: false,
            asNew: null,
            replaces: null,
          }),
        );
        settle(key);
      },
      remove: (key: string) => {
        aborts.current.get(key)?.abort();
        bytes.current.delete(key);
        set((was) => was.filter((f) => f.key !== key));
      },
      retry: (key: string) => {
        const file = bytes.current.get(key);
        if (file) void upload(key, file);
      },
      replace: (key: string, asNew: boolean) => {
        set((was) => upd(was, key, { asNew, replaces: null, proposed: false }));
        send(key);
      },
      accept: (key: string) => {
        set((was) => upd(was, key, { proposed: false }));
        send(key);
      },
    },
  };
}

export type CaseFiles = ReturnType<typeof useCaseFiles>;

/**
 * The requirement's files: what it asks for, its files until each is added, and Choose files, the
 * panel's primary control while documents are missing. A drop or a paste anywhere on the detail
 * reaches the same files (`useFileTarget` on the detail).
 */
export function CaseFilesSection({ files, leads }: { files: CaseFiles; leads: boolean }) {
  return (
    <Section title="Add files" level={3} className="flex flex-col gap-3 border-b pb-6">
      <FileChips
        label="Files being added"
        chips={files.files}
        accepts={files.accepts}
        acts={files.acts}
      />
      <ChooseFiles id={CHOOSE_FILE} onFiles={files.add} variant={leads ? "brand" : "outline"} />
      <OfflineNote id={`${CHOOSE_FILE}-offline`}>{OFFLINE}</OfflineNote>
    </Section>
  );
}
