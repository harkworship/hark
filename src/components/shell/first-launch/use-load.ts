/** Loads something a setup step shows, and says when that failed. */
import { useState, useCallback, useEffect, useRef } from "react"

type Load = "loading" | "failed" | "done"

/**
 * Loads a list Hark loads when it starts, again if it came up empty, since a
 * failed start only reaches the island, which setup covers.
 */
export function useLoad(have: boolean, load: () => Promise<boolean>): [Load, () => void] {
  const [state, setState] = useState<Load>(have ? "done" : "loading")
  const ask = useCallback(() => {
    void load().then((ok) => setState(ok ? "done" : "failed"))
  }, [load])
  // Once, when the step opens.
  const opened = useRef(false)
  useEffect(() => {
    if (opened.current) return
    opened.current = true
    if (!have) ask()
  }, [have, ask])
  const again = useCallback(() => {
    setState("loading")
    ask()
  }, [ask])
  return [have ? "done" : state, again]
}
