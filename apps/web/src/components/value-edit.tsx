import { cn } from "@ofrecord/ui/lib/utils";
import {
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
} from "react";
import { ValueControl } from "@/components/value-control";
import { focusShown } from "@/lib/focus";
import { formValues, type ValueField } from "@/lib/intake";
import { composing, isSendKey } from "@/lib/send-keys";

/**
 * One value's field opened in place, as Linear's and Attio's details open theirs, with no edit mode
 * (wave 7): the value's control in the value's own slot, with no box or row of buttons around it
 * (Layers, not reveals), focused as it opens, and `children` under it, what saving it will
 * do. Enter saves from any control but a long text, where Cmd or Ctrl with Enter does; Escape
 * cancels; leaving the field calls `onLeave` with what it holds when it changed, else `onCancel`
 * unless `keepOnLeave`. Each change is heard as it is made (`onDraft`). The one in-place editor of a
 * record's Details and a case's facts.
 */
export function ValueEdit({
  field,
  id,
  value,
  problem,
  pending = false,
  keepOnLeave = false,
  onDraft,
  onEnter,
  onLeave,
  onCancel,
  inPlace = false,
  children,
}: {
  /** The value's field; `self` names the record it edits, which its record choices leave out. */
  field: ValueField;
  id: string;
  /** The value it holds as it opens. */
  value: unknown;
  problem?: string | undefined;
  pending?: boolean;
  /** Leaving the field, unchanged, keeps it open, as while several changes collect. */
  keepOnLeave?: boolean;
  onDraft?: (value: unknown) => void;
  /** Enter: the value it holds, and whether the reader changed it. */
  onEnter: (value: unknown, changed: boolean) => void;
  onLeave?: (value: unknown) => void;
  onCancel: () => void;
  /** At the value's own size, under its own label (`ValueControl`'s `inPlace`). */
  inPlace?: boolean;
  children?: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  const changed = useRef(false);
  useEffect(() => focusShown(document.getElementById(id)), [id]);
  const held = () =>
    form.current ? (formValues([field], new FormData(form.current))[field.slug] ?? null) : null;
  const submit = (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    onEnter(changed.current ? held() : value, changed.current);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    const long = (event.target as HTMLElement).tagName === "TEXTAREA";
    // A long text sends by the send key; a line by Enter, never while a composition is open.
    const sends = long
      ? isSendKey(event)
      : event.key === "Enter" && !event.shiftKey && !composing(event);
    if (sends) {
      event.preventDefault();
      submit();
    }
  };
  const onBlur = (event: FocusEvent<HTMLFormElement>) => {
    if (form.current?.contains(event.relatedTarget as Node | null)) return;
    if (!changed.current) return keepOnLeave ? undefined : onCancel();
    onLeave?.(held());
  };
  return (
    <form
      ref={form}
      noValidate
      aria-label={`Edit ${field.label}`}
      aria-busy={pending || undefined}
      onSubmit={submit}
      onChange={() => {
        changed.current = true;
        onDraft?.(held());
      }}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      className="-mx-1 flex flex-col gap-1 px-1"
    >
      <ValueControl field={field} id={id} problem={problem} value={value} inPlace={inPlace} />
      {children}
    </form>
  );
}

/**
 * The value, a button that opens its field where the reader may change it; a reference keeps its
 * link and offers Change beside it.
 */
export function ValueButton({
  id,
  label,
  fact,
  link,
  editable,
  pending,
  onEdit,
  children,
}: {
  id: string;
  label: string;
  fact: { text: string } | undefined;
  /** A reference's link, which stays a link with Change beside it. */
  link?: unknown;
  editable: boolean;
  pending: boolean;
  onEdit: () => void;
  children: ReactNode;
}) {
  if (editable && !link)
    return (
      <button
        id={id}
        type="button"
        aria-label={`${label}: ${fact?.text ?? "Not set"}. Edit`}
        onClick={onEdit}
        className={cn(
          "-mx-1 w-full rounded-sm px-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
          pending && "text-muted-foreground",
        )}
      >
        {pending ? "Saving" : children}
      </button>
    );
  return (
    <span id={id} tabIndex={editable ? -1 : undefined}>
      {children}
      {editable && (
        <button
          type="button"
          onClick={onEdit}
          className="ml-2 text-xs text-muted-foreground underline-offset-4 hover:underline"
        >
          Change<span className="sr-only"> {label}</span>
        </button>
      )}
    </span>
  );
}
