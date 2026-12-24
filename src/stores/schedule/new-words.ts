/** Gives songs already chosen the words of a corrected hymnal. */
import type { ScheduleItem, Song } from "@/types"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { bilingualSnapshot, songItem } from "./items"
import { previewHasSlide } from "./on-screen"
import { itemSlides } from "./slides"
import { useScheduleStore } from "./store"
import { clearCue, restagePreview } from "./take"

/** Songs read again, by the id of the item that has the old words. */
export type NewWords = ReadonlyMap<string, { song: Song; sibling: Song | null }>

/**
 * Put the new words in the schedule's rows and in Preview, which stays on the
 * verse it showed. What the room sees, and the verses Next steps through from
 * there, are left until the operator shows the song again.
 */
export function putNewWords(read: NewWords): void {
  const renew = (item: ScheduleItem): ScheduleItem => {
    const found = read.get(item.id)
    if (item.kind !== "song" || !found) return item
    const { number, title, sections } = found.song
    const { displayMode } = item
    return {
      ...item,
      number,
      title,
      sections,
      ...bilingualSnapshot(found.song, { displayMode, sibling: found.sibling }),
    }
  }
  const { items, cuedItem, cuedIndex } = useScheduleStore.getState()
  useScheduleStore.setState({ items: items.map(renew) })

  const found = cuedItem && read.get(cuedItem.id)
  if (!found) return
  // Verses picked one by one were picked by their place in the old words.
  if (cuedItem.id.startsWith(`${songItem(found.song).id}-`)) {
    clearCue()
    return
  }
  const old = itemSlides(cuedItem)[cuedIndex]
  const shown = previewHasSlide(useBroadcastStore.getState(), old)
  const cued = renew(cuedItem)
  const slides = itemSlides(cued)
  const same = (at: number) => slides[at]?.section === old?.section
  const index = same(cuedIndex)
    ? cuedIndex
    : Math.max(
        0,
        slides.findIndex((_, at) => same(at)),
      )
  useScheduleStore.getState().setCued(cued, index)
  if (shown && slides[index]) restagePreview(slides[index], "song")
}
