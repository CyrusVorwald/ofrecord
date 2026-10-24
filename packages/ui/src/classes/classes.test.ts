/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { arbitraryValues, coloursOutsideTheme } from "../testing/colours.ts";

const read = (dir: string, ext: string) =>
  readdirSync(new URL(dir, import.meta.url))
    .filter((f) => f.endsWith(ext) && !f.endsWith(".test.ts"))
    .map(
      (f) =>
        [
          f.slice(0, -ext.length),
          readFileSync(new URL(`${dir}${f}`, import.meta.url), "utf8"),
        ] as const,
    );
const recipes = read("./", ".ts");
const components = read("../components/", ".tsx");

/** The arbitrary values shadcn ships in the components copied here unchanged. */
const shipped: Record<string, string[]> = {
  // And the 44 px day below md, this repository's divergence (README).
  calendar: [
    "[--cell-radius:var(--radius-md)]",
    "[--cell-size:--spacing(7)]",
    "[--cell-size:--spacing(11)]",
    "text-[0.8rem]",
    "text-[0.8rem]",
    "ring-[3px]",
  ],
  "alert-dialog": ["grid-rows-[auto_1fr]", "grid-rows-[auto_auto_1fr]", "grid-rows-[auto_1fr]"],
  checkbox: ["rounded-[4px]"],
  combobox: [
    "min-w-[calc(var(--anchor-width)+--spacing(7))]",
    "max-h-[min(calc(--spacing(72)---spacing(9)),calc(var(--available-height)---spacing(9)))]",
    "h-[calc(--spacing(5.25))]",
  ],
  dialog: ["max-w-[calc(100%-2rem)]"],
  "dropdown-menu": ["min-w-[96px]"],
  item: ["ring-[3px]"],
  toggle: ["ring-[3px]", "rounded-[min(var(--radius-md),12px)]", "text-[0.8rem]"],
  "input-group": [
    "rounded-[calc(var(--radius)-5px)]",
    "ml-[-0.3rem]",
    "ml-[-0.15rem]",
    "mr-[-0.3rem]",
    "mr-[-0.15rem]",
    "rounded-[calc(var(--radius)-3px)]",
    "rounded-[calc(var(--radius)-3px)]",
  ],
  sheet: [
    "translate-y-[2.5rem]",
    "translate-y-[2.5rem]",
    "translate-x-[-2.5rem]",
    "translate-x-[-2.5rem]",
    "translate-x-[2.5rem]",
    "translate-x-[2.5rem]",
    "translate-y-[-2.5rem]",
    "translate-y-[-2.5rem]",
  ],
  sidebar: [
    "transition-[width]",
    "w-[calc(var(--sidebar-width-icon)+(--spacing(4)))]",
    "transition-[left,right,width]",
    "left-[calc(var(--sidebar-width)*-1)]",
    "right-[calc(var(--sidebar-width)*-1)]",
    "w-[calc(var(--sidebar-width-icon)+(--spacing(4))+2px)]",
    "w-[2px]",
    "transition-[margin,opacity]",
    "transition-[width,height,padding]",
    "shadow-[0_0_0_1px_var(--sidebar-border)]",
    "shadow-[0_0_0_1px_var(--sidebar-accent)]",
  ],
  tabs: ["p-[3px]", "h-[calc(100%-1px)]", "ring-[3px]", "bottom-[-5px]"],
  toast: [
    "z-[calc(1000-var(--toast-index))]",
    "ring-[3px]",
    "[--gap:0.75rem]",
    "[--height:var(--toast-frontmost-height,var(--toast-height))]",
    "[--offset-y:calc(var(--toast-offset-y)*-1+calc(var(--toast-index)*var(--gap)*-1)+var(--toast-swipe-movement-y))]",
    "[--peek:0.75rem]",
    "[--scale:calc(max(0,1-(var(--toast-index)*0.1)))]",
    "[--shrink:calc(1-var(--scale))]",
    "[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)-(var(--toast-index)*var(--peek))-(var(--shrink)*var(--height))))_scale(var(--scale))]",
    "[transition:transform_500ms_cubic-bezier(0.22,1,0.36,1),opacity_500ms,height_150ms]",
    "h-[calc(var(--gap)+1px)]",
    "content-['']",
    "[transform:translateX(var(--toast-swipe-movement-x))_translateY(var(--offset-y))]",
    "[transform:translateY(150%)]",
    "[transform:translateY(150%)]",
    "[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]",
    "[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]",
    "[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]",
    "[transform:translateY(calc(var(--toast-swipe-movement-y)-150%))]",
    "[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]",
    "[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]",
    "[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]",
    "[transform:translateY(calc(var(--toast-swipe-movement-y)-150%))]",
    "ease-[cubic-bezier(0.22,1,0.36,1)]",
    "content-['']",
  ],
  tooltip: ["translate-y-[calc(-50%-2px)]", "rounded-[2px]"],
};

describe("the class recipes the server pages share", () => {
  it("are the nine the server pages import", () => {
    expect(recipes.map(([name]) => name)).toEqual([
      "alert",
      "badge",
      "button",
      "card",
      "comment",
      "input",
      "label",
      "native-select",
      "textarea",
    ]);
  });

  it.each(recipes)("%s names only colours theme.css defines", (_name, source) => {
    expect(coloursOutsideTheme(source)).toEqual([]);
  });

  it.each(components.filter(([name]) => recipes.some(([recipe]) => recipe === name)))(
    "stay out of the %s component, so an update that writes them back inline fails",
    (_name, source) => {
      expect(source).not.toContain("cva(");
      expect(source.match(/className="(?!sr-only")[^"]*"/g)).toBeNull();
      expect(source.match(/\bcn\(\s*["'`]/g)).toBeNull();
    },
  );
});

describe("the components", () => {
  it.each(components)(
    "%s names only token colours, and no arbitrary value shadcn does not ship",
    (name, source) => {
      expect(coloursOutsideTheme(source)).toEqual([]);
      expect(arbitraryValues(source)).toEqual(shipped[name] ?? []);
    },
  );

  it("allow arbitrary values only for components that exist", () => {
    expect(Object.keys(shipped).filter((k) => !components.some(([n]) => n === k))).toEqual([]);
  });
});
