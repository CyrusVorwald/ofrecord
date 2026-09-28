import { Button } from "@ofrecord/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@ofrecord/ui/components/empty";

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

export function NoCases() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>No cases yet</EmptyTitle>
        <EmptyDescription>Cases started in this project appear here.</EmptyDescription>
      </EmptyHeader>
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
