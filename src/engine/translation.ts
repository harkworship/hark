import { askForBible, useBibleStore } from "@/stores/bible-store"
import { island } from "./island"

/**
 * Use another installed Bible for heard verses, search and the picker. Rust
 * numbers each switch as it arrives and answers with the Bible in force, which
 * a newer switch may have set, so the picker follows the reply and only when
 * it is newer than what it shows.
 */
export async function chooseTranslation(id: number): Promise<void> {
  try {
    useBibleStore.getState().followTranslation(await askForBible(id))
  } catch (err) {
    console.error(err)
    island.notify({ tone: "error", title: "Couldn't switch the Bible", detail: String(err) })
  }
}
