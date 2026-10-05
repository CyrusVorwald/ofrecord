import type { Finding, VerificationReport } from "@ofrecord/schemas";
import type { Ref } from "react";

/** Each finding's message as the server wrote it, in its order: only `message` is shown. */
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
      <Findings findings={report.findings} />
    </div>
  );
}

/**
 * The findings, or "No findings."; a finding `actionOf` answers an action for is a button that
 * takes the reader to the part it is about.
 */
export function Findings({
  findings,
  actionOf,
}: {
  findings: Finding[];
  actionOf?: (finding: Finding) => (() => void) | undefined;
}) {
  if (!findings.length) return <p>No findings.</p>;
  return (
    <ul className="list-disc pl-5">
      {findings.map((f, i) => {
        const action = actionOf?.(f);
        return (
          <li key={i}>
            {action ? (
              <button
                type="button"
                onClick={action}
                className="rounded-sm text-left align-top text-pretty underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 max-md:py-3"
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

/** What a version changes, or changed, a sentence each as the server wrote it. */
export const Changes = ({ changes }: { changes: string[] }) => (
  <ul className="list-disc pl-5">
    {changes.map((change, i) => (
      <li key={i}>{change}</li>
    ))}
  </ul>
);
