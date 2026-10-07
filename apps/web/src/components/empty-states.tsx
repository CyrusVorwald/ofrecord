import { buttonVariants } from "@ofrecord/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@ofrecord/ui/components/empty";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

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
