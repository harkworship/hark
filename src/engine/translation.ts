import { askForBible, useBibleStore } from "@/stores/bible-store"
import { island } from "./island"

/**
 * Use another installed Bible for heard verses, search and the picker. Rust
 * numbers each switch as it arrives and answers with the Bible in force, which
 * a newer switch may have set, so the picker follows the reply and only when
 * it is newer than what it shows. Returns why it failed, or null. `quiet`
 * leaves the island out, for setup, which covers it and says the reason itself.
 */
export async function chooseTranslation(id: number, quiet = false): Promise<string | null> {
  try {
    useBibleStore.getState().followTranslation(await askForBible(id))
    return null
  } catch (err) {
    console.error(err)
    if (!quiet) sayBibleFailed(String(err))
    return String(err)
  }
}

/** Tell the operator on the island that the Bible didn't switch, and why. */
export function sayBibleFailed(why: string): void {
  island.notify({ tone: "error", title: "Couldn't switch the Bible", detail: why })
}
