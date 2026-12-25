/** What more than one part of the Sermon summary piece uses. */
import type { useDeckMarks } from "@/hooks/use-summary-deck"
import type { Sermon } from "../summary-editing"

export function plural(n: number, one: string, many: string) {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`
}

export const isSignedOut = (sermon: Sermon) =>
  sermon.cloud === "signedOut" || sermon.cloud === "signingIn"

export type DeckMarks = ReturnType<typeof useDeckMarks>
