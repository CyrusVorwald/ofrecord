/**
 * The id of the acknowledgement "Can't do this?" raises (wave 7, outside O25): the comment it rides
 * with, then the Requirement the person cannot act on, so its notice opens that Requirement's
 * reassignment through sign-in. A comment's id is a UUID, 36 characters.
 */
export const CANT_PREFIX = "cant-";

export const cantId = (commentId: string, requirementId: string): string =>
  `${CANT_PREFIX}${commentId}-${requirementId}`;

/** The Requirement a "Can't do this?" acknowledgement is about, or undefined for any other id. */
export const cantTarget = (id: string): string | undefined =>
  id.startsWith(CANT_PREFIX) && id.length > CANT_PREFIX.length + 37
    ? id.slice(CANT_PREFIX.length + 37)
    : undefined;
