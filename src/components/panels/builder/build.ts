import { create } from "zustand"
import { notify } from "@/engine/notify"
import { builderBlock } from "@/engine/ai-deck/cloud"
import { canBuild, draft, specFrom, useDraft } from "@/engine/ai-deck/draft"
import { startJob, useJobStore } from "@/engine/ai-deck/run"
import { libraryPictures } from "@/lib/media-move"

/** True from Build until the job starts, while the photos are copied. */
const useStarting = create(() => false)

/** True while a job starts or runs, so a second Build has nowhere to go. */
export const useBuilding = () => {
  const running = useJobStore((s) => s.phase === "running")
  const starting = useStarting()
  return running || starting
}

/**
 * Build what the draft says now. The job keeps that snapshot, so editing the
 * draft while the photos are copied doesn't drop the build, and the draft is
 * only cleared if nobody changed it meanwhile.
 */
export async function buildNow(): Promise<void> {
  const d = useDraft.getState()
  if (useStarting.getState() || !canBuild(d) || builderBlock()) return
  if (useJobStore.getState().phase === "running") return
  useStarting.setState(true, true)
  try {
    const refs = await libraryPictures(d.photos.map((p) => p.path))
    // Gone offline or over the limit meanwhile: the bar already says so.
    if (builderBlock()) return
    const dropped = refs.filter((r) => r === null).length
    if (dropped > 0) {
      notify.warn(
        dropped === 1
          ? "Hark couldn't use one of the photos"
          : `Hark couldn't use ${dropped} photos`,
        { detail: "The deck is made without them." },
      )
    }
    const started = startJob({
      ...specFrom(d, refs),
      onSaved: () => {
        if (useDraft.getState() === d) draft.clear()
      },
    })
    useStarting.setState(false, true)
    await started
  } finally {
    useStarting.setState(false, true)
  }
}
