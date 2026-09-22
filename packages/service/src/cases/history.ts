/**
 * `case_history.command` spells a command with underscores; the registry names it with dashes.
 * The conversion lives here, with the names the state loader reads back.
 */
export const historyCommand = (registryName: string): string => registryName.replace(/-/g, "_");

export const historyCommands = {
  startCase: "start_case",
  reevaluate: "reevaluate",
  reassign: historyCommand("reassign"),
  setFact: historyCommand("set-fact"),
} as const;
