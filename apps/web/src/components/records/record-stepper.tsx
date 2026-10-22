import { Button } from "@ofrecord/ui/components/button";
import { Tip } from "@ofrecord/ui/components/tip";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { type Action, bind, useActions } from "@/lib/actions";
import { focusShown } from "@/lib/focus";
import { type RecordListPlace, type RecordStep, stepOf } from "@/lib/record-steps";
import { records } from "@/lib/tables";
import { RECORD_HEADING } from "./record-list";

/** J and K step through the list a record was opened from, as Attio's record and Linear's issue do. */
export const STEP_KEYS = { next: bind("j"), previous: bind("k") };

/**
 * Where the record sits in the list it was opened from (wave 7, OR-8): Previous and Next record,
 * then "2 of 34 in Parties", Attio's record header. A step replaces the record's history entry and
 * carries the list on, so Back still returns to the list. Nothing shows for a record opened by its
 * address, or one the list no longer holds.
 */
export function RecordStepper({
  projectSlug,
  objectSlug,
  recordId,
}: {
  projectSlug: string;
  objectSlug: string;
  recordId: string;
}) {
  const place = useLocation({ select: (location) => location.state.recordList });
  const navigate = useNavigate();
  // The list's own read, from the same cache the list filled.
  const read = useInfiniteQuery({
    ...records.infiniteListOptions(place?.input ?? { object_id: "", limit: 50 }),
    enabled: place !== undefined,
  });
  const pages = read.data?.pages ?? [];
  const step = place
    ? stepOf(
        pages.flatMap((page) => page.items.map((row) => row.id)),
        recordId,
        pages[0]?.total,
      )
    : undefined;
  const go = async (to: string | undefined, list: RecordListPlace) => {
    if (!to) return;
    await navigate({
      to: "/projects/$projectSlug/objects/$objectSlug/records/$recordId",
      params: { projectSlug, objectSlug, recordId: to },
      state: { recordList: list },
      replace: true,
    });
    focusShown(document.getElementById(RECORD_HEADING));
  };
  const next = async () => {
    if (!step || !place) return;
    if (step.next || !step.more) return go(step.next, place);
    // Past the rows read: the next page first, then its first row.
    const more = await read.fetchNextPage();
    const ids = (more.data?.pages ?? []).flatMap((page) => page.items.map((row) => row.id));
    return go(ids[ids.indexOf(recordId) + 1], place);
  };
  const previous = () => (step && place ? go(step.previous, place) : undefined);
  useActions(step ? stepActions(step, next, previous) : []);
  if (!step || !place) return null;
  return (
    <div className="flex min-w-0 items-center gap-1">
      <StepButton
        label="Previous record"
        shortcut={STEP_KEYS.previous}
        disabled={!step.previous}
        onClick={previous}
        Icon={ChevronUpIcon}
      />
      <StepButton
        label="Next record"
        shortcut={STEP_KEYS.next}
        disabled={!step.next && !step.more}
        onClick={next}
        Icon={ChevronDownIcon}
      />
      <span className="truncate text-sm text-muted-foreground tabular-nums max-md:sr-only">
        {step.position.toLocaleString()} of {step.total.toLocaleString()} in {place.name}
      </span>
    </div>
  );
}

/** Next and Previous record as the page's keys, each enabled while there is one. */
const stepActions = (step: RecordStep, next: () => unknown, previous: () => unknown): Action[] => [
  {
    id: "next-record",
    label: "Next record",
    group: "Record",
    key: STEP_KEYS.next,
    scope: "page",
    kind: "navigate",
    enabled: step.next !== undefined || step.more,
    disabledReason: "This is the list's last record.",
    run: next,
  },
  {
    id: "previous-record",
    label: "Previous record",
    group: "Record",
    key: STEP_KEYS.previous,
    scope: "page",
    kind: "navigate",
    enabled: step.previous !== undefined,
    disabledReason: "This is the list's first record.",
    run: previous,
  },
];

function StepButton({
  label,
  shortcut,
  disabled,
  onClick,
  Icon,
}: {
  label: string;
  shortcut: ReturnType<typeof bind>;
  disabled: boolean;
  onClick: () => unknown;
  Icon: typeof ChevronUpIcon;
}) {
  return (
    <Tip label={label} shortcut={shortcut.display}>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={label}
        aria-keyshortcuts={shortcut.aria}
        disabled={disabled}
        focusableWhenDisabled
        onClick={() => void onClick()}
        touch
      >
        <Icon aria-hidden />
      </Button>
    </Tip>
  );
}
