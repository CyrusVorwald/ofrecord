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

/** No open project: for a reader who may create one, the way to; for anyone else, whom to ask. */
export function NoProjects({ organization, create }: { organization: string; create?: ReactNode }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{create ? "No open projects" : "You are not in a project yet"}</EmptyTitle>
        {!create && (
          <EmptyDescription>
            An administrator of {organization} can add you to one. Its cases appear here once they
            do.
          </EmptyDescription>
        )}
      </EmptyHeader>
      {create && <EmptyContent>{create}</EmptyContent>}
    </Empty>
  );
}

/** A project with no cases, and the way to start one for a reader who may. */
export function NoCases({ start }: { start?: ReactNode }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>No cases yet</EmptyTitle>
        <EmptyDescription>Cases started in this project appear here.</EmptyDescription>
      </EmptyHeader>
      {start && <EmptyContent>{start}</EmptyContent>}
    </Empty>
  );
}

/** A project with no process to start a case under: the way to `setUp` one, or whom to ask. */
export function NoProcessToStart({ project, setUp }: { project: string; setUp?: ReactNode }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <h1>Cases cannot be started here yet</h1>
        </EmptyTitle>
        {!setUp && (
          <EmptyDescription>
            Ask an administrator of {project} to set up a process.
          </EmptyDescription>
        )}
      </EmptyHeader>
      {setUp && <EmptyContent>{setUp}</EmptyContent>}
    </Empty>
  );
}

/** The way to a project's templates, for a reader who may enable one where no process starts cases. */
export function EnableTemplateLink({ projectSlug }: { projectSlug: string }) {
  return (
    <Link to="/settings/projects/$slug" params={{ slug: projectSlug }} className={buttonVariants()}>
      Enable a template
    </Link>
  );
}

/** A reader who may not start a case, or a Project that is `archived`, and the way `back` to the list. */
export function MayNotStartCases({
  project,
  archived,
  back,
}: {
  project: string;
  archived?: boolean;
  back: ReactNode;
}) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <h1>You cannot start cases in {project}</h1>
        </EmptyTitle>
        <EmptyDescription>
          {archived
            ? `${project} is archived, so no case starts in it.`
            : `Ask an administrator of ${project} for a role that can start cases.`}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>{back}</EmptyContent>
    </Empty>
  );
}

/**
 * What is not here, said in `title`, and a way on when there is one. The title is the page's
 * heading unless the page already has one, when `level` is 2.
 */
export function NotHere({
  title,
  back,
  level = 1,
}: {
  title: string;
  back?: ReactNode;
  level?: 1 | 2;
}) {
  const Heading = level === 1 ? "h1" : "h2";
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <Heading>{title}</Heading>
        </EmptyTitle>
      </EmptyHeader>
      {back && <EmptyContent>{back}</EmptyContent>}
    </Empty>
  );
}

export function NothingWaiting() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>Nothing is waiting on you</EmptyTitle>
        <EmptyDescription>
          When a case needs you to decide or add something, it appears here.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
