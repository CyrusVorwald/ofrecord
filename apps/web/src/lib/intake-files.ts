import type { CheckRunView, TypeSource } from "@ofrecord/schemas";
import { guessedByRule } from "@ofrecord/schemas/file-type";
import { INTAKE_FILES_MAX, INTAKE_FILES_TOTAL_BYTES } from "@ofrecord/schemas/lists";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ApiError, apiFetch, type Output } from "./api";
import { counted } from "./format";
import { uuidv7 } from "./ids";
import { useNewest } from "./newest";
import { isSignedOut, setSessionEnded } from "./session";
import { putFile } from "./upload";

// The files a new case's form holds (wave 7; docs/client/starting-a-case.md, Starting a case;
// docs/interaction-standard.md, IN-1, EF-3, EF-5). Each file uploads the moment it lands, a soft
// write: reserved as `intake`, sent to its signed link, and read once there (`read-upload`), so its
// text is in hand before the submit. The server then answers each file's type (the only type, its
// name, or a Check's proposal) and the values its Checks read in it, offered under the fields they
// compare, never filled. Nothing here is a command: the files bind only with the start.

type Answer = Output<"run-checks">;
export type Accepted = NonNullable<Answer["accepts"]>[number];
export type Offer = NonNullable<Answer["offers"]>[number];

type AnsweredFile = NonNullable<Answer["files"]>[number];

const uploadMissing = (error: unknown) =>
  error instanceof ApiError && error.refusal?.code === "upload-missing";

/** What `run-checks` reads beyond the form: the values, where taken ones came from, the files. */
const readOf = (
  { values, sources }: { values: Record<string, unknown>; sources: Record<string, unknown> },
  ready: readonly IntakeFile[],
) => ({
  values,
  ...(Object.keys(sources).length ? { sources: sources as never } : {}),
  files: ready.map(fileToRead),
});

/** A ready file as `run-checks` reads it. */
const fileToRead = (f: IntakeFile) => ({
  file_id: f.fileId as string,
  original_name: f.name,
  ...(f.type ? { document_type_slug: f.type } : {}),
});

/** The type the answer gives a file that has none yet. */
const typedBy = (answer: Answer, f: IntakeFile): AnsweredFile["type"] | undefined => {
  if (f.type) return undefined;
  return answer.files?.find((x) => x.file_id === f.fileId)?.type ?? undefined;
};

/** A file with what the answer says of it: its sentence, and a type where it had none. */
function answered(answer: Answer, f: IntakeFile): IntakeFile {
  const a = answer.files?.find((x) => x.file_id === f.fileId);
  if (!a) return f;
  const type = typedBy(answer, f);
  if (!type) return { ...f, sentence: a.sentence };
  return {
    ...f,
    type: type.slug,
    source: type.source,
    checkRunId: type.check_run_id,
    sentence: a.sentence,
  };
}

/** One file the form holds, as its chip shows it. */
export interface IntakeFile {
  key: string;
  /** The upload's id, once reserved. */
  fileId: string | null;
  /** The file's own name, which the document takes unless renamed. */
  name: string;
  /** The document's name, when the person renamed it from the chip's menu. */
  rename: string | null;
  size: number;
  status: "uploading" | "ready" | "failed" | "gone";
  /** The share of the bytes sent, while it uploads. */
  progress: number | null;
  /** Why it was refused or stopped, the server's sentence; null when it was not. */
  problem: string | null;
  type: string | null;
  source: TypeSource | null;
  checkRunId: string | null;
  /**
   * Whether the person said the type proposed is right ("Quote? · Confirm"), so it binds as
   * proposed; a type they chose is theirs already (clarity review, minor 9).
   */
  confirmed: boolean;
  /** The engine's sentence when the file seems written to steer its Check. */
  sentence: string | null;
}

/** What a file keeps in the form's kept draft, so a reload or another device shows its chip. */
export interface KeptFile {
  file_id: string;
  name: string;
  size: number;
  type: string | null;
  type_source: TypeSource | null;
  check_run_id: string | null;
  rename: string | null;
  /** Whether its proposed type was confirmed; a draft kept before this has none. */
  confirmed?: boolean;
}

