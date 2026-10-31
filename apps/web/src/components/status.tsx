import type { FinalState, RequirementStatus } from "@ofrecord/schemas";
import { Badge } from "@ofrecord/ui/components/badge";
import { cn } from "@ofrecord/ui/lib/utils";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  CircleSlashIcon,
  CircleXIcon,
  ClockAlertIcon,
  type LucideIcon,
  MinusIcon,
  UserRoundIcon,
  UserRoundXIcon,
} from "lucide-react";
import { caseStateLabels, requirementStatusLabels } from "@/lib/format";

// Each colour means one thing: amber overdue or to reconfirm, red vetoed or rejected, green done,
// neutral open or ended, quiet what does not apply, and the brand what waits on the reader.

type Tone = "neutral" | "success" | "warning" | "destructive" | "quiet";

/** A status's glyph and the one colour it is drawn in; its name beside it is plain text. */
interface Mark {
  tone: Tone;
  glyph: LucideIcon;
  /** A neutral mark that is settled rather than in progress is drawn muted. */
  settled?: boolean;
}

const requirementMarks: Record<RequirementStatus, Mark> = {
  open: { tone: "neutral", glyph: CircleDotIcon },
  waived: { tone: "neutral", glyph: CircleIcon, settled: true },
  ended: { tone: "neutral", glyph: CircleIcon, settled: true },
  satisfied: { tone: "success", glyph: CircleCheckIcon },
  needs_reconfirmation: { tone: "warning", glyph: CircleAlertIcon },
  vetoed: { tone: "destructive", glyph: CircleXIcon },
  blocked: { tone: "quiet", glyph: CircleSlashIcon },
  not_applicable: { tone: "quiet", glyph: MinusIcon },
  withdrawn: { tone: "quiet", glyph: MinusIcon },
};

const caseMarks: Record<FinalState | "active", Mark> = {
  active: { tone: "neutral", glyph: CircleDotIcon },
  closed: { tone: "neutral", glyph: CircleIcon, settled: true },
  approved: { tone: "success", glyph: CircleCheckIcon },
  rejected: { tone: "destructive", glyph: CircleXIcon },
};

const glyphColours: Record<Tone, string> = {
  neutral: "text-foreground",
  success: "text-success",
  warning: "text-warning",
  destructive: "text-destructive",
  quiet: "text-muted-foreground",
};

function Status({ mark, label }: { mark: Mark; label: string }) {
  const Glyph = mark.glyph;
  const muted = mark.tone === "quiet" || mark.settled;
  return (
    <span
      data-tone={mark.tone}
      className={cn(
        "inline-flex items-baseline gap-1.5 whitespace-nowrap",
        muted && "text-muted-foreground",
      )}
    >
      <Glyph
        aria-hidden
        className={cn(
          "size-3.5 shrink-0 self-center",
          muted ? "text-muted-foreground" : glyphColours[mark.tone],
        )}
      />
      {label}
    </span>
  );
}

export const RequirementStatusBadge = ({ status }: { status: RequirementStatus }) => (
  <Status mark={requirementMarks[status]} label={requirementStatusLabels[status]} />
);

export const CaseStateBadge = ({ state }: { state: FinalState | null }) => (
  <Status mark={caseMarks[state ?? "active"]} label={caseStateLabels[state ?? "active"]} />
);

/** A case's state as its glyph alone, 14 px, as Linear ends an inbox row; its name to a screen reader. */
export function CaseStateGlyph({ state }: { state: FinalState | "active" }) {
  const mark = caseMarks[state];
  const Glyph = mark.glyph;
  return (
    <span className="flex shrink-0">
      <Glyph
        aria-hidden
        className={cn(
          "size-3.5",
          mark.tone === "neutral" || mark.tone === "quiet"
            ? "text-muted-foreground"
            : glyphColours[mark.tone],
        )}
      />
      <span className="sr-only">{caseStateLabels[state]}</span>
    </span>
  );
}

/**
 * The overdue mark, in amber with its glyph, and once given the day it was due after it, quieter,
 * as Linear's due date chip keeps its date once past ("Overdue · 31 Mar"), so seven months late
 * never reads as a day late (wave 7, IW-5).
 */
export const Overdue = ({
  day,
  dayClassName,
}: {
  day?: string | null | undefined;
  /** Where the day gives way first, as a phone's row does to whom a step waits on. */
  dayClassName?: string;
}) => (
  <span className="inline-flex items-baseline gap-1 whitespace-nowrap">
    <span
      data-tone="warning"
      className="inline-flex items-baseline gap-1 font-medium whitespace-nowrap text-warning"
    >
      <ClockAlertIcon aria-hidden className="size-3.5 shrink-0 self-center" />
      Overdue
    </span>
    {day && <span className={cn("text-muted-foreground tabular-nums", dayClassName)}>· {day}</span>}
  </span>
);

/** An open requirement no one is able to act on (CL-1), drawn as Overdue is: a fault to fix. */
export const NoOneCanAct = () => (
  <span
    data-tone="warning"
    className="inline-flex items-baseline gap-1 font-medium whitespace-nowrap text-warning"
  >
    <UserRoundXIcon aria-hidden className="size-3.5 shrink-0 self-center" />
    No one can act
  </span>
);

/** The one accent: what is waiting on the reader. */
export const WaitingOnYou = ({ compact = false }: { compact?: boolean }) =>
  compact ? (
    // Where a row is narrow, as beside Insights, the mark is its icon; its words are still heard.
    <Badge variant="brand" title="Waiting on you" className="px-1">
      <UserRoundIcon aria-hidden />
      <span className="sr-only">Waiting on you</span>
    </Badge>
  ) : (
    <Badge variant="brand">Waiting on you</Badge>
  );
