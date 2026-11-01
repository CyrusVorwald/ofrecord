import { MAX_UPLOAD_BYTES } from "@ofrecord/schemas/limits";
import { INTAKE_FILES_MAX, INTAKE_FILES_TOTAL_BYTES } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { Input } from "@ofrecord/ui/components/input";
import { Progress } from "@ofrecord/ui/components/progress";
import { cn } from "@ofrecord/ui/lib/utils";
import { ChevronDownIcon, FileIcon, MoreHorizontalIcon, XIcon } from "lucide-react";
import {
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";
import { AnchoredForm } from "@/components/anchored-form";
import { sizeText } from "@/lib/exports";
import { usePendingIndicator } from "@/lib/pending";

// Files arrive by drop, paste, or chooser, several at once, in the place they belong (wave 7;
// docs/interaction-standard.md, IN-1, EF-1, EF-5): the whole owning surface takes a drop and is
// outlined while files are dragged over it, its fields take a paste, and one "Choose files"
// opens the system's chooser for several. Each file then shows as a chip named from the file, its
// type applied, proposed ("Quote?"), or asked ("What is this?"), with Rename and Remove in its
// menu. No Name field, no "What is it?" asked first, and no Add file press.

/** The files a drag, a drop, or a paste carries; none for anything else. */
const filesOf = (data: DataTransfer | null) => (data ? [...data.files] : []);

/**
 * The handlers that make an element take files: dropped anywhere on it, or pasted into any of its
 * fields; `over` is whether files are dragged over it, for its outline. A drag of anything else,
 * text included, is left to the browser.
 */
export function useFileTarget(onFiles: (files: File[]) => void, disabled = false) {
  const [over, setOver] = useState(false);
  const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");
  return {
    over,
    props: {
      onDragOver: (event: DragEvent) => {
        if (disabled || !carriesFiles(event)) return;
        event.preventDefault();
        setOver(true);
      },
      onDragLeave: (event: DragEvent) => {
        const inside =
          event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget);
        if (!inside) setOver(false);
      },
      onDrop: (event: DragEvent) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        setOver(false);
        const files = filesOf(event.dataTransfer);
        if (!disabled && files.length) onFiles(files);
      },
      onPaste: (event: ClipboardEvent) => {
        const files = filesOf(event.clipboardData);
        if (disabled || !files.length) return;
        event.preventDefault();
        onFiles(files);
      },
      "data-over": over || undefined,
    },
  };
}

/** The outline a surface that takes files shows while they are dragged over it. */
export const dropOutline =
  "rounded-md data-over:outline-2 data-over:outline-offset-4 data-over:outline-ring data-over:outline-dashed";

/** What a drop takes, said where files are chosen. */
export const FILE_LIMITS = `Drop or paste files here. Up to ${MAX_UPLOAD_BYTES / 2 ** 20} MB each, ${INTAKE_FILES_MAX} files, ${INTAKE_FILES_TOTAL_BYTES / 2 ** 20} MB in all.`;

/**
 * "Choose files": the system's chooser for several files at once, its input kept hidden and
 * cleared after each choice so the same file chosen again is heard; the limit described under it.
 */
export function ChooseFiles({
  id,
  onFiles,
  disabled = false,
  variant = "outline",
  compact = false,
}: {
  id?: string;
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  variant?: "outline" | "brand";
  /** In a footer: its limits said to a screen reader only, the form saying them in view (S1). */
  compact?: boolean;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const limit = `${useId()}-limit`;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button
        id={id}
        type="button"
        variant={variant}
        data-variant={variant}
        disabled={disabled}
        aria-describedby={limit}
        onClick={() => picker.current?.click()}
        touch
      >
        Choose files
      </Button>
      <p id={limit} className={compact ? "sr-only" : "text-sm text-muted-foreground"}>
        {FILE_LIMITS}
      </p>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const chosen = [...(event.target.files ?? [])];
          // Cleared, so choosing the same file again is heard.
          event.target.value = "";
          if (chosen.length) onFiles(chosen);
        }}
      />
    </div>
  );
}

/** One file as its chip shows it, whoever holds it: a new case's form, or a requirement's. */
export interface Chip {
  key: string;
  name: string;
  rename?: string | null | undefined;
  size: number;
  /** `adding` once its command is sent, until the server answers (FB-2). */
  status: "uploading" | "ready" | "adding" | "failed" | "gone";
  progress: number | null;
  problem: string | null;
  type: string | null;
  /** Whether its type is proposed by its name or a Check, not yet the person's (EF-5). */
  proposed: boolean;
  /** The engine's sentence when the file seems written to steer its Check. */
  sentence?: string | null | undefined;
  /** The engine's sentence when its type would replace a document already here, with the choice. */
  replaces?: string | null | undefined;
}

/** What a chip's controls do. */
export interface ChipActs {
  choose: (key: string, slug: string) => void;
  remove: (key: string) => void;
  retry: (key: string) => void;
  rename?: (key: string, name: string | null) => void;
  /** Answers a replace prompt: a new version of the document there, or a new document beside it. */
  replace?: (key: string, asNew: boolean) => void;
  /** Adds a file as the type proposed for it, one press (S4); where a press adds, not a submit. */
  accept?: (key: string) => void;
  /**
   * Says the type proposed is right, one press ("Quote? · Confirm"), where a later submit binds
   * the file: a guess never binds unconfirmed (clarity review, minor 9).
   */
  confirm?: (key: string) => void;
}