/** A file as the form keeps it. */
const keptFile = (f: IntakeFile): KeptFile | null =>
  f.fileId && f.status === "ready"
    ? {
        file_id: f.fileId,
        name: f.name,
        size: f.size,
        type: f.type,
        type_source: f.source,
        check_run_id: f.checkRunId,
        rename: f.rename,
        confirmed: f.confirmed,
      }
    : null;

/** A chip for a file the kept draft names, which `read-upload` confirms is still there. */
const fromKept = (k: KeptFile): IntakeFile => ({
  key: k.file_id,
  fileId: k.file_id,
  name: k.name,
  rename: k.rename,
  size: k.size,
  status: "ready",
  progress: null,
  problem: null,
  type: k.type,
  source: k.type_source,
  checkRunId: k.check_run_id,
  confirmed: k.confirmed ?? false,
  sentence: null,
});

/**
 * Whether a chip shows its type as proposed ("Quote?"): set by a name or a Check, or guessed by
 * elimination among the `accepts` (`guessedByRule`), not asserted, nor yet confirmed.
 */
export const proposed = (f: IntakeFile, accepts: readonly Pick<Accepted, "slug" | "name">[]) =>
  f.type !== null &&
  !f.confirmed &&
  (f.source === "file_name" ||
    f.source === "check" ||
    (f.source === "only_type" && guessedByRule(f.name, f.type, accepts)));

/** The sentence a refused upload shows at its chip: the server's, or that it stopped. */
const problemOf = (error: unknown) =>
  error instanceof ApiError
    ? (error.issues?.[0]?.message ?? error.message)
    : "The upload stopped. Check your connection, then try again.";

const upd = (files: IntakeFile[], key: string, patch: Partial<IntakeFile>) =>
  files.map((f) => (f.key === key ? { ...f, ...patch } : f));

/**
 * The form's files, kept with its draft (`kept`, `onKeep`), and what the server reads in them: their
 * types, the types they may take, and the values offered. `values` and `sources` are the form's,
 * which a value read in a file is compared with and accepted by.
 */
