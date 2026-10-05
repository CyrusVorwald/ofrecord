import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { ErrorMessage } from "@/components/error-message";

export interface Pages {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError?: boolean;
  error?: unknown;
  fetchNextPage: () => unknown;
}

/** Reads the next page; a read that fails says so under the button, which asks again. */
export function ShowMore({
  pages,
  id,
  onMore,
  variant = "outline",
}: {
  pages: Pages | undefined;
  id?: string;
  onMore?: () => void;
  variant?: "outline" | "ghost";
}) {
  if (!pages?.hasNextPage) return null;
  return (
    <div className={cn("flex flex-col gap-2", variant === "ghost" && "m-3")}>
      <Button
        id={id}
        variant={variant}
        onClick={() => {
          onMore?.();
          void pages.fetchNextPage();
        }}
        disabled={pages.isFetchingNextPage}
        aria-busy={pages.isFetchingNextPage || undefined}
        touch
        className="w-fit"
      >
        {pages.isFetchingNextPage ? "Loading" : "Show more"}
      </Button>
      {pages.isFetchNextPageError && !pages.isFetchingNextPage ? (
        <ErrorMessage error={pages.error} />
      ) : null}
    </div>
  );
}
