import { useEffect } from "react"
import { all, on } from "@/engine/tauri"
import type { Screen } from "@/lib/screens"

/** What brings a screen something new to draw. */
const CHANGES: Record<Screen, string[]> = {
  live: ["live-output-changed"],
  stage: ["live-output-changed", "stage-data-changed"],
}

/** Black, as the room must never see an error, until there is something new to draw. */
export function BlackUntilNext({ screen, retry }: { screen: Screen; retry: () => void }) {
  useEffect(() => all(CHANGES[screen].map((change) => on(change, retry))), [screen, retry])
  return <div className="fixed inset-0 bg-black" />
}
