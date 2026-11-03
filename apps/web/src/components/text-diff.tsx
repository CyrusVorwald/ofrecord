import { cn } from "@ofrecord/ui/lib/utils";
import { counted as countedNoun } from "@/lib/format";
import { type DiffLine, diffCounts, lineDiff } from "@/lib/text-diff";

/** A run of unchanged lines longer than this shows its first and last line around a count. */
const CONTEXT = 1;

type Shown = DiffLine | { kind: "hidden"; count: number };

/** The lines shown: every change, with a line of unchanged text on each side, the rest counted. */
function shownLines(lines: DiffLine[]): Shown[] {
  const shown: Shown[] = [];
  let run: DiffLine[] = [];
  const flush = (atStart: boolean, atEnd: boolean) => {
    const head = atStart ? 0 : CONTEXT;
    const tail = atEnd ? 0 : CONTEXT;
    if (run.length > head + tail + 1) {
      shown.push(...run.slice(0, head));
      shown.push({ kind: "hidden", count: run.length - head - tail });
      shown.push(...run.slice(run.length - tail));
    } else shown.push(...run);
    run = [];
  };
  lines.forEach((line) => {
    if (line.kind === "same") run.push(line);
    else {
      flush(shown.length === 0, false);
      shown.push(line);
    }
  });
  flush(shown.length === 0, true);
  return shown;
}

/** "2 lines added, 1 line removed", leaving out a count of none; empty when nothing changed. */
export const changedLines = ({ added, removed }: { added: number; removed: number }) =>
  [
    added && `${countedNoun(added, "line")} added`,
    removed && `${countedNoun(removed, "line")} removed`,
  ]
    .filter(Boolean)
    .join(", ");

/**
 * What changed between two texts, line by line, as GitHub shows a file between revisions (wave 7,
 * AU-9, AUT-X3): a count of the lines added and removed, then each change in place, a removed line
 * before the line that replaced it, with a line kept on either side and the rest counted. Shared by
 * the policy editor's "What changes" and a version's "Changes from version N", and kept generic for
 * comparing any two versions.
 */
export function TextDiff({
  before,
  after,
  counted = true,
}: {
  before: string;
  after: string;
  /** False where the count is already said, as a version row's disclosure says it. */
  counted?: boolean;
}) {
  const lines = lineDiff(before, after);
  const { added, removed } = diffCounts(lines);
  if (!added && !removed) return <p className="text-muted-foreground">The text is the same.</p>;
  return (
    <div className="flex flex-col gap-2">
      {counted && <p className="text-muted-foreground">{changedLines({ added, removed })}.</p>}
      <div className="flex flex-col overflow-hidden rounded-md border text-sm">
        {shownLines(lines).map((line, i) =>
          line.kind === "hidden" ? (
            <p
              // biome-ignore lint/suspicious/noArrayIndexKey: the diff's lines in their order, drawn from the two texts alone
              key={i}
              className="bg-muted px-3 py-1 text-xs text-muted-foreground"
            >
              {countedNoun(line.count, "unchanged line")}
            </p>
          ) : (
            <DiffRow
              // biome-ignore lint/suspicious/noArrayIndexKey: the diff's lines in their order, drawn from the two texts alone
              key={i}
              line={line}
            />
          ),
        )}
      </div>
    </div>
  );
}

function DiffRow({ line }: { line: DiffLine }) {
  const mark = line.kind === "added" ? "+" : line.kind === "removed" ? "−" : "";
  const Tag = line.kind === "added" ? "ins" : line.kind === "removed" ? "del" : "span";
  return (
    <p
      className={cn(
        "flex gap-2 px-3 py-0.5 break-words whitespace-pre-wrap",
        line.kind === "added" && "bg-success/10",
        line.kind === "removed" && "bg-destructive/10",
        line.kind === "same" && "text-muted-foreground",
      )}
    >
      <span aria-hidden className="w-3 shrink-0 select-none">
        {mark}
      </span>
      <Tag className="min-w-0 flex-1 no-underline">
        {line.kind !== "same" && (
          <span className="sr-only">{line.kind === "added" ? "Added: " : "Removed: "}</span>
        )}
        {line.text || " "}
      </Tag>
    </p>
  );
}
