import { Progress as ProgressPrimitive } from "@base-ui/react/progress";
import { cn } from "cn";

/**
 * A page being read: a thin bar along the top of the screen whose light moves across it, still
 * for a reader who asks for reduced motion, as Linear's and GitHub's loading bars are. Indeterminate,
 * so a screen reader hears a busy progress bar by its name.
 */
function LoadingBar({ className, ...props }: Omit<ProgressPrimitive.Root.Props, "value">) {
  return (
    <ProgressPrimitive.Root
      value={null}
      data-slot="loading-bar"
      className={cn("pointer-events-none fixed inset-x-0 top-0 z-50", className)}
      {...props}
    >
      <ProgressPrimitive.Track className="relative h-0.5 w-full overflow-hidden bg-primary/10">
        <ProgressPrimitive.Indicator className="absolute inset-y-0 left-0 w-1/3 animate-loading-bar bg-primary motion-reduce:w-full motion-reduce:animate-none motion-reduce:opacity-60" />
      </ProgressPrimitive.Track>
    </ProgressPrimitive.Root>
  );
}

export { LoadingBar };
