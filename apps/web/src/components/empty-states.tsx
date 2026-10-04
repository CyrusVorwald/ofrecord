import { Button, buttonVariants } from "@ofrecord/ui/components/button";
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
        <EmptyTitle>Cases cannot be started here yet</EmptyTitle>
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

/** A reader who may not start a case, and the way `back` to the list. */
export function MayNotStartCases({ project, back }: { project: string; back: ReactNode }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>You cannot start cases in {project}</EmptyTitle>
        <EmptyDescription>
          Ask an administrator of {project} for a role that can start cases.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>{back}</EmptyContent>
    </Empty>
  );
}

/** A reader who administers nothing and typed the settings' address, and the way `back`. */
export const NotAnAdministrator = ({ back }: { back: ReactNode }) => (
  <NotHere title="Settings are for administrators" back={back} />
);

/** What cannot be done here, said in `title`, and the way `back`. */
export function NotHere({ title, back }: { title: string; back: ReactNode }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
      </EmptyHeader>
      <EmptyContent>{back}</EmptyContent>
    </Empty>
  );
}

/** A list with nothing in it: what is so, and a way back only from what the person set. */
export function NoMatches({
  title,
  clear,
}: {
  title: string;
  clear?: { label: string; onClick: () => void } | undefined;
}) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
      </EmptyHeader>
      {clear && (
        <EmptyContent>
          <Button variant="outline" onClick={clear.onClick} touch>
            {clear.label}
          </Button>
        </EmptyContent>
      )}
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
