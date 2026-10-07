import { buttonVariants } from "@ofrecord/ui/components/button";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { Link } from "@tanstack/react-router";
import { NotHere } from "@/components/empty-states";
import { firstView } from "@/lib/case-list";

export function CasePageSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-1 flex-col xl:flex-row">
      <span className="sr-only">Loading the case</span>
      <div className="flex min-w-0 flex-1 flex-col gap-6 px-4 py-6 md:px-8">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-7 w-3/5" />
        </div>
        <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
          {[0, 1, 2].map((n) => (
            <div key={n} className="flex flex-col gap-1.5">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-4 w-28" />
            </div>
          ))}
        </div>
        <Skeleton className="h-8 w-64" />
        <div className="flex flex-col divide-y">
          {[0, 1, 2, 3].map((n) => (
            <div key={n} className="flex flex-col gap-2 py-3">
              <div className="flex items-center justify-between gap-3">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-5 w-16 rounded-4xl" />
              </div>
              <Skeleton className="h-3 w-4/5" />
            </div>
          ))}
        </div>
      </div>
      <div className="hidden w-80 flex-col gap-4 border-l px-6 py-6 xl:flex">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-4 w-40" />
        <Skeleton className="mt-4 h-3 w-16" />
        <Skeleton className="h-4 w-52" />
      </div>
    </div>
  );
}

/** A case that does not exist or is hidden, with the way back to the project's cases. */
export function CaseNotFound({ projectSlug }: { projectSlug: string }) {
  return (
    <div className="flex flex-1 p-6">
      <NotHere
        title="Case not found"
        description="This case does not exist, or you cannot see it. Check the link, or find the case in the list."
        action={
          <Link
            to="/projects/$projectSlug/cases"
            params={{ projectSlug }}
            search={firstView}
            className={buttonVariants({ variant: "outline", touch: true })}
          >
            Back to cases
          </Link>
        }
      />
    </div>
  );
}
