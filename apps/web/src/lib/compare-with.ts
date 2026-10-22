import { useState } from "react";

interface Versioned {
  id: string;
  version_number: number;
}

/**
 * "Compare with" on a version's page (wave 7, AU-3), shared by a process's and a policy's: the
 * other versions, newest first, the one chosen, at first `start`, and the two in the order they
 * were saved, older first; neither while none is chosen.
 */
export function useCompareWith<V extends Versioned>(versions: readonly V[], version: V, start?: V) {
  const others = versions
    .filter((v) => v.id !== version.id)
    .sort((a, b) => b.version_number - a.version_number);
  const [chosen, setChosen] = useState(start?.id);
  const other = others.find((v) => v.id === chosen);
  const pair = other ? [other, version].sort((a, b) => a.version_number - b.version_number) : [];
  return { others, other, choose: setChosen, older: pair[0], newer: pair[1] };
}
