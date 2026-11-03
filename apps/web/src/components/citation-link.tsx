import { SOURCE_UNAVAILABLE } from "@ofrecord/schemas/page-text";
import { useQueryClient } from "@tanstack/react-query";
import { useMatch, useParams, useRouter } from "@tanstack/react-router";
import { type ReactNode, useId, useRef, useState } from "react";
import { AnchoredLayer } from "@/components/anchored-form";
import { ErrorMessage } from "@/components/error-message";
import { ApiError } from "@/lib/api";
import { followsInPlace, type WrittenTarget } from "@/lib/citations";
import { referenceTargetText } from "@/lib/pages";

/**
 * A citation's link (ADR 0016, section 2): where the server says it opens (`landingHref`), the same
 * from Ask, the brief, a page, a reason, or a search hit, as Linear's mention keeps its `href`.
 * A plain click opens it in place; a modified one is the browser's. With no place it is its words.
 */
export function CitationLink({
  href,
  className,
  title,
  children,
}: {
  href: string | null;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  if (!href)
    return (
      <span className={className} title={title}>
        {children}
      </span>
    );
  return (
    <a
      href={href}
      className={className}
      title={title}
      onClick={(e) => {
        if (!followsInPlace(e)) return;
        e.preventDefault();
        void router.navigate({ href });
      }}
    >
      {children}
    </a>
  );
}

/** The case the reader is on, which a written citation is read under; null off a case. */
function useCaseHere() {
  const project = useMatch({ from: "/_app/projects/$projectSlug", shouldThrow: false });
  const { caseId } = useParams({ strict: false }) as { caseId?: string };
  return project && caseId ? { project_id: project.context.project.id, case_id: caseId } : null;
}

/** What following a citation said: a quiet note beside it, or a failure anchored to it. */
type Said = { note: string } | { error: unknown } | null;

/** A failed read of a citation's target: unavailable when it is gone or no longer the reader's. */
const unavailable = (error: unknown) =>
  error instanceof ApiError && (error.code === "not_found" || error.code === "not_permitted");

/**
 * A citation written into text (a reason's, a comment's), which carries only what it names: asked
 * of the server when followed, as the reader reads it now, then opened where every citation opens.
 * What stops it is said beside it, never in a toast: "Source unavailable" when its target is gone
 * or no longer readable, "This has no page of its own." when it has no place, each a quiet note
 * that describes it; any other failure, a lost connection or a server fault, is the failure's own
 * sentence in a layer anchored to it.
 */
export function WrittenCitation({
  target,
  className,
  children,
}: {
  target: WrittenTarget;
  className?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const at = useCaseHere();
  const queryClient = useQueryClient();
  const [said, setSaid] = useState<Said>(null);
  const control = useRef<HTMLButtonElement>(null);
  const noteId = useId();
  if (!at)
    return (
      <span className={className} title="A citation">
        {children}
      </span>
    );
  const follow = async () => {
    setSaid(null);
    let href: string | null;
    try {
      ({ href } = await queryClient.fetchQuery(
        referenceTargetText(at, target.target_kind, target.target_id),
      ));
    } catch (error) {
      setSaid(unavailable(error) ? { note: SOURCE_UNAVAILABLE } : { error });
      return;
    }
    if (href) await router.navigate({ href });
    else setSaid({ note: "This has no page of its own." });
  };
  const note = said && "note" in said ? said.note : null;
  const failed = said && "error" in said ? said : null;
  return (
    <>
      <button
        ref={control}
        type="button"
        className={className}
        title="Open what this cites"
        aria-describedby={note ? noteId : undefined}
        onClick={() => void follow()}
      >
        {children}
      </button>
      <span id={noteId} aria-live="polite" className="text-muted-foreground">
        {note && ` ${note}`}
      </span>
      <AnchoredLayer
        open={failed !== null}
        onOpenChange={(open) => !open && setSaid(null)}
        anchor={control}
        title="Open what this cites"
        titleHidden
      >
        {failed && <ErrorMessage error={failed.error} />}
      </AnchoredLayer>
    </>
  );
}
