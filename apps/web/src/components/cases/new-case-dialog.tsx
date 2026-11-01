import { Button } from "@ofrecord/ui/components/button";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { Maximize2Icon, Minimize2Icon } from "lucide-react";
import { type KeyboardEvent, useEffect, useState } from "react";
import { IntakeForm } from "@/components/case/intake-form";
import { FormDialog, headerActionPlace } from "@/components/form-dialog";
import { textLink } from "@/components/tab-link";
import { intakeContainer, processOptions, processToStart, startableProcesses } from "@/lib/intake";
import { newCasePage, newTitle, rememberLastProcess, useStartsElsewhere } from "@/lib/new-case";
import { mayStartCase, useSession } from "@/lib/session";
import { type Project, projectList } from "@/lib/tables";
import { say } from "@/lib/toasts";

/** Ctrl with Shift and F, Linear's key for its create dialog's Expand, heard while typing too. */
const EXPAND_KEYS = "Control+Shift+F";

/**
 * New case over the page the reader is on (wave 7; docs/interaction-standard.md, CT-3, CT-4, EF-7):
 * the route `/projects/{slug}/cases/new` shown as a dialog, the page kept under it. Its form is the
 * one the page draws, with Expand (Ctrl with Shift and F) to full width keeping every value and
 * focus, and Create more. A form of more than one screen of fields, several processes to choose
 * from, and a phone open the page itself, at the same address. Escape, Back, or a press outside
 * closes it, keeping what was typed as the draft; a start closes it and a toast names whom the
 * case went to, with View case. A `FormDialog` whose open state is the address's (`history=
 * "address"`): the navigation that opened it pushed the entry Back pops, and closing steps back.
 */
export function NewCaseDialog({
  projectSlug,
  process: processSlug,
}: {
  projectSlug: string;
  process?: string | undefined;
}) {
  const session = useSession();
  const router = useRouter();
  const navigate = useNavigate();
  const phone = useIsMobile();
  const projects = useSuspenseQuery(projectList).data.items;
  const project = projects.find((p) => p.slug === projectSlug);
  const may = project ? mayStartCase(session, project) : false;
  const another = useAnotherProject(projects, project);
  const startable = useQuery({
    ...startableProcesses(project?.id ?? ""),
    enabled: !!project && may,
  }).data?.items;
  const chosen = startable ? processToStart(startable, processSlug) : undefined;
  const options = useQuery({
    ...processOptions(project?.id ?? "", chosen?.id ?? ""),
    enabled: !!project && !!chosen,
  }).data;
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const schema = options?.intake_form?.schema;
  // The page, at the same address, for what a dialog is not: a phone, a choice of processes, a
  // form past one screen, or a reader who may not start one here, whom the page tells why.
  const page =
    !project ||
    !may ||
    phone ||
    (startable && !chosen) ||
    (schema && intakeContainer(schema) === "page");
  useEffect(() => {
    if (page) void navigate({ ...newCasePage(projectSlug, processSlug), replace: true });
  }, [page, navigate, projectSlug, processSlug]);
  if (page || !project || !chosen || !options || !schema) return null;
  const definition = options.current_version?.definition;
  const close = () => {
    setOpen(false);
    router.history.back();
  };
  const expandKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "f") {
      event.preventDefault();
      setExpanded((was) => !was);
    }
  };
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => !next && close()}
      history="address"
      // Named by what it makes, as Linear's says New issue (N5).
      title={newTitle(options.process.name)}
      description={another}
      size={expanded ? "xl" : "lg"}
      onKeyDown={expandKey}
      headerAction={
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={expanded ? "Collapse" : "Expand"}
          aria-keyshortcuts={EXPAND_KEYS}
          aria-pressed={expanded}
          onClick={() => setExpanded((was) => !was)}
          className={headerActionPlace}
        >
          {expanded ? <Minimize2Icon aria-hidden /> : <Maximize2Icon aria-hidden />}
        </Button>
      }
    >
      <IntakeForm
        key={chosen.id}
        project={project}
        processId={chosen.id}
        schema={schema}
        attributes={options.object_attributes}
        form={definition?.intake}
        checks={definition?.forms?.find((f) => f.form === definition.intake)?.checks}
        definition={definition}
        offersCreateMore
        layout="dialog"
        onStarted={async (detail) => {
          rememberLastProcess(session.organization.id, projectSlug, chosen.slug);
          close();
          // Said in a toast, since the dialog's change leaves the view (FB-1): whom it went to.
          say(detail.sent ?? `Started Case ${detail.case.number}.`, {
            action: {
              label: "View case",
              run: () =>
                void navigate({
                  to: "/projects/$projectSlug/cases/$caseId",
                  params: { projectSlug, caseId: detail.case.id },
                }),
            },
          });
        }}
      />
    </FormDialog>
  );
}

/**
 * The Project a case starts in, and where else the reader may start one, which a New case off a
 * Project's page opened here leaves a press away, as Linear's create names its team and changes
 * it (SC-4); nothing when this is the one Project they may start in.
 */
function useAnotherProject(projects: Project[], here: Project | undefined) {
  const elsewhere = useStartsElsewhere(useSession(), projects, here?.id ?? "");
  if (!elsewhere || !here) return undefined;
  return (
    <>
      In {here.name}.{" "}
      <Link to="/new" className={textLink}>
        Another project
      </Link>
    </>
  );
}
