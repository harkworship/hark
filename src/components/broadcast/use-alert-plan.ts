import { useEffect, useState } from "react"
import { roomAspect } from "@/engine/alert"
import type { AlertLook } from "@/lib/alert"
import { loadAlertFont, measureAlert } from "@/lib/alert-measure"
import { useOutputStore } from "@/stores/output-store"

/** How the words run on the room's screen in this look. Measured again once the font is here. */
export function useAlertPlan(words: string, look: AlertLook) {
  useOutputStore((s) => s.shownOn.live)
  const [, setLoaded] = useState("")
  useEffect(() => {
    let here = true
    void loadAlertFont(look).then(() => here && setLoaded(look.font))
    return () => {
      here = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the font is loaded
  }, [look.font])
  return measureAlert(words, look, roomAspect())
}
