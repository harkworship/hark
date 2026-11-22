import { applyNdiOutput } from "@/lib/ndi-lifecycle"
import { useNdiFeeds, useNdiStore, type NdiOutputId } from "@/stores/ndi-store"

/**
 * What one NDI output's controls read and do. The switch is what the operator
 * asked for, and `useNdiFeeds` is what the backend said when the last start or
 * stop replied.
 */
export function useNdiOutput(id: NdiOutputId) {
  const cfg = useNdiStore((s) => s[id])
  const setOutput = useNdiStore((s) => s.setOutput)
  const feed = useNdiFeeds((s) => s[id])
  const { on, unknown, busy } = feed
  // The profile is locked while live, while Hark can't tell whether the feed
  // is off, and while a start or stop is out. Change it while off, then turn on.
  const locked = cfg.enabled || on || unknown || busy
  const toggle = (enabled: boolean) => {
    setOutput(id, { enabled })
    void applyNdiOutput(id)
  }
  return { cfg, setOutput, feed, locked, toggle }
}
