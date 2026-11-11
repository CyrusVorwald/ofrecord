import { buttonVariants } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { NEW_CASE_KEY } from "@/lib/actions";
import { newCaseOver } from "@/lib/new-case";

/**
 * The way to a new case in the Project, shown only to a reader who may start one: a link drawn as
 * a button. In the page header a phone shows its icon alone, at touch size, with the same name.
 */
export function NewCaseLink({ projectSlug, header }: { projectSlug: string; header?: boolean }) {
  return (
    <Link
      // New case over the list, at its own address (wave 7, CT-4).
      {...newCaseOver(projectSlug)}
      // In the header of the case list, where C opens it too (CL-7).
      aria-keyshortcuts={header ? NEW_CASE_KEY.aria : undefined}
      className={cn(
        buttonVariants({ variant: "outline", touch: true }),
        header && "max-md:size-11 max-md:px-0 max-md:pointer-coarse:px-0",
      )}
    >
      <PlusIcon aria-hidden />
      <span className={header ? "max-md:sr-only" : undefined}>New case</span>
    </Link>
  );
}
