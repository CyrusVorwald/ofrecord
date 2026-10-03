import { Button } from "@ofrecord/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@ofrecord/ui/components/empty";
import type { ReactNode } from "react";

export function NoProjects({ organization }: { organization: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>You are not in a project yet</EmptyTitle>
        <EmptyDescription>
          An administrator of {organization} can add you to one. Its cases appear here once they do.
        </EmptyDescription>
      </EmptyHeader>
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

export function NoProcessToStart({ project }: { project: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>Cases cannot be started here yet</EmptyTitle>
        <EmptyDescription>Ask an administrator of {project} to set up a process.</EmptyDescription>
      </EmptyHeader>
    </Empty>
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
export function NotAnAdministrator({ back }: { back: ReactNode }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>Settings are for administrators</EmptyTitle>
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
          <Button variant="outline" onClick={clear.onClick} className="max-md:h-11">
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
