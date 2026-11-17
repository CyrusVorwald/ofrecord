import { cn } from "@ofrecord/ui/lib/utils";
import { useNavigate } from "@tanstack/react-router";
import { UploadIcon } from "lucide-react";
import { type DragEvent, useEffect, useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { problemAt } from "@/components/fields";
import { focusShown } from "@/lib/focus";
import { decodeSpreadsheet } from "@/lib/imports";
import { keys } from "@/lib/keys";
import type { DataObject, Project } from "@/lib/tables";
import { useWrite } from "@/lib/writes";

const CHOOSE_FILE = "import-choose";

/**
 * The first step of an import (wave 7, OR-7), as Attio's Upload file: a CSV dropped on the area or
 * chosen, read as text in the browser and sent whole; the server reads it, matches its columns, and
 * the import's page opens on its plan. What is wrong with the file is the contract's sentence,
 * shown under the area, so the browser holds no rule of its own about it: a file over the
 * contract's size is refused by its check in the browser before it is sent, as a transcript's is.
 * A file the browser cannot read says so there, and nothing is sent.
 */
export function ImportUpload({ project, object }: { project: Project; object: DataObject }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const [over, setOver] = useState(false);
  const create = useWrite("create-import", { invalidates: [keys.lists("imports")] });
  useEffect(() => focusShown(document.getElementById(CHOOSE_FILE)), []);
  // Files the browser could not read in a row, counted so each one is a new alert, said again;
  // a file it reads clears the count.
  const [unread, setUnread] = useState(0);
  const send = async (file: File) => {
    let text: string;
    try {
      text = decodeSpreadsheet(await file.arrayBuffer());
    } catch {
      // Changed or moved since it was chosen (NotReadableError), or too long to hold as text, about
      // 512 MiB (RangeError): nothing is sent, and an older answer does not show beside it.
      create.reset();
      setUnread((n) => n + 1);
      return;
    }
    setUnread(0);
    create.mutate(
      { object_id: object.id, file_name: file.name, text },
      {
        onSuccess: (job) =>
          void navigate({
            to: "/projects/$projectSlug/objects/$objectSlug/imports/$importId",
            params: { projectSlug: project.slug, objectSlug: object.slug, importId: job.id },
          }),
      },
    );
  };
  const drop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setOver(false);
    const file = event.dataTransfer.files[0];
    if (file && !create.isPending) void send(file);
  };
  const problem = problemAt(create.error, "text");
  return (
    <section
      aria-labelledby={`${id}-heading`}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
      className={cn(
        "flex flex-col items-center gap-3 rounded-lg border border-dashed px-4 py-12 text-center",
        over && "border-ring bg-accent",
      )}
    >
      <UploadIcon aria-hidden className="size-5 text-muted-foreground" />
      <h2 id={`${id}-heading`} className="font-medium">
        Drop a CSV file here
      </h2>
      <input
        ref={input}
        type="file"
        accept=".csv,text/csv"
        aria-label="CSV file"
        tabIndex={-1}
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void send(file);
          event.target.value = "";
        }}
      />
      <CommandButton
        id={CHOOSE_FILE}
        size="sm"
        variant="outline"
        touch
        write={create}
        showError={false}
        aria-describedby={`${id}-limits`}
        onClick={() => input.current?.click()}
      >
        Choose a CSV file
      </CommandButton>
      <p id={`${id}-limits`} className="max-w-prose text-sm text-pretty text-muted-foreground">
        The first row names the columns. Up to 5,000 rows and 2 MB. Save a spreadsheet as CSV to
        import it.
      </p>
      {unread > 0 || problem ? (
        <p key={unread} role="alert" className="text-sm text-destructive">
          {unread > 0 ? "This file could not be read." : problem}
        </p>
      ) : (
        create.error && <ErrorMessage error={create.error} />
      )}
    </section>
  );
}
