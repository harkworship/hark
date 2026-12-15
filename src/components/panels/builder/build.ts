import { notify } from "@/engine/notify"
import { builderBlock } from "@/lib/ai-deck/cloud"
import { canBuild, draft, specFrom, useDraft } from "@/lib/ai-deck/draft"
import { startJob, useJobStore } from "@/lib/ai-deck/run"
import { libraryPictures } from "@/lib/media-move"

/** True while a job runs, so a second Build has nowhere to go. */
export const useBuilding = () => useJobStore((s) => s.phase === "running")

export async function buildNow(): Promise<void> {
  const d = useDraft.getState()
  if (!canBuild(d) || builderBlock() || useJobStore.getState().phase === "running") return
  const refs = await libraryPictures(d.photos.map((p) => p.path))
  if (useDraft.getState() !== d || builderBlock()) return
  const dropped = refs.filter((r) => r === null).length
  if (dropped > 0) {
    notify.warn(
      dropped === 1 ? "Hark couldn't use one of the photos" : `Hark couldn't use ${dropped} photos`,
      { detail: "The deck is made without them." },
    )
  }
  await startJob({
    ...specFrom(d, refs),
    onSaved: () => {
      if (useDraft.getState() === d) draft.clear()
    },
  })
}
