import { contextSourceWords } from "@ofrecord/schemas/context";
import { Button } from "@ofrecord/ui/components/button";
import { Input } from "@ofrecord/ui/components/input";
import { SearchIcon } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { CitationLink } from "@/components/citation-link";
import { ErrorMessage } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { apiFetch, type Output } from "@/lib/api";
import { formatAge, formatDateTime } from "@/lib/format";
import { keys } from "@/lib/keys";
import { useWrite } from "@/lib/writes";

interface OnCase {
  project_id: string;
  case_id: string;
}

type Found = Output<"search-context">;
type Lead = Found["leads"][number];

const appOf = (source: string) =>
  contextSourceWords[source as keyof typeof contextSourceWords] ?? source;

const recordWords: Record<Found["records"][number]["kind"], string> = {
  policy: "Policy",
  decision: "Decision",
  evidence: "Evidence",
  case: "Closed case",
};

/**
 * Search for a case (ADR 0014, section 7; docs/client-architecture.md, Context): the connected apps
 * as the reader, and OfRecord's own policies, decisions, evidence, and closed cases. What it finds
 * elsewhere are leads, held in this panel alone and gone when it closes; Attach brings one onto the
 * case, read again as the reader. The coverage note says what was searched, as whom.
 */
export function ContextSearch({ at }: { at: OnCase }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  if (!open)
    return (
      <Button touch variant="ghost" size="sm" className="self-start" onClick={() => setOpen(true)}>
        <SearchIcon aria-hidden />
        Search
      </Button>
    );
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setProblem(undefined);
    setPending(true);
    try {
      setFound(await apiFetch("search-context", { ...at, q: q.trim() }));
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setPending(false);
    }
  };
  const close = () => {
    setOpen(false);
    setFound(null);
    setQ("");
  };
  return (
    <section aria-label="Search" className="flex w-full flex-col gap-3">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <Input
            id={id}
            autoFocus
            type="search"
            aria-label="Search connected apps and OfRecord"
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${id}-error` : undefined}
            placeholder="Search mail, Teams, files, and OfRecord"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="max-w-md"
          />
          <Button type="submit" size="sm" touch disabled={!q.trim() || pending}>
            {pending ? "Searching" : "Search"}
          </Button>
          <Button type="button" variant="ghost" size="sm" touch onClick={close}>
            Close
          </Button>
        </div>
        <FieldProblem id={id} problem={problem} alert />
      </form>
      {found && <Results at={at} found={found} />}
    </section>
  );
}

function Results({ at, found }: { at: OnCase; found: Found }) {
  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="px-2 text-xs text-muted-foreground">
        {found.coverage.sentence}
      </p>
      {found.leads.length > 0 && (
        <section aria-label="Leads" className="flex flex-col gap-1">
          <h3 className="px-2 text-xs font-medium text-muted-foreground">
            Leads from other apps, not on the case until attached
          </h3>
          <ul className="flex flex-col">
            {found.leads.map((lead) => (
              <li key={`${lead.provider}:${lead.ref}`}>
                <LeadRow at={at} lead={lead} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {found.records.length > 0 && (
        <section aria-label="In OfRecord" className="flex flex-col gap-1">
          <h3 className="px-2 text-xs font-medium text-muted-foreground">In OfRecord</h3>
          <ul className="flex flex-col">
            {found.records.map((r) => (
              <li key={`${r.kind}:${r.id}`} className="flex flex-col px-2 py-1 text-sm">
                <span>
                  <span className="text-muted-foreground">{recordWords[r.kind]} · </span>
                  <CitationLink href={r.href} className="hover:underline">
                    {r.title}
                  </CitationLink>
                </span>
                {r.excerpt && <span className="text-muted-foreground">{r.excerpt}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {found.leads.length === 0 && found.records.length === 0 && (
        <p className="px-2 text-sm text-muted-foreground">Nothing found.</p>
      )}
    </div>
  );
}

/** A lead: its app, title (a link back to it), author, when, the words around the match, and Attach. */
function LeadRow({ at, lead }: { at: OnCase; lead: Lead }) {
  const attach = useWrite("attach-lead", { invalidates: [keys.context(at.case_id)] });
  const title = lead.url ? (
    <a href={lead.url} target="_blank" rel="noreferrer" className="truncate hover:underline">
      {lead.title}
    </a>
  ) : (
    <span className="truncate">{lead.title}</span>
  );
  return (
    <div className="flex flex-col gap-1 rounded-md px-2 py-1 text-sm hover:bg-accent">
      <div className="flex min-h-9 items-center gap-3 max-md:min-h-11">
        <span className="shrink-0 text-muted-foreground">{appOf(lead.source)}</span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className="shrink-0 truncate text-muted-foreground max-md:hidden">
          {lead.author.name}
        </span>
        <time
          dateTime={lead.occurred_at}
          title={formatDateTime(lead.occurred_at)}
          className="shrink-0 text-muted-foreground tabular-nums"
        >
          {formatAge(lead.occurred_at)}
        </time>
        <Button
          size="sm"
          variant="outline"
          touch
          disabled={attach.isPending || attach.isSuccess}
          onClick={() => attach.mutate({ ...at, provider: lead.provider, ref: lead.ref })}
        >
          {attach.isSuccess ? "Attached" : attach.isPending ? "Attaching" : "Attach"}
        </Button>
      </div>
      {lead.excerpt && <p className="text-muted-foreground">{lead.excerpt}</p>}
      {attach.error && <ErrorMessage error={attach.error} />}
    </div>
  );
}
