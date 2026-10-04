import type { VerificationReport } from "@ofrecord/schemas";
import type { Ref } from "react";

/** Each finding's message as the server wrote it, in its order: only `message` is shown. */
export function ProcessReport({
  report,
  heading,
  headingLevel = 4,
}: {
  report: VerificationReport;
  heading?: Ref<HTMLHeadingElement>;
  headingLevel?: 3 | 4;
}) {
  const Heading = headingLevel === 3 ? "h3" : "h4";
  return (
    <div className="flex flex-col gap-1">
      <Heading ref={heading} tabIndex={-1} className="font-medium outline-none">
        Verification report
      </Heading>
      {report.findings.length > 0 ? (
        <ul className="list-disc pl-5">
          {report.findings.map((f, i) => (
            <li key={i}>{f.message}</li>
          ))}
        </ul>
      ) : (
        <p>No findings.</p>
      )}
    </div>
  );
}
