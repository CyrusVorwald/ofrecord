import type { FinalState, RequirementStatus } from "@ofrecord/schemas";
import { Badge } from "@ofrecord/ui/components/badge";
import { caseStateLabels, requirementStatusLabels } from "@/lib/format";

// Each colour means one thing: amber overdue or to reconfirm, red vetoed or rejected, green done.

type Tone = "secondary" | "success" | "warning" | "destructive" | "quiet";

const requirementTones: Record<RequirementStatus, Tone> = {
  open: "secondary",
  waived: "secondary",
  ended: "secondary",
  satisfied: "success",
  needs_reconfirmation: "warning",
  vetoed: "destructive",
  blocked: "quiet",
  not_applicable: "quiet",
  withdrawn: "quiet",
};

const caseTones: Record<FinalState | "active", Tone> = {
  active: "secondary",
  closed: "secondary",
  approved: "success",
  rejected: "destructive",
};

function Status({ tone, label }: { tone: Tone; label: string }) {
  return tone === "quiet" ? (
    <span className="text-xs whitespace-nowrap text-muted-foreground">{label}</span>
  ) : (
    <Badge variant={tone}>{label}</Badge>
  );
}

export const RequirementStatusBadge = ({ status }: { status: RequirementStatus }) => (
  <Status tone={requirementTones[status]} label={requirementStatusLabels[status]} />
);

export const CaseStateBadge = ({ state }: { state: FinalState | null }) => (
  <Status tone={caseTones[state ?? "active"]} label={caseStateLabels[state ?? "active"]} />
);

export const Overdue = () => <Badge variant="warning">Overdue</Badge>;

/** The one accent: what is waiting on the reader. */
export const WaitingOnYou = () => <Badge>Waiting on you</Badge>;
