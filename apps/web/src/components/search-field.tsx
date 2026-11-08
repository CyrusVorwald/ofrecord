import { SEARCH_QUERY_MAX } from "@ofrecord/schemas/limits";
import { Button } from "@ofrecord/ui/components/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@ofrecord/ui/components/input-group";
import { Kbd } from "@ofrecord/ui/components/kbd";
import { cn } from "@ofrecord/ui/lib/utils";
import { SearchIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { bind, useActions } from "@/lib/actions";
import { SEARCH_MS } from "@/lib/case-list";

const SEARCH_KEY = bind("/");

/**
 * The search, bound to `q` a moment after the last key; "/" focuses it from anywhere but a field,
 * a dialog, or a menu, and Escape clears it. On a phone it sits behind an icon until it holds a search.
 */
export function SearchField({
  value,
  onChange,
  label = "Search cases",
  placeholder = label,
  open: always = false,
  autoFocus = false,
  className,
}: {
  value: string | undefined;
  onChange: (q: string | undefined, replace: boolean) => void;
  /** What it searches, as its name and placeholder say: "Search cases", "Search parties". */
  label?: string;
  /** What the empty field says, where it searches more than its name says. */
  placeholder?: string;
  /** Shown on a phone too, not behind its icon, where the search is the page's first control. */
  open?: boolean;
  /** Focused as the page opens, where the search is what the page is for. */
  autoFocus?: boolean;
  /** The field's own width where the row gives it more, over the lists' 256 px. */
  className?: string;
}) {
  const [text, setText] = useState(value ?? "");
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const sent = useRef(value);
  const emit = useEffectEvent(onChange);
  // Back and Forward, or clearing from elsewhere, set the field to the address.
  useEffect(() => {
    if (value !== sent.current) {
      sent.current = value;
      setText(value ?? "");
    }
  }, [value]);
  useEffect(() => {
    const q = text.trim() || undefined;
    if (q === sent.current) return;
    const timer = setTimeout(() => {
      // A search typed on top of another replaces it in the history.
      emit(q, sent.current !== undefined && q !== undefined);
      sent.current = q;
    }, SEARCH_MS);
    return () => clearTimeout(timer);
  }, [text]);
  const reach = () => {
    setOpen(true);
    requestAnimationFrame(() => input.current?.focus());
  };
  useActions([
    {
      id: "search",
      label,
      key: SEARCH_KEY,
      scope: "page",
      kind: "focus",
      run: reach,
    },
  ]);
  const shown = always || open || text !== "";
  return (
    <>
      {!shown && (
        <Button
          variant="ghost"
          size="icon"
          aria-label="Search"
          onClick={reach}
          className="size-11 md:hidden"
        >
          <SearchIcon aria-hidden />
        </Button>
      )}
      <InputGroup
        // Beside other controls on a row it gives way first, down to its icon (review R3-3).
        className={cn(
          shown
            ? "w-full max-md:order-last pointer-coarse:h-11 md:w-64 md:min-w-9 md:shrink-8 md:overflow-hidden"
            : "w-64 max-md:hidden md:min-w-9 md:shrink-8 md:overflow-hidden",
          className,
        )}
      >
        <InputGroupAddon>
          <SearchIcon aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          ref={input}
          role="searchbox"
          aria-label={label}
          aria-keyshortcuts={SEARCH_KEY.aria}
          placeholder={placeholder}
          maxLength={SEARCH_QUERY_MAX}
          value={text}
          autoFocus={autoFocus}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            setText("");
            if (sent.current !== undefined) {
              sent.current = undefined;
              onChange(undefined, false);
            }
          }}
          onBlur={() => setOpen(false)}
          data-touch
        />
        <InputGroupAddon align="inline-end" className="max-md:hidden">
          <Kbd aria-hidden>/</Kbd>
        </InputGroupAddon>
      </InputGroup>
    </>
  );
}
