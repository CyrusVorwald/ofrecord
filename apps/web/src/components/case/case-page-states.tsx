import { buttonVariants } from "@ofrecord/ui/components/button";
import { Link } from "@tanstack/react-router";
import { NotHere } from "@/components/empty-states";
import { firstView } from "@/lib/case-list";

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
