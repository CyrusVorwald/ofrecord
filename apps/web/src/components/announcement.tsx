/** A live region that says `lines` to a screen reader as they change, one paragraph each. */
export function Announcement({ lines }: { lines: string[] }) {
  return (
    <div role="status" className="sr-only">
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}