/** The status line under a chip's name: its size, its progress, why it stopped, or "Adding". */
function ChipStatus({ chip }: { chip: Chip }) {
  const late = usePendingIndicator(chip.status === "uploading");
  if (chip.status === "uploading" && late && chip.progress !== null)
    return (
      <Progress
        value={Math.round(chip.progress * 100)}
        aria-label={`Uploading ${chip.name}`}
        className="mt-1 w-full max-w-48"
      />
    );
  if (chip.problem) return <span className="text-destructive">{chip.problem}</span>;
  if (chip.status === "adding") return <span>Adding</span>;
  if (chip.status === "uploading") return <span>Uploading</span>;
  return <span>{sizeText(chip.size)}</span>;
}

/**
 * A file's chip: its name, its status, its type as a menu (applied, "Quote?" while proposed, or
 * "What is this?"), and Rename and Remove behind "..."; a replace prompt asks Replace or Add as new.
 */
function FileChip({
  chip,
  accepts,
  acts,
}: {
  chip: Chip;
  accepts: { slug: string; name: string }[];
  acts: ChipActs;
}) {
  const name = chip.rename ?? chip.name;
  const typeName = accepts.find((a) => a.slug === chip.type)?.name;
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(name);
  const busy = chip.status === "adding";
  const typeLabel = typeName ? `${typeName}${chip.proposed ? "?" : ""}` : "What is this?";
  return (
    <li className="flex flex-col gap-2 rounded-md border px-3 py-2">
      <div className="flex min-w-0 items-center gap-3">
        <FileIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          {acts.rename ? (
            <AnchoredForm
              open={renaming}
              onOpenChange={(open) => {
                setRenaming(open);
                if (open) setDraft(name);
              }}
              trigger={
                <button
                  type="button"
                  className="block max-w-full truncate text-left text-sm font-medium"
                >
                  {name}
                </button>
              }
              title="Rename the file"
              act="Rename"
              pending={false}
              form={{
                handleSubmit: () => {
                  acts.rename?.(chip.key, draft === chip.name ? null : draft);
                  setRenaming(false);
                },
                reset: () => setDraft(name),
              }}
            >
              <Input
                aria-label="Name"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                data-touch
              />
            </AnchoredForm>
          ) : (
            <p className="truncate text-sm font-medium">{name}</p>
          )}
          <p className="text-sm text-muted-foreground">
            <ChipStatus chip={chip} />
          </p>
        </div>
        {accepts.length > 0 && chip.status !== "failed" && chip.status !== "gone" && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant={chip.type && !chip.proposed ? "outline" : "ghost"}
                  size="sm"
                  disabled={busy}
                  aria-label={`${typeLabel} Type of ${name}`}
                  className={cn(chip.proposed && "text-muted-foreground")}
                  touch
                >
                  {typeLabel}
                  <ChevronDownIcon aria-hidden />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              {accepts.map((a) => (
                <DropdownMenuItem key={a.slug} onClick={() => acts.choose(chip.key, a.slug)}>
                  {a.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {(chip.status === "failed" || chip.status === "gone") && chip.status === "failed" && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => acts.retry(chip.key)}
            touch
          >
            Try again
          </Button>
        )}
        {acts.rename ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={busy}
                  aria-label={`More for ${name}`}
                  touch
                >
                  <MoreHorizontalIcon aria-hidden />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => setRenaming(true)}>Rename</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={() => acts.remove(chip.key)}>
                Remove
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={busy}
            aria-label={`Remove ${name}`}
            onClick={() => acts.remove(chip.key)}
            touch
          >
            <XIcon aria-hidden />
          </Button>
        )}
      </div>
      {chip.sentence && <p className="text-sm text-pretty">{chip.sentence}</p>}
      <ChipPrompt chip={chip} acts={acts} typeName={typeName} />
    </li>
  );
}

/**
 * Under a chip: Add as its proposed type, one press, or Confirm it where a submit binds it later;
 * or Replace and Add as new for a type here.
 */
function ChipPrompt({
  chip,
  acts,
  typeName,
}: {
  chip: Chip;
  acts: ChipActs;
  typeName: string | undefined;
}) {
  return (
    <>
      {chip.proposed && !chip.replaces && acts.accept && chip.status === "ready" && typeName && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            onClick={() => acts.accept?.(chip.key)}
            aria-label={`Add ${chip.rename ?? chip.name} as ${typeName.toLowerCase()}`}
            touch
          >
            Add as {typeName.toLowerCase()}
          </Button>
        </div>
      )}
      {chip.proposed && acts.confirm && chip.status === "ready" && typeName && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => acts.confirm?.(chip.key)}
            aria-label={`Confirm ${chip.rename ?? chip.name} is ${typeName}`}
            touch
          >
            Confirm
          </Button>
        </div>
      )}
      {chip.replaces && acts.replace && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="w-full text-sm text-pretty text-muted-foreground">{chip.replaces}</p>
          <Button type="button" size="sm" onClick={() => acts.replace?.(chip.key, false)} touch>
            Replace
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => acts.replace?.(chip.key, true)}
            touch
          >
            Add as new
          </Button>
        </div>
      )}
    </>
  );
}

/** The chips of the files a surface holds, in the order they landed, announced as they change. */
export function FileChips({
  chips,
  accepts,
  acts,
  label,
}: {
  chips: Chip[];
  accepts: { slug: string; name: string }[];
  acts: ChipActs;
  label: string;
}) {
  if (!chips.length) return null;
  return (
    <ul aria-label={label} className="flex flex-col gap-2">
      {chips.map((chip) => (
        <FileChip key={chip.key} chip={chip} accepts={accepts} acts={acts} />
      ))}
    </ul>
  );
}

/** A surface that takes files: its outline while they are dragged over it, then what it holds. */
export function FileSurface({
  onFiles,
  disabled,
  className,
  children,
}: {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const target = useFileTarget(onFiles, disabled);
  return (
    <div {...target.props} className={cn(dropOutline, className)}>
      {children}
    </div>
  );
}
