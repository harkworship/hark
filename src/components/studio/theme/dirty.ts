/**
 * Whether the Theme Studio holds unsaved changes. A quit asks this too, so it
 * stays apart from the Studio's own code, which loads when the Studio opens.
 */
import { useBroadcastStore } from "@/stores"
import { themeUi } from "./studio-ui"

/** Unsaved when the draft is not the copy that was opened or last saved. */
export function isDirty(): boolean {
  const draft = useBroadcastStore.getState().draftTheme
  return !!draft && draft !== themeUi.get().savedDraft
}