export function useIntakeFiles({
  projectId,
  processId,
  form,
  kept,
  onKeep,
}: {
  projectId: string;
  processId: string;
  form: string;
  kept: readonly KeptFile[];
  onKeep: (files: KeptFile[]) => void;
}) {
  const [files, setFiles] = useState<IntakeFile[]>(() => kept.map(fromKept));
  const [accepts, setAccepts] = useState<Accepted[]>([]);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [runs, setRuns] = useState<CheckRunView[]>([]);
  const current = useRef(files);
  current.current = files;
  const bytes = useRef(new Map<string, File>());
  const aborts = useRef(new Map<string, AbortController>());
  const newest = useNewest();
  const latest = useRef<{ values: Record<string, unknown>; sources: Record<string, unknown> }>({
    values: {},
    sources: {},
  });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      for (const a of aborts.current.values()) a.abort();
    },
    [],
  );

  // Applied at once, so what reads the files next (a read, a settle) reads them as now.
  const change = (next: (was: IntakeFile[]) => IntakeFile[]) => {
    const now = next(current.current);
    current.current = now;
    setFiles(now);
    onKeep(now.flatMap((f) => keptFile(f) ?? []));
  };

  /** Asks the server what it reads in the ready files, and applies the newest answer. */
  const read = async (again = 0) => {
    const ready = current.current.filter((f) => f.status === "ready" && f.fileId);
    if (!ready.length) {
      setOffers([]);
      setRuns([]);
      return;
    }
    const n = newest.next();
    try {
      const answer = await apiFetch(
        "run-checks",
        { project_id: projectId, process_id: processId, form, ...readOf(latest.current, ready) },
        { idempotencyKey: uuidv7() },
      );
      if (!newest.apply(n)) return;
      // A file typed by this answer is read again for its type's Checks, once.
      if (apply(answer) && again < 1) await read(again + 1);
    } catch (error) {
      if (isSignedOut(error)) setSessionEnded(true);
      if (uploadMissing(error)) recheck();
    }
  };

  /** Shows an answer; says whether it typed a file that had no type. */
  const apply = (answer: Answer) => {
    setAccepts(answer.accepts ?? []);
    setOffers(answer.offers ?? []);
    setRuns(answer.items);
    const typedNow = current.current.some((f) => typedBy(answer, f));
    change((was) => was.map((f) => answered(answer, f)));
    return typedNow;
  };

  const readSoon = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void read(), 600);
  };

  /** Each kept file not yet confirmed there; one the server no longer has asks to be added again. */
  const recheck = () => {
    for (const f of current.current.filter((x) => x.status === "ready" && x.fileId)) {
      apiFetch(
        "read-upload",
        { project_id: projectId, file_id: f.fileId as string },
        { idempotencyKey: uuidv7() },
      ).catch((error: unknown) => {
        if (uploadMissing(error))
          change((was) => upd(was, f.key, { status: "gone", problem: "Add this file again." }));
      });
    }
  };

  const upload = async (key: string, file: File) => {
    const controller = new AbortController();
    aborts.current.set(key, controller);
    const { signal } = controller;
    change((was) => upd(was, key, { status: "uploading", progress: 0, problem: null }));
    try {
      const reserved = await apiFetch(
        "create-upload",
        {
          project_id: projectId,
          content_type: file.type,
          size_bytes: file.size,
          purpose: "intake",
          original_name: file.name,
        },
        { idempotencyKey: uuidv7(), signal },
      );
      change((was) => upd(was, key, { fileId: reserved.file_id }));
      await putFile(reserved.upload, file, {
        signal,
        onProgress: (share) => setFiles((was) => upd(was, key, { progress: share })),
      });
      await apiFetch(
        "read-upload",
        { project_id: projectId, file_id: reserved.file_id },
        { idempotencyKey: uuidv7(), signal },
      );
      change((was) => upd(was, key, { status: "ready", progress: null }));
      readSoon();
    } catch (error) {
      if (signal.aborted) return;
      if (isSignedOut(error)) setSessionEnded(true);
      change((was) =>
        upd(was, key, { status: "failed", progress: null, problem: problemOf(error) }),
      );
    } finally {
      aborts.current.delete(key);
    }
  };

  // A kept draft's files are checked once, as the form opens.
  const recheckOnOpen = useEffectEvent(recheck);
  useEffect(() => recheckOnOpen(), []);

  return {
    files,
    accepts,
    offers,
    /** The runs over the files, whose sentences show under the field each compares. */
    runs,
    /** Whether the form holds as many files as it takes. */
    full: files.length >= INTAKE_FILES_MAX,
    /** The files as the kept draft names them, to bring back after a Discard. */
    kept: () => current.current.flatMap((f) => keptFile(f) ?? []),
    /** The files a draft read after the form opened names, into a form that holds none yet. */
    restore(arrived: readonly KeptFile[]) {
      if (current.current.length) return;
      change(() => arrived.map(fromKept));
      recheck();
      readSoon();
    },
    /** Adds dropped, pasted, or chosen files, each uploading as it lands. */
    add(chosen: Iterable<File>) {
      const room = INTAKE_FILES_MAX - current.current.length;
      const taken = [...chosen].slice(0, Math.max(room, 0));
      // Past 256 MB in all, a file is shown and not sent, saying why (the challenge's cap).
      let held = current.current.reduce((sum, f) => sum + f.size, 0);
      const added = taken.map((file): IntakeFile => {
        held += file.size;
        const over = held > INTAKE_FILES_TOTAL_BYTES;
        return {
          key: uuidv7(),
          fileId: null,
          name: file.name,
          rename: null,
          size: file.size,
          status: over ? "failed" : "uploading",
          progress: over ? null : 0,
          problem: over ? "The files are past 256 MB in all. Remove one to add this." : null,
          type: null,
          source: null,
          checkRunId: null,
          confirmed: false,
          sentence: null,
        };
      });
      change((was) => [...was, ...added]);
      added.forEach((f, i) => {
        bytes.current.set(f.key, taken[i] as File);
        if (f.status === "uploading") void upload(f.key, taken[i] as File);
      });
    },
    /** Uploads a failed file again, with a new reservation: a link partly used is never reused. */
    retry(key: string) {
      const file = bytes.current.get(key);
      if (file) void upload(key, file);
    },
    remove(key: string) {
      aborts.current.get(key)?.abort();
      bytes.current.delete(key);
      change((was) => was.filter((f) => f.key !== key));
      readSoon();
    },
    /** The person's choice of type, from the chip's menu: theirs, whatever proposed it. */
    choose(key: string, slug: string) {
      change((was) => upd(was, key, { type: slug, source: "person", checkRunId: null }));
      readSoon();
    },
    /** The type proposed is right, one press: it binds as proposed, by what proposed it. */
    confirm(key: string) {
      change((was) => upd(was, key, { confirmed: true }));
    },
    rename(key: string, name: string | null) {
      change((was) => upd(was, key, { rename: name?.trim() || null }));
    },
    /**
     * The form's values and accepted sources changed: read the files against them again, but only
     * when a field a file's Check reads changed, so a keystroke elsewhere stores no run (review N6).
     */
    compare(
      values: Record<string, unknown>,
      sources: Record<string, unknown>,
      watched: readonly string[],
    ) {
      const was = latest.current;
      latest.current = { values, sources };
      const moved = watched.some(
        (slug) =>
          JSON.stringify(was.values[slug]) !== JSON.stringify(values[slug]) ||
          JSON.stringify(was.sources[slug]) !== JSON.stringify(sources[slug]),
      );
      if (moved && current.current.some((f) => f.status === "ready")) readSoon();
    },
    /** Clears every file, after a start, for the next case. */
    clear() {
      for (const a of aborts.current.values()) a.abort();
      bytes.current.clear();
      change(() => []);
      setOffers([]);
      setRuns([]);
    },
  };
}

