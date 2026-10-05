import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";

export interface Pages {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => unknown;
}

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
      className={cn("w-fit", variant === "ghost" && "m-3")}
    >
      {pages.isFetchingNextPage ? "Loading" : "Show more"}
    </Button>
  );
}
