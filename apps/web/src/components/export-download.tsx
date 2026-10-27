import { Button } from "@ofrecord/ui/components/button";
import { useMutation, useQuery } from "@tanstack/react-query";
import { DownloadIcon } from "lucide-react";
import { ErrorMessage } from "@/components/error-message";
import { exportLink } from "@/lib/files";
import { saveFrom } from "@/lib/save-file";
import { exportRow } from "@/lib/tables";

/**
 * Download of an export its reader asked for (wave 7, RL-1): a list's, from its Inbox notice and
 * its own page, where its email leads. Each press asks for a fresh link, which the server records;
 * once its 7 days are over, it says the file was removed.
 */
export function ExportDownload({
  exportId,
  compact = false,
  className,
}: {
  exportId: string;
  /** An icon button, as on an Inbox row; else the word beside it. */
  compact?: boolean;
  className?: string;
}) {
  const row = useQuery(exportRow(exportId)).data;
  // The toast's own way to save it, so a file is saved one way wherever it is asked for.
  const download = useMutation({
    networkMode: "always",
    mutationFn: () => saveFrom(exportLink(exportId)),
  });
  if (row?.status === "expired")
    return (
      <p className="text-sm text-muted-foreground">
        This export expired and its file was removed. Export the list again.
      </p>
    );
  return (
    <div className="flex flex-col gap-1">
      <Button
        variant={compact ? "ghost" : "outline"}
        size={compact ? "icon-sm" : "sm"}
        touch
        className={className}
        aria-label={compact ? `Download ${row?.filename ?? "the export"}` : undefined}
        disabled={download.isPending}
        focusableWhenDisabled
        onClick={() => download.mutate()}
      >
        <DownloadIcon aria-hidden />
        {!compact && "Download"}
      </Button>
      {download.error && <ErrorMessage error={download.error} />}
    </div>
  );
}
