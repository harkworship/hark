/** Loads something a setup step shows, and says when that failed. */
import { useState, useCallback, useEffect } from "react"

type Load = "loading" | "failed" | "done"

/**
 * Loads a list Hark loads when it starts, again if it came up empty, since a
 * failed start only reaches the island, which setup covers.
 */
export function useLoad(have: boolean, load: () => Promise<boolean>): [Load, () => void] {
  const [state, setState] = useState<Load>(have ? "done" : "loading")
  const run = useCallback(() => {
    setState("loading")
    void load().then((ok) => setState(ok ? "done" : "failed"))
  }, [load])
  // Once, when the step opens.
  useEffect(() => {
    if (!have) run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return [have ? "done" : state, run]
}
