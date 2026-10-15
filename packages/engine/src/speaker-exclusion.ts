/**
 * Which excluded attendee a transcript segment was heard from, if any (ADR 0018, section 6, layer
 * 6: an objection leaves that speaker out). Pure. A segment is known to be an attendee's only by
 * how its speaker is known, never by a voiceprint: the capturing person's own channel (0) is theirs,
 * and a platform's segment names its speaker, matched to the attendee's name or platform identity.
 * Anyone else on the others' channel cannot be told apart, so their segments stay.
 */
export interface ExcludedAttendee {
  id: string;
  actorId: string | null;
  name: string;
  platformIdentity: string | null;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function excludedSpeaker(
  segment: { channel: number | null; speakerLabel: string | null },
  excluded: readonly ExcludedAttendee[],
  capturerActorId: string | null,
): ExcludedAttendee | null {
  if (segment.channel === 0)
    return excluded.find((a) => a.actorId !== null && a.actorId === capturerActorId) ?? null;
  const label = segment.speakerLabel;
  if (segment.channel !== null || label === null) return null;
  return (
    excluded.find(
      (a) =>
        same(a.name, label) || (a.platformIdentity !== null && same(a.platformIdentity, label)),
    ) ?? null
  );
}
