/*
 * What the screen windows need to show an identify number. Kept free of
 * stores so those windows do not load zustand or the settings store.
 */

/** Sent to the screen windows, each of which shows its own number. */
export const IDENTIFY_EVENT = "identify-screens"

export interface IdentifyPayload {
  live: number | null
  stage: number | null
  ms: number
}
