import { citationsIn } from "@ofrecord/schemas/page-text";
import type { ReactNode } from "react";
import { referenceClasses } from "./reference-classes";

/**
 * A reason as written, each citation in it (ADR 0016, section 2) drawn as a reference is drawn in a
 * page, its label alone, and the rest as typed.
 */
export function ReasonText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const c of citationsIn(text)) {
    parts.push(text.slice(at, c.start));
    parts.push(
      <span key={c.start} className={referenceClasses} title="A citation">
        {c.label}
      </span>,
    );
    at = c.end;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}
