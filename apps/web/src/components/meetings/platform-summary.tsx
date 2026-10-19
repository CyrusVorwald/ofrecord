import type { PlatformSummary as Summary } from "@/lib/meetings";

/**
 * A platform's own AI summary (ADR 0018, section 2), kept apart from Your notes and the transcript
 * and labelled as the platform's, never read as OfRecord's: "Written by Microsoft 365 Copilot. Not
 * reviewed in OfRecord."
 */
export function PlatformSummary({ summary }: { summary: Summary }) {
  return (
    <article className="flex flex-col gap-3 text-sm">
      <p className="text-xs text-muted-foreground">{summary.label}</p>
      {summary.notes.map((note) => (
        <section key={`${note.title}:${note.text}`} className="flex flex-col gap-1">
          <h2 className="font-medium">{note.title}</h2>
          <p>{note.text}</p>
          {note.points.length > 0 && (
            <ul className="list-disc pl-5 text-muted-foreground">
              {note.points.map((p) => (
                <li key={`${p.title}:${p.text}`}>
                  {p.title}: {p.text}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
      {summary.action_items.length > 0 && (
        <section className="flex flex-col gap-1">
          <h2 className="font-medium">Action items</h2>
          <ul className="list-disc pl-5">
            {summary.action_items.map((a) => (
              <li key={`${a.title}:${a.text}`}>
                {a.text}
                {a.owner && <span className="text-muted-foreground"> ({a.owner})</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}
