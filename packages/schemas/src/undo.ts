/**
 * The one window an Undo is held for on the server when what it undoes tells someone (wave 7,
 * eow-c I4): the news that a delegation ended, the re-routing a revoked role sets off, and what a
 * discarded Draft's drafter learns and process health counts all wait this long, so an Undo inside
 * it leaves nothing told. Gmail holds an Undo send for up to 30 seconds.
 */
export const UNDO_HOLD_MS = 30_000;

/**
 * How long the toast of such an Undo offers it at most, paused or not, counted from the press:
 * inside the hold, with a margin for the request, so an Undo never outlives what it holds back.
 */
export const UNDO_DEADLINE_MS = 25_000;
