import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { fileName, MAX_PDF_READ_BYTES } from "@ofrecord/schemas/limits";
import { Button } from "@ofrecord/ui/components/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Progress, ProgressLabel, ProgressValue } from "@ofrecord/ui/components/progress";
import { type FormEvent, useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { Section } from "@/components/section";
import { ApiError, type Output } from "@/lib/api";
import { focusShown } from "@/lib/focus";
import { useOnline } from "@/lib/online";
import { usePendingIndicator } from "@/lib/pending";
import { isSignedOut } from "@/lib/session";
import { useAddFile } from "@/lib/upload";

const CHOOSE_FILE = "add-file";
const OFFLINE = "You are offline. Adding a file needs a connection.";

/** Puts focus on the section's button, for a reader who turns to add a file. */
export const focusAddFile = () => focusShown(document.getElementById(CHOOSE_FILE));

/** A failure the section shows; a session that ended is the shell's to say. */
const shown = (error: unknown) => (error && !isSignedOut(error) ? error : null);

/**
 * Adding a file to a requirement (docs/client-architecture.md, Adding a file). The server says
 * whether it may be added and, for a type the requirement already has, which document it replaces.
 */
export function AddFile({
  detail,
  requirement,
  leads,
  onAdded,
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  /** Whether the section's button is the panel's primary one. */
  leads: boolean;
  onAdded: (result: Extract<Output<"add-evidence">, { history_id: string | null }>) => void;
}) {
  const id = useId();
  const online = useOnline();
  const flow = useAddFile({
    projectId: detail.case.project_id,
    caseId: detail.case.id,
    requirementId: requirement.id,
  });
  const picker = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [chosenType, setType] = useState<string | null>(null);
  const [name, setName] = useState("");
  const { accepts } = requirement.evidence;
  // A fixed type no longer accepted falls to the first that is, shown and sent alike.
  const chosen = accepts.find((t) => t.slug === chosenType) ?? accepts[0];
  const type = chosen?.slug ?? "";
  const replaces = chosen?.replaces ?? null;
  const uploading = flow.progress !== null;
  const showProgress = usePendingIndicator(uploading);
  const busy = uploading || flow.adding;
  const failed = flow.failure?.file === file ? flow.failure.error : null;
  const atFile = failed instanceof ApiError && failed.status === 400 ? failed : null;
  const stopped = failed && !atFile ? failed : null;
  const nameIssue =
    flow.commandError instanceof ApiError
      ? flow.commandError.issues?.find((i) => i.path[0] === "name")?.message
      : undefined;
  const choose = () => picker.current?.click();

  const ids = (part: string) => `${id}-${part}`;

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!file) return;
    const result = await flow.add(file, type, replaces ? "" : name);
    if (!result) return;
    setFile(null);
    setType(null);
    setName("");
    onAdded(result);
  };

  return (
    <Section title="Add a file" level={3} className="flex flex-col gap-2 border-b pb-6">
      <form noValidate onSubmit={add} className="flex flex-col gap-4">
        {accepts.length > 1 ? (
          <Field>
            <FieldLabel htmlFor={ids("type")}>What is it?</FieldLabel>
            <NativeSelect
              id={ids("type")}
              value={type}
              disabled={busy}
              aria-describedby={replaces ? ids("replaces") : undefined}
              onChange={(event) => setType(event.target.value)}
              className="w-full max-md:*:data-[slot=native-select]:h-11"
            >
              {accepts.map((t) => (
                <NativeSelectOption key={t.slug} value={t.slug}>
                  {t.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        ) : (
          <p className="text-sm">
            <span className="text-muted-foreground">What is it? </span>
            {accepts[0]?.name}
          </p>
        )}
        {replaces && (
          <p id={ids("replaces")} className="-mt-2 text-sm text-pretty text-muted-foreground">
            {replaces.sentence}
          </p>
        )}
        <Field>
          {file ? (
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
              <span id={ids("file")} className="min-w-0 text-sm font-medium wrap-anywhere">
                {file.name}
              </span>
              <Button
                type="button"
                variant="link"
                disabled={busy}
                aria-describedby={atFile ? ids("fileError") : undefined}
                onClick={choose}
                className="h-auto p-0 max-md:min-h-11"
              >
                Choose another file
              </Button>
            </div>
          ) : (
            <FieldDescription id={ids("limit")}>
              Up to {MAX_PDF_READ_BYTES / 2 ** 20} MB.
            </FieldDescription>
          )}
          <input
            ref={picker}
            type="file"
            hidden
            onChange={(event) => {
              const [picked] = event.target.files ?? [];
              if (picked) {
                setFile(picked);
                // A name the reader typed is kept; the one offered follows the file.
                if (!file || name === fileName(file.name)) setName(fileName(picked.name));
                setType(type);
              }
              // Cleared, so choosing the same file again is heard.
              event.target.value = "";
            }}
          />
          {atFile && <FieldError id={ids("fileError")}>{atFile.message}</FieldError>}
        </Field>
        {file && !replaces && (
          <Field>
            <FieldLabel htmlFor={ids("name")}>Name</FieldLabel>
            <Input
              id={ids("name")}
              value={name}
              maxLength={255}
              disabled={busy}
              aria-invalid={nameIssue ? true : undefined}
              aria-describedby={nameIssue ? ids("nameError") : undefined}
              onChange={(event) => setName(event.target.value)}
              className="max-md:h-11"
            />
            {nameIssue && <FieldError id={ids("nameError")}>{nameIssue}</FieldError>}
          </Field>
        )}
        {showProgress && (
          <div className="flex items-center gap-3">
            <Progress value={Math.round((flow.progress ?? 0) * 100)} className="flex-1 gap-2">
              <ProgressLabel className="font-normal">Uploading</ProgressLabel>
              <ProgressValue />
            </Progress>
            <Button
              variant="ghost"
              type="button"
              onClick={() => {
                flow.cancel();
                focusAddFile();
              }}
              className="max-md:h-11"
            >
              Cancel
            </Button>
          </div>
        )}
        {shown(stopped) && <ErrorMessage error={stopped} />}
        {!failed && !uploading && !nameIssue && shown(flow.commandError) && (
          <ErrorMessage error={flow.commandError} />
        )}
        {!online && (
          <p id={ids("offline")} className="text-sm text-muted-foreground">
            {OFFLINE}
          </p>
        )}
        <CommandButton
          id={CHOOSE_FILE}
          type={file ? "submit" : "button"}
          variant={leads ? "default" : "outline"}
          pending={flow.adding}
          disabled={uploading}
          aria-describedby={
            [file ? ids("file") : ids("limit"), !online && ids("offline")]
              .filter(Boolean)
              .join(" ") || undefined
          }
          onClick={file ? undefined : choose}
          className="w-full max-md:h-11"
        >
          {!file ? "Choose file" : stopped ? "Try again" : "Add file"}
        </CommandButton>
      </form>
    </Section>
  );
}
