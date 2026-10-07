import { Button } from "@ofrecord/ui/components/button";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { Tip } from "@ofrecord/ui/components/tip";
import { DownloadIcon } from "lucide-react";
import type { LinkRead, useDownload } from "@/lib/files";

/**
 * Download, named by `label`, reading the link `read` answers at each press: an icon with its tip,
 * or with `text` an outlined button that says it; a spinner while the link is read.
 */
export function DownloadButton({
  download,
  read,
  label,
  text = false,
  className,
}: {
  download: ReturnType<typeof useDownload>;
  read: LinkRead;
  label: string;
  text?: boolean;
  className?: string;
}) {
  const button = (
    <Button
      variant={text ? "outline" : "ghost"}
      size={text ? "sm" : "icon-sm"}
      disabled={download.isPending}
      focusableWhenDisabled
      aria-busy={download.isPending || undefined}
      aria-label={label}
      onClick={() => download.mutate(read)}
      touch
      className={className}
    >
      {download.isPending ? <Spinner aria-hidden /> : <DownloadIcon aria-hidden />}
      {text && "Download"}
    </Button>
  );
  return text ? button : <Tip label="Download">{button}</Tip>;
}
