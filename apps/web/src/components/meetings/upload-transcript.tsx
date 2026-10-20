import { Button } from "@ofrecord/ui/components/button";
import { UploadIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { keys } from "@/lib/keys";
import { useWrite } from "@/lib/writes";

interface OnMeeting {
  project_id: string;
  meeting_id: string;
}

/** The largest transcript file the API takes, as `upload-transcript` says. */
const MAX_CHARACTERS = 3_000_000;

/**
 * A transcript file as the meeting's transcript (ADR 0018, section 2): a WebVTT file from Teams,
 * Zoom, Meet, or any tool, its speakers as the file names them, not confirmed. Once.
 */
export function UploadTranscript({ at }: { at: OnMeeting }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [tooLarge, setTooLarge] = useState(false);
  const upload = useWrite("upload-transcript", {
    invalidates: [keys.meeting(at.meeting_id), keys.transcript(at.meeting_id)],
  });
  const send = async (file: File) => {
    const body = await file.text();
    setTooLarge(body.length > MAX_CHARACTERS);
    if (body.length <= MAX_CHARACTERS) upload.mutate({ ...at, format: "webvtt", body });
  };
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
        disabled={upload.isPending}
        onClick={() => input.current?.click()}
      >
        <UploadIcon aria-hidden />
        {upload.isPending ? "Uploading…" : "Upload transcript"}
      </Button>
      <p className="text-xs text-muted-foreground">
        A WebVTT file (.vtt), from Teams, Zoom, Meet, or another tool.
      </p>
      {tooLarge && <p className="text-sm text-destructive">The transcript is larger than 3 MB.</p>}
      {upload.error && <ErrorMessage error={upload.error} />}
    </div>
  );
}
