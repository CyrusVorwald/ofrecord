/**
 * The closed lists a browser reads as plain data, with no zod: how `list-cases` sorts, orders,
 * and groups its rows, and the states it filters them by. The contracts build their enums from
 * these, so the two cannot differ.
 */
export const finalStates = ["approved", "closed", "rejected"] as const;

/** A Case's state as `list-cases` filters and groups it: still active, or how it ended. */
export const caseStates = ["active", ...finalStates] as const;

/** The orders `list-cases` offers: by creation (the Case number) or by last change. */
export const caseSorts = ["created", "updated"] as const;
export const sortDirections = ["asc", "desc"] as const;

/**
 * How `list-cases` groups its rows, each group contiguous across pages: by Process (its name by
 * code unit, then its id), or by final state, active first, then `finalStates` in order.
 */
export const caseGroups = ["none", "process", "final_state"] as const;

/** Attribute types that hold numbers; ordered comparisons apply to these only (DECISIONS.md). */
export const numericAttributeTypes = ["number", "currency", "rating"] as const;
