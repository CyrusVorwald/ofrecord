/** Query key factories. The only place keys are spelled; commands, events, and collections import them. */
export const keys = {
  case: (id: string) => ["case", id] as const,
  cases: () => ["cases"] as const,
  assignments: () => ["assignments"] as const,
} as const;
