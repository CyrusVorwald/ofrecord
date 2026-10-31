import { Button } from "@ofrecord/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@ofrecord/ui/components/dialog";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@ofrecord/ui/components/popover";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "@ofrecord/ui/lib/utils";
import type { ComponentProps, ReactElement, ReactNode, RefObject } from "react";
import { CommandButton } from "@/components/command-button";
import {
  type FinalFocus,
  finalFocusOf,
  LayerForm,
  SUBMIT_KEY,
  type Submittable,
  useBackCloses,
} from "@/components/form-dialog";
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
 * the sheet, keeps what was typed. A decision's layer (docs/client-architecture.md, The Case page)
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
  checking = false,
  variant,
  actProps,
  initialFocus,
  wide = false,
  tall = false,
  anchor,
  finalFocus,
  backCloses = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * On a phone, Back closes it (`AnchoredLayer`'s `backCloses`): for a form whose act moves the
   * address only once it has closed (`afterLayerCloses`).
   */
  backCloses?: boolean;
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
            pending={pending}
            checking={checking}
            steady
            variant={variant}
            aria-keyshortcuts={SUBMIT_KEY.aria}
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
      initialFocus={initialFocus}
      wide={wide}
      tall={tall}
      backCloses={backCloses}
    >
      {body}
    </AnchoredLayer>
  );
}

/**
 * The layer an anchored act opens in, with no form of its own: a popover beside its control from
 * 768 px, a bottom sheet below, titled, guarded against the lift of the press that opened it, held
 * open while `pending` (interaction standard CT-2, CT-7); on a phone, a picker's (`backCloses`)
 * pushes a history entry so Back closes it (`useBackCloses`, as a `FormDialog`'s). `AnchoredForm` is it around a
 * form; a picker that applies on choice, as a role chip's, is it around its choices (CT-1). Its
 * control is `trigger`, rendered as the layer's trigger; or, for a layer a menu item asks for,
 * none, and `anchor` names the control it opens beside and returns focus to.
 */
export function AnchoredLayer({
  open,
  onOpenChange,
  trigger,
  anchor,
  finalFocus,
  title,
  description,
  pending = false,
  children,
  side = "bottom",
  initialFocus,
  wide = false,
  tall = false,
  backCloses = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * On a phone, opening it pushes a history entry so Back closes it. Only for a layer whose acts
   * never navigate, a picker's, since an act that writes the address while the layer is open leaves
   * that entry behind, and the next Back would then stay on the page (review R2-B2).
   */
  backCloses?: boolean;
  /** The control it opens from: a button, which the layer's trigger renders as. */
  trigger?: ReactElement | undefined;
  /** Without `trigger`, the control it opens beside and gives focus back to. */
  anchor?: RefObject<HTMLElement | null> | undefined;
  /** Where focus goes as it closes, when not the control that opened it. */
  finalFocus?: FinalFocus | undefined;
  title: string;
  description?: ReactNode;
  pending?: boolean;
  children: ReactNode;
  side?: "top" | "bottom";
  initialFocus?: (() => HTMLElement | null) | undefined;
  wide?: boolean;
  tall?: boolean;
}) {
  const phone = useIsMobile();
  const stray = useStrayGuard(open);
  useBackCloses(open && phone && backCloses, () => onOpenChange(false));
  const back =
    finalFocus !== undefined
      ? { finalFocus: finalFocusOf(finalFocus) }
      : anchor
        ? { finalFocus: () => anchor.current ?? true }
        : {};
  if (phone)
    return (
      <Dialog open={open} onOpenChange={onOpenChange} disablePointerDismissal={pending}>
        {trigger && <DialogTrigger render={trigger} />}
        <DialogContent
          {...stray}
          {...back}
          {...(initialFocus ? { initialFocus: focusOn(initialFocus) } : {})}
          fullOnPhone={tall}
          className={cn(tall && "flex flex-col")}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          {children}
        </DialogContent>
      </Dialog>
    );
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {trigger && <PopoverTrigger render={trigger} />}
      <PopoverContent
        align="start"
        side={side}
        className={cn(
          wide ? "w-96" : "w-80",
          // Never past the room its side has, its middle scrolling, its act in view (core-loop S3).
          "max-h-(--available-height) overflow-hidden",
        )}
        {...stray}
        {...(anchor ? { anchor } : {})}
        {...back}
        {...(initialFocus ? { initialFocus: focusOn(initialFocus) } : {})}
      >
        <PopoverTitle>{title}</PopoverTitle>
        {description && <PopoverDescription>{description}</PopoverDescription>}
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** Base UI's `initialFocus` for `element`, or its default where the element is not there. */
const focusOn = (element: () => HTMLElement | null) => () => element() ?? true;
