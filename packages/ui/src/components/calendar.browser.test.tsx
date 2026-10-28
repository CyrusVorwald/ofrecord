import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { focus, press, render } from "../testing/render.tsx";
import { Calendar } from "./calendar.tsx";

const OCTOBER = new Date(2026, 9, 1);
const dayButton = (day: number) =>
  document.querySelector<HTMLButtonElement>(
    `[data-day="${new Date(2026, 9, day).toLocaleDateString()}"]`,
  );

/** The calendar as the When chooser holds it: the chosen day in the caller's state. */
function Controlled({ onSelect }: { onSelect: (day: Date | undefined) => void }) {
  const [day, setDay] = useState<Date>();
  return (
    <Calendar
      mode="single"
      defaultMonth={OCTOBER}
      selected={day}
      onSelect={(picked: Date | undefined) => {
        setDay(picked);
        onSelect(picked);
      }}
    />
  );
}

describe("Calendar", () => {
  it("moves focus to the next day on ArrowRight, so Enter picks the day the reader sees focused", async () => {
    const onSelect = vi.fn();
    await render(<Controlled onSelect={onSelect} />);
    await focus(dayButton(15));
    await press("{ArrowRight}");
    expect(document.activeElement).toBe(dayButton(16));
    await press("{Enter}");
    expect(onSelect).toHaveBeenLastCalledWith(new Date(2026, 9, 16));
  });

  it("keeps the chosen day's button, and focus on it, when choosing it renders the grid again", async () => {
    await render(<Controlled onSelect={() => {}} />);
    const before = dayButton(20);
    await focus(before);
    await press("{Enter}");
    expect(dayButton(20)).toBe(before);
    expect(document.activeElement).toBe(before);
  });
});
