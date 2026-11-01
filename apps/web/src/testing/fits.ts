/**
 * Whether a select is wide enough for the choice it shows, its padding and its icon's room counted:
 * a choice cut short ("Complet") is one the reader cannot read (clarity critique).
 */
export function fitsItsChoice(select: HTMLSelectElement): boolean {
  const style = getComputedStyle(select);
  const context = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
  context.font = style.font;
  const text = select.selectedOptions[0]?.textContent ?? "";
  const needed =
    context.measureText(text).width +
    Number.parseFloat(style.paddingLeft) +
    Number.parseFloat(style.paddingRight);
  return select.clientWidth >= Math.ceil(needed);
}
