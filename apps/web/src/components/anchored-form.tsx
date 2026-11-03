import { Button } from "@ofrecord/ui/components/button";
import { Dialog, DialogContent, DialogTrigger } from "@ofrecord/ui/components/dialog";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@ofrecord/ui/components/popover";
import { useAtOpen, useLayerEntry } from "@ofrecord/ui/hooks/use-layer-entry";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "@ofrecord/ui/lib/utils";
import {
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useRef,
} from "react";
import { CommandButton } from "@/components/command-button";
import { LayerForm, type Submittable } from "@/components/form-dialog";
import { DialogHeading } from "@/components/layers";
import { type FinalFocus, useReturnFocus } from "@/lib/layer-focus";
import { SEND_KEY } from "@/lib/send-keys";
import { useStrayGuard } from "@/lib/stray-press";

/**
 * An act of one or two fields on a thing that is already there, opened beside `trigger`, the
 * control that asks for it (docs/client-architecture.md, Layers, not reveals; interaction standard
 * CT-2), as Linear's pickers and GitHub's review box open: a popover anchored to it from 768 px, a
 * bottom sheet below; the control stays where it is and says it is open (`aria-expanded`). It
 * holds its field or fields, the consequence line the act has (`children` may end with it), the
 * refusal no field shows, then Cancel and the act, sent by Cmd or Ctrl with Enter too, once at a
 * time. Escape closes it alone and focus returns to the control; while its act is out, only the
 * answer closes it. Its state is the caller's form, so crossing 768 px, which swaps the popover for
 * the sheet, keeps what was typed. A decision's layer (docs/client/case-page.md, The Case page)
 * opens above its control (`side`), so it grows upward and its act stays put; its act reads
 * "Checking…" (`checking`) until what it sends is confirmed, takes the Outcome's colour
 * (`variant`), hears where a press began (`actProps`), and the layer puts focus on `initialFocus`.
 */
export function AnchoredForm({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  form,
  act,
  pending,
  error,
  children,
  side = "bottom",
  align,
  checking = false,
  variant,
  actProps,
  initialFocus,
  wide = false,
  tall = false,
  anchor,
  finalFocus,
  history = "own",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Whose history entry Back pops on a phone: its own, or the address's that opened it. */
  history?: "own" | "address";
  /** The control it opens from: a button, which the layer's trigger renders as. */
  trigger?: ReactElement;
  /**
   * Without `trigger`, the control it opens beside, which a menu's item asked for it from: the
   * menu's own button, which takes focus back as it closes (wave 7, the list menu's As of).
   */
  anchor?: RefObject<HTMLElement | null>;
  /** Where focus goes as it closes, when not its control: where its act's answer moves on to. */
  finalFocus?: FinalFocus | undefined;
  title: string;
  description?: ReactNode;
  form: Submittable;
  act: string;
  pending: boolean;
  error?: Error | null | undefined;
  children: ReactNode;
  side?: "top" | "bottom";
  /** Which of the control's edges it lines up with; its start by default. */
  align?: "start" | "end" | undefined;
  /** The act waits for what it confirms: "Checking…", and a press does nothing. */
  checking?: boolean;
  variant?: ComponentProps<typeof CommandButton>["variant"];
  /** Handlers on the act itself, as a decision hears where its press began. */
  actProps?: Partial<ComponentProps<typeof CommandButton>> & Record<`data-${string}`, string>;
  /** The field that takes focus as it opens; the first one otherwise. */
  initialFocus?: (() => HTMLElement | null) | undefined;
  /** Room for a list, as a Return's asks. */
  wide?: boolean;
  /**
   * On a phone, the whole visible screen above the keyboard, its middle scrolling between the
   * field and the act, as a decision's words need (core-loop 1b, review PH-1).
   */
  tall?: boolean;
}) {
  // While its act is out, nothing but the answer closes it.
  const change = (next: boolean) => {
    if (!next && pending) return;
    onOpenChange(next);
  };
  const body = (
    <LayerForm
      form={form}
      label={title}
      pending={pending}
      error={error}
      className="min-h-0 flex-1 gap-3"
      footer={(describedBy) => (
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            touch
            disabled={pending}
            onClick={() => {
              form.reset?.();
              change(false);
            }}
          >
            Cancel
          </Button>
          <CommandButton
            type="submit"
            touch
            write={{ isPending: pending }}
            checking={checking}
            variant={variant}
            aria-keyshortcuts={SEND_KEY.aria}
            {...actProps}
            aria-describedby={
              [describedBy, actProps?.["aria-describedby"]].filter(Boolean).join(" ") || undefined
            }
          >
            {act}
          </CommandButton>
        </div>
      )}
    >
      {children}
    </LayerForm>
  );
  return (
    <AnchoredLayer
      open={open}
      onOpenChange={change}
      trigger={trigger}
      anchor={anchor}
      finalFocus={finalFocus}
      title={title}
      description={description}
      pending={pending}
      side={side}
      {...(align ? { align } : {})}
      initialFocus={initialFocus}
      wide={wide}
      tall={tall}
      history={history}
    >
      {body}
    </AnchoredLayer>
  );
}

/**
 * The layer an anchored act opens in, with no form of its own: a popover beside its control from
 * 768 px, a bottom sheet below, titled, guarded against the lift of the press that opened it, held
 * open while `pending` (interaction standard CT-2, CT-7); on a phone it pushes a history entry so
 * Back closes it (`useLayerEntry`, as a `FormDialog`'s), an act that moves the address taking that
 * entry's place (`lib/layer-history.ts` in packages/ui). `AnchoredForm` is it around a
 * form; a picker that applies on choice, as a role chip's, is it around its choices (CT-1). Its
 * control is `trigger`, rendered as the layer's trigger; or, for a layer a menu item asks for,
 * none, and `anchor` names the control it opens beside and returns focus to. A list that draws its
 * own edges, as the When chooser's command list, is `bare`: no padding, and no close control on a
 * phone, where Escape, Back and the backdrop close it.
 */