export type IntakeFiles = ReturnType<typeof useIntakeFiles>;

/** The files a start binds: each ready one with its type and where it came from. */
export const filesToStart = (files: readonly IntakeFile[]) =>
  files.flatMap((f) =>
    f.status === "ready" && f.fileId && f.type
      ? [
          {
            file_id: f.fileId,
            original_name: f.name,
            document_type_slug: f.type,
            type_source: f.source ?? ("person" as const),
            ...(f.source === "check" && f.checkRunId ? { check_run_id: f.checkRunId } : {}),
            ...(f.rename ? { name: f.rename } : {}),
          },
        ]
      : [],
  );

/**
 * The ready files whose type is still proposed ("Quote?"), which a Submit asks about first: a guess
 * binds only once the person confirms it or chooses another (clarity review, minor 9).
 */
export const unconfirmed = (
  files: readonly IntakeFile[],
  accepts: readonly Pick<Accepted, "slug" | "name">[],
) => files.filter((f) => f.status === "ready" && proposed(f, accepts));

/** What the files say when a Submit finds `file` proposed: its name, and its type asked. */
export function confirmAsk(file: IntakeFile, accepts: readonly Pick<Accepted, "slug" | "name">[]) {
  const type = accepts.find((a) => a.slug === file.type)?.name;
  const name = file.rename ?? file.name;
  return type
    ? `Say what ${name} is: confirm ${type}, or choose its type.`
    : `Say what ${name} is.`;
}

/**
 * Why Submit waits, said beside it (docs/interaction-standard.md, CP-4): files still uploading, a
 * file that failed, or one with no type; null when nothing holds it.
 */
export function filesHold(files: readonly IntakeFile[]): string | null {
  const uploading = files.filter((f) => f.status === "uploading").length;
  if (uploading) return `Waiting for ${counted(uploading, "file")}.`;
  if (files.some((f) => f.status === "failed" || f.status === "gone"))
    return "Try the file again, or remove it.";
  if (files.some((f) => !f.type)) return "Say what each file is.";
  return null;
}
