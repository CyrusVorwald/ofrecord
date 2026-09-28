import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@ofrecord/ui/components/empty";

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
        <EmptyDescription>
          Cases started in this project appear here as they start.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
