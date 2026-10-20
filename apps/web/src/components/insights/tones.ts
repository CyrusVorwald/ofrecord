// The classes of each tone a mark is drawn in, written out whole so Tailwind keeps them: a bar's
// fill, a dot's, and a line's stroke, each a design token (packages/ui/src/styles/theme.css).

const tones = {
  success: { bg: "bg-success", fill: "fill-success", stroke: "stroke-success" },
  destructive: { bg: "bg-destructive", fill: "fill-destructive", stroke: "stroke-destructive" },
  warning: { bg: "bg-warning", fill: "fill-warning", stroke: "stroke-warning" },
  "muted-foreground": {
    bg: "bg-muted-foreground",
    fill: "fill-muted-foreground",
    stroke: "stroke-muted-foreground",
  },
  "chart-1": { bg: "bg-chart-1", fill: "fill-chart-1", stroke: "stroke-chart-1" },
  "chart-2": { bg: "bg-chart-2", fill: "fill-chart-2", stroke: "stroke-chart-2" },
  "chart-3": { bg: "bg-chart-3", fill: "fill-chart-3", stroke: "stroke-chart-3" },
  "chart-4": { bg: "bg-chart-4", fill: "fill-chart-4", stroke: "stroke-chart-4" },
  "chart-5": { bg: "bg-chart-5", fill: "fill-chart-5", stroke: "stroke-chart-5" },
  "chart-caution": {
    bg: "bg-chart-caution",
    fill: "fill-chart-caution",
    stroke: "stroke-chart-caution",
  },
} as const;

/** A tone's classes; an unknown one is the first of the series. */
export const toneOf = (name: string) => tones[name as keyof typeof tones] ?? tones["chart-1"];
