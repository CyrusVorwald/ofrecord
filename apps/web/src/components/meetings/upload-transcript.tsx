import { Button } from "@ofrecord/ui/components/button";
import { UploadIcon } from "lucide-react";
import { useId, useRef } from "react";
import { ErrorMessage } from "@/components/error-message";
import { problemAt } from "@/components/fields";
import { keys } from "@/lib/keys";
import { useWrite } from "@/lib/writes";

interface OnMeeting {
  project_id: string;
  meeting_id: string;
}

/**
 * A transcript file as the meeting's transcript (ADR 0018, section 2): a WebVTT file from Teams,
 * Zoom, Meet, or any tool, its speakers as the file names them, not confirmed. Once. A file over
 * the contract's size is refused by its check in the browser before it is sent, and what is wrong
 * with the file shows as an alert under it, as an import's does.
 */
export function UploadTranscript({ at }: { at: OnMeeting }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const upload = useWrite("upload-transcript", {
    invalidates: [keys.meeting(at.meeting_id), keys.transcript(at.meeting_id)],
  });
  const send = async (file: File) => {
    upload.mutate({ ...at, format: "webvtt", body: await file.text() });
  };
  const problem = problemAt(upload.error, "body");
  return (
    <div className="flex flex-col gap-1">
      <input
        ref={input}
        id={id}
        type="file"
        accept=".vtt,text/vtt"
        aria-label="Transcript file"
        tabIndex={-1}
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void send(file);
          e.target.value = "";
        }}
      />
      <Button
        size="sm"
        variant="ghost"
        touch
        className="self-start"
        aria-describedby={`${id}-limits`}
        disabled={upload.isPending}
        onClick={() => input.current?.click()}
      >
        <UploadIcon aria-hidden />
        {upload.isPending ? "Uploading…" : "Upload transcript"}
      </Button>
      <p id={`${id}-limits`} className="text-xs text-muted-foreground">
        A WebVTT file (.vtt) from Teams, Zoom, Meet, or another tool, up to 3 MB.
      </p>
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : (
        upload.error && <ErrorMessage error={upload.error} />
      )}
    </div>
  );
}
