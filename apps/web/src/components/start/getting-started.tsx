import { buttonVariants } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link, type LinkProps } from "@tanstack/react-router";
import { CheckCircle2Icon, CircleIcon } from "lucide-react";
import type { Output } from "@/lib/api";

type Checklist = Output<"get-start-checklist">;

interface Step {
  id: string;
  title: string;
  description: string;
  done: boolean;
  /** Where the step is done; absent while an earlier step it needs is not. */
  link?: LinkProps;
  action: string;
}

/** The four steps, each ticked from what the organization already has (CMP-5). */
export function startSteps(c: Checklist): Step[] {
  const slug = c.project_slug;
  return [
    {
      id: "project",
      title: "Create a project",
      description: "A project holds the processes, cases, and people of one area of work.",
      done: slug !== null,
      link: { to: "/settings/projects" },
      action: "New project",
    },
    {
      id: "process",
      title: "Enable a template",
      description: "A template gives the project a process to start cases from, ready to change.",
      done: c.process,
      ...(slug ? { link: { to: "/settings/projects/$slug", params: { slug } } } : {}),
      action: "Enable a template",
    },
    {
      id: "invite",
      title: "Invite people",
      description: "Those who submit, review, and approve each get the cases that ask them.",
      done: c.invited,
      link: { to: "/settings/members" },
      action: "Invite people",
    },
    {
      id: "case",
      title: "Start a test case",
      description: "Walk one case through to see what each person is asked and when.",
      done: c.case_started,
      ...(slug && c.process
        ? { link: { to: "/projects/$projectSlug/cases/new", params: { projectSlug: slug } } }
        : {}),
      action: "New case",
    },
  ];
}

/**
 * Getting started (CMP-5; Ramp's self-ticking checklist, Linear's first workspace): what a new
 * organization's administrator does first, each step ticked from real state, the next step's
 * button the one strong action, gone once the first case starts. Shown in place of the home view
 * until then; nothing here is a wizard, and every step is also where it always is.
 */
export function GettingStarted({ checklist }: { checklist: Checklist }) {
  const steps = startSteps(checklist);
  const next = steps.find((s) => !s.done);
  const done = steps.filter((s) => s.done).length;
  return (
    <section
      aria-labelledby="getting-started"
      className="mx-auto w-full max-w-xl px-4 py-10 md:px-6"
    >
      <h1 id="getting-started" className="text-lg font-medium">
        Getting started
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {done} of {steps.length} done. This goes away once your first case starts.
      </p>
      <ol className="mt-6 flex flex-col divide-y rounded-lg border">
        {steps.map((step) => (
          <li key={step.id} className="flex items-start gap-3 p-4">
            {step.done ? (
              <CheckCircle2Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
            ) : (
              <CircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <h2 className={cn("text-sm font-medium", step.done && "text-muted-foreground")}>
                {step.title}
                <span className="sr-only">{step.done ? ", done" : ", to do"}</span>
              </h2>
              <p className="text-sm text-muted-foreground">{step.description}</p>
            </div>
            {!step.done && step.link && (
              <Link
                {...step.link}
                className={buttonVariants({
                  variant: step === next ? "default" : "outline",
                  size: "sm",
                })}
              >
                {step.action}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
