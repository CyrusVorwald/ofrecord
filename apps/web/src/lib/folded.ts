/** Words as a search compares them: any case, any accent, so "jose" finds "José". */
export const folded = (words: string) =>
  words.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
