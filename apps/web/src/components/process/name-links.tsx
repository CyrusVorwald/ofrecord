import type { Requirement } from "@ofrecord/schemas";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { textLink } from "@/components/tab-link";
import { namesIn } from "@/lib/link-names";
import { bySlugProjectFirst, formList, type Project, policyList } from "@/lib/tables";

/** A requirement's sentence drawn with the names it mentions as links. */
export type SentenceLinks = (requirement: Requirement, sentence: string) => ReactNode;

/**
 * A read-only requirement's sentence with the names of the policies it cites and the forms it asks
 * for as links to their pages (wave 7, AU-9), at the names the engine wrote: nothing outside
 * settings and a policy's own pages linked to a policy before. A name not yet read stays text.
 */
export function useSentenceLinks(project: Project): SentenceLinks {
  const policies = useQuery(policyList(project.id)).data?.items ?? [];
  const forms = useQuery(formList(project.id)).data?.items ?? [];
  return (r, sentence) => {
    const targets = [
      ...(r.cites ?? []).flatMap((slug) => {
        const p = bySlugProjectFirst(policies, slug);
        return p
          ? [{ name: p.name, to: "/projects/$projectSlug/policies/$policySlug", slug: p.slug }]
          : [];
      }),
      ...(r.requires?.forms ?? []).flatMap((slug) => {
        const f = bySlugProjectFirst(forms, slug);
        return f
          ? [{ name: f.name, to: "/projects/$projectSlug/forms/$formSlug", slug: f.slug }]
          : [];
      }),
    ];
    if (!targets.length) return sentence;
    return namesIn(
      sentence,
      targets.map((t) => t.name),
    ).map((piece, i) => {
      const target = piece.name === undefined ? undefined : targets[piece.name];
      if (!target) return piece.text;
      return target.to.includes("policies") ? (
        <Link
          // biome-ignore lint/suspicious/noArrayIndexKey: the sentence's pieces in their order, drawn from its text alone
          key={i}
          to="/projects/$projectSlug/policies/$policySlug"
          params={{ projectSlug: project.slug, policySlug: target.slug }}
          className={textLink}
        >
          {piece.text}
        </Link>
      ) : (
        <Link
          // biome-ignore lint/suspicious/noArrayIndexKey: the sentence's pieces in their order, drawn from its text alone
          key={i}
          to="/projects/$projectSlug/forms/$formSlug"
          params={{ projectSlug: project.slug, formSlug: target.slug }}
          className={textLink}
        >
          {piece.text}
        </Link>
      );
    });
  };
}
