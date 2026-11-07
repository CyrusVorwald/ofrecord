import type { Finding, VerificationReport } from "@ofrecord/schemas";
import type { Ref } from "react";

/**
 * A saved report: its findings by level, what blocks saving first, then the warnings, then the ok
 * ones muted, as an open card shows them (AU-6).
 */
export function ProcessReport({
  report,
  heading,
  headingLevel = 4,
}: {
  report: VerificationReport;
  heading?: Ref<HTMLHeadingElement>;
  headingLevel?: 2 | 3 | 4;
}) {
  const Heading = `h${headingLevel}` as const;
  return (
    <div className="flex flex-col gap-1">
      <Heading ref={heading} tabIndex={-1} className="font-medium outline-none">
        Verification report
      </Heading>
      <FindingsByLevel
        findings={report.findings}
        heading={headingLevel === 4 ? "p" : `h${(headingLevel + 1) as 3 | 4}`}
      />
    </div>
  );
}

/**
 * The findings, or "No findings."; a finding `actionOf` answers an action for is a button that
 * takes the reader to the part it is about.
 */
export function Findings<F extends { message: string }>({
  findings,
  actionOf,
}: {
  findings: F[];
  actionOf?: ((finding: F) => (() => void) | undefined) | undefined;
}) {
  if (!findings.length) return <p>No findings.</p>;
  // Each item a row with its own marker, so a finding that is a button keeps its marker on its
  // first line (AUT-X4), as a list's disc would not beside a touch-height button.
  return (
    <ul className="flex flex-col">
      {findings.map((f, i) => {
        const action = actionOf?.(f);
        return (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: the server's findings in its order, two of which may read alike
            key={i}
            className="flex items-baseline gap-2"
          >
            {/* An empty mark on the first line's baseline, raised to the middle of its letters. */}
            <span aria-hidden className="mb-1 size-1 shrink-0 rounded-full bg-current" />
            {action ? (
              <button
                type="button"
                onClick={action}
                className="rounded-sm text-left align-top text-pretty underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-3"
              >
                {f.message}
              </button>
            ) : (
              f.message
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Findings by level, as the editor's rail and a card show them: what blocks saving under its
 * heading, then the warnings, else "No findings.", in the foreground; then the ok ones, which only
 * a card shows, as muted as its other notes.
 */
export function FindingsByLevel({
  findings,
  actionOf,
  heading = "h3",
}: {
  findings: Finding[];
  actionOf?: (finding: Finding) => (() => void) | undefined;
  /** A card's label is no heading, since the card has none to rank under. */
  heading?: "h3" | "h4" | "p";
}) {
  const of = (level: Finding["level"]) => findings.filter((f) => f.level === level);
  const [blocking, warnings, ok] = [of("blocking"), of("warning"), of("ok")];
  const Heading = heading;
  return (
    <>
      {blocking.length > 0 && (
        <div className="flex flex-col gap-1 text-foreground">
          <Heading className="mt-2 font-medium">Blocks saving</Heading>
          <Findings findings={blocking} actionOf={actionOf} />
        </div>
      )}
      {(warnings.length > 0 || !(blocking.length || ok.length)) && (
        <div className="text-foreground">
          <Findings findings={warnings} actionOf={actionOf} />
        </div>
      )}
      {ok.length > 0 && <Findings findings={ok} />}
    </>
  );
}

/** What a version changes, or changed, a sentence each as the server wrote it. */
export const Changes = ({ changes }: { changes: string[] }) => (
  <ul className="list-disc pl-5">
    {changes.map((change, i) => (
      <li
        // biome-ignore lint/suspicious/noArrayIndexKey: the server's sentences in its order, two of which may read alike
        key={i}
      >
        {change}
      </li>
    ))}
  </ul>
);
