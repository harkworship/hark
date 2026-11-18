import { invoke } from "@tauri-apps/api/core"
import { useBibleStore } from "@/stores/bible-store"
import { island } from "./island"

/** Use another installed Bible for heard verses, search and the picker. */
export async function chooseTranslation(id: number): Promise<void> {
  try {
    await invoke("set_active_translation", { translationId: id })
    useBibleStore.getState().setActiveTranslation(id)
  } catch (err) {
    console.error(err)
    island.notify({ tone: "error", title: "Couldn't switch the Bible", detail: String(err) })
  }
}