export function AnchoredLayer(props: LayerProps) {
  const { open, onOpenChange, anchor, finalFocus, initialFocus, pending, history } = props;
  // Sheet or popover, and so whether it takes an entry, is decided as it opens (a turned phone).
  const phone = useAtOpen(open, useIsMobile());
  const stray = useStrayGuard(open);
  // While its act is out it refuses to close, and the next Back finds it again (useLayerEntry).
  useLayerEntry(open && phone && history !== "address", () => {
    if (pending) return false;
    onOpenChange(false);
    return true;
  });
  const anchorOf = anchor && (() => (typeof anchor === "function" ? anchor() : anchor.current));
  const popupRef = useRef<HTMLDivElement | null>(null);
  const back = useReturnFocus(open, finalFocus ?? anchorOf, popupRef);
  // The popup's element takes `back.popup`, so focus that moved into another layer stays there.
  const popup = {
    ...stray,
    ref: popupRef,
    finalFocus: back.finalFocus,
    ...(initialFocus ? { initialFocus: focusOn(initialFocus) } : {}),
  };
  return phone ? (
    <SheetLayer {...props} popup={popup} />
  ) : (
    <PopoverLayer {...props} popup={popup} anchorOf={anchorOf} />
  );
}

interface LayerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Whose history entry Back pops on a phone: its own, or, where the address holds its open state
   * (the case's `act`, Reassign), the navigation's that opened it, so it pushes no second one.
   */
  history?: "own" | "address" | undefined;
  /** The control it opens from: a button, which the layer's trigger renders as. */
  trigger?: ReactElement | undefined;
  /** Wraps the trigger, as a key's tip names the control and its key (`KeyTip`). */
  tip?: ((control: ReactElement) => ReactElement) | undefined;
  /** Without `trigger`, the control it opens beside and gives focus back to. */
  anchor?: RefObject<HTMLElement | null> | (() => HTMLElement | null) | undefined;
  /** Where focus goes as it closes, when not the control that opened it. */
  finalFocus?: FinalFocus | undefined;
  title: string;
  /** Its title for assistive technology alone, where what it holds shows its own heading. */
  titleHidden?: boolean;
  description?: ReactNode;
  pending?: boolean;
  children: ReactNode;
  side?: "top" | "bottom";
  align?: "start" | "end";
  /** Where focus goes as it opens; `true` or nothing found, the first control. */
  initialFocus?: (() => HTMLElement | boolean | null) | undefined;
  wide?: boolean;
  tall?: boolean;
  /** What it holds draws its own edges: no padding or gap, and no close control on a phone. */
  bare?: boolean;
  /** The popover's own classes from 768 px, as a width; the phone's sheet is the screen's. */
  className?: string | undefined;
}

/** What both forms of the layer give their popup: the stray guard and where focus goes. */
type Popup = ReturnType<typeof useStrayGuard> & {
  ref: RefObject<HTMLDivElement | null>;
  finalFocus: () => HTMLElement | boolean;
  initialFocus?: () => HTMLElement | boolean;
};

const wrapped = (tip: LayerProps["tip"], control: ReactElement) => (tip ? tip(control) : control);

/** Below 768 px: a bottom sheet over the page, with the history entry its layer took. */
function SheetLayer({
  open,
  onOpenChange,
  trigger,
  tip,
  title,
  titleHidden = false,
  description,
  pending = false,
  tall = false,
  bare = false,
  children,
  popup,
}: LayerProps & { popup: Popup }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} disablePointerDismissal={pending}>
      {trigger && wrapped(tip, <DialogTrigger render={trigger} />)}
      <DialogContent
        {...popup}
        fullOnPhone={tall}
        showCloseButton={!bare}
        className={cn(tall && "flex flex-col", bare && "gap-0 p-0")}
      >
        <DialogHeading title={title} description={description} hidden={titleHidden} />
        {children}
      </DialogContent>
    </Dialog>
  );
}

/** From 768 px: a popover beside its control, or beside `anchorOf`'s element. */
function PopoverLayer({
  open,
  onOpenChange,
  trigger,
  tip,
  title,
  titleHidden = false,
  description,
  side = "bottom",
  align = "start",
  wide = false,
  bare = false,
  className,
  children,
  popup,
  anchorOf,
}: LayerProps & { popup: Popup; anchorOf: (() => HTMLElement | null) | undefined }) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {trigger && wrapped(tip, <PopoverTrigger render={trigger} />)}
      <PopoverContent
        align={align}
        side={side}
        className={cn(
          wide ? "w-96" : "w-80",
          // Never past the room its side has, its middle scrolling, its act in view (core-loop S3).
          "max-h-(--available-height) overflow-hidden",
          bare && "gap-0 p-0",
          className,
        )}
        {...popup}
        {...(anchorOf ? { anchor: anchorOf } : {})}
      >
        <PopoverTitle className={cn(titleHidden && "sr-only")}>{title}</PopoverTitle>
        {description && (
          <PopoverDescription className={cn(titleHidden && "sr-only")}>
            {description}
          </PopoverDescription>
        )}
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** Base UI's `initialFocus` for `element`, or its default where the element is not there. */
const focusOn = (element: () => HTMLElement | boolean | null) => () => element() ?? true;
