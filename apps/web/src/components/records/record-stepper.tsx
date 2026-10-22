import { Button } from "@ofrecord/ui/components/button";
import { Tip } from "@ofrecord/ui/components/tip";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { type Action, bind, useActions } from "@/lib/actions";
import { focusShown } from "@/lib/focus";
import { type RecordListPlace, type RecordStep, readsOnTo, stepOf } from "@/lib/record-steps";
import { records } from "@/lib/tables";
import { RECORD_HEADING } from "./record-list";

/** J and K step through the list a record was opened from, as Attio's record and Linear's issue do. */
const STEP_KEYS = { next: bind("j"), previous: bind("k") };

/**
 * Where the record sits in the list it was opened from (wave 7, OR-8): Previous and Next record,
 * then "2 of 34 in Parties", Attio's record header. A step replaces the record's history entry and
 * carries the list on, so Back still returns to the list. Nothing shows for a record opened by its
 * address; one the list no longer holds keeps the neighbours it had (review S3).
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
  const ids = pages.flatMap((page) => page.items.map((row) => row.id));
  const fresh = place ? stepOf(ids, recordId, pages[0]?.total) : undefined;
  // The last step found, kept while the record is no longer in the list it came from, as a change
  // to the value the list filters or orders on takes it out (review S3): the reader keeps stepping.
  const held = useRef<RecordStep | undefined>(undefined);
  if (fresh) held.current = fresh;
  const step = fresh ?? held.current;
  // After a reload past the first page, the pages up to where the record stood are read again.
  const more = read.hasNextPage && !read.isFetchingNextPage;
  useEffect(() => {
    if (!fresh && readsOnTo(ids.length, place?.index, more)) void read.fetchNextPage();
  }, [fresh, ids.length, place?.index, more, read.fetchNextPage]);
  const go = async (to: string | undefined, list: RecordListPlace, index: number) => {
    if (!to) return;
    await navigate({
      to: "/projects/$projectSlug/objects/$objectSlug/records/$recordId",
      params: { projectSlug, objectSlug, recordId: to },
      state: { recordList: { ...list, index } },
      replace: true,
    });
    focusShown(document.getElementById(RECORD_HEADING));
  };
  const next = async () => {
    if (!step || !place) return;
    if (step.next || !step.more) return go(step.next, place, step.position);
    // Past the rows read: the next page first, then the row after this one, or, with this one gone
    // from the list, the row now where it stood.
    const loaded = await read.fetchNextPage();
    const after = (loaded.data?.pages ?? []).flatMap((page) => page.items.map((row) => row.id));
    const at = after.indexOf(recordId);
    return go(at < 0 ? after[step.position - 1] : after[at + 1], place, step.position);
  };
  const previous = () => (step && place ? go(step.previous, place, step.position - 2) : undefined);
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
