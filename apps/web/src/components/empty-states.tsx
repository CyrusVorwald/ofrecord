import { buttonVariants } from "@ofrecord/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@ofrecord/ui/components/empty";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { mayStartCase, useSession } from "@/lib/session";
import { projectList } from "@/lib/tables";

/** The way to a project's templates, for a reader who may enable one where no process starts cases. */
export function EnableTemplateLink({ projectSlug }: { projectSlug: string }) {
  return (
    <Link to="/settings/projects/$slug" params={{ slug: projectSlug }} className={buttonVariants()}>
      Enable a template
    </Link>
  );
}

/**
 * What is not here, said in `title`, why or whom to ask in `description`, and a way on in `action`
 * when there is one. The title is the page's heading unless the page already has one, when
 * `level` is 2.
 */
export function NotHere({
  title,
  description,
  action,
  level = 1,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  level?: 1 | 2;
}) {
  const Heading = level === 1 ? "h1" : "h2";
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <Heading>{title}</Heading>
        </EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

/**
 * The ways on from an empty Inbox or My work for a member with nothing yet (CMP-5): the first open
 * project's cases, and New case there when they may start one. Nothing without an open project.
 */
export function FirstSteps() {
  const session = useSession();
  const project = useQuery(projectList).data?.items.find((p) => !p.archived_at);
  if (!project) return null;
  return (
    <div className="flex flex-wrap justify-center gap-2">
      <Link
        to="/projects/$projectSlug/cases"
        params={{ projectSlug: project.slug }}
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        {project.name} cases
      </Link>
      {mayStartCase(session, project) && (
        <Link
          to="/projects/$projectSlug/cases/new"
          params={{ projectSlug: project.slug }}
          className={buttonVariants({ size: "sm" })}
        >
          New case
        </Link>
      )}
    </div>
  );
}
