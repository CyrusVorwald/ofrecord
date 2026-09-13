/** The model gateway. Absent in profiles without an authorized endpoint; every AI feature then reports "unavailable in this deployment". */
export interface ModelPort {
  complete(input: { prompt: string; maxTokens: number }): Promise<{ text: string }>;
}
