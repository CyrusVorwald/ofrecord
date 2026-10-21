import { useQueryClient } from "@tanstack/react-query";
import { useMatch, useParams, useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { followsInPlace, type WrittenTarget } from "@/lib/citations";
import { referenceTargetText } from "@/lib/pages";
import { say } from "@/lib/toasts";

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

/**
 * A citation written into text (a reason's, a comment's), which carries only what it names: asked
 * of the server when followed, as the reader reads it now, then opened where every citation opens.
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
  if (!at)
    return (
      <span className={className} title="A citation">
        {children}
      </span>
    );
  const follow = async () => {
    const found = await queryClient
      .fetchQuery(referenceTargetText(at, target.target_kind, target.target_id))
      .catch(() => null);
    if (found?.href) await router.navigate({ href: found.href });
    else say(found ? "This has no page of its own." : "Source unavailable");
  };
  return (
    <button
      type="button"
      className={className}
      title="Open what this cites"
      onClick={() => void follow()}
    >
      {children}
    </button>
  );
}
