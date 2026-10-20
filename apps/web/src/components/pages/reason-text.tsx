import { citationsIn } from "@ofrecord/schemas/page-text";
import type { ReactNode } from "react";
import { WrittenCitation } from "@/components/citation-link";
import { referenceClasses } from "./reference-classes";

/**
 * A reason as written, each citation in it (ADR 0016, section 2) drawn as a reference is drawn in a
 * page, its label alone, opening what it cites, and the rest as typed.
 */
export function ReasonText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const c of citationsIn(text)) {
    parts.push(text.slice(at, c.start));
    parts.push(
      <WrittenCitation key={c.start} target={c} className={referenceClasses}>
        {c.label}
      </WrittenCitation>,
    );
    at = c.end;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}
