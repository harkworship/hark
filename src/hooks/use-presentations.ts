import { useCallback } from "react"
import { invoke } from "@tauri-apps/api/core"
import { importDecks } from "@/engine/deck-import"
import { refreshRenderedDeck, removeDeck } from "@/engine/deck-render"
import { notify } from "@/engine/notify"
import { pickFiles } from "@/engine/pick"
import { isSummaryDeck } from "@/engine/summary-deck"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { scheduleActions } from "@/stores/schedule-store"
import { exportPresentation, reportExport } from "@/lib/presentation-files"
import { errorText } from "@/lib/error-text"
import type { Presentation } from "@/types"

export function usePresentations() {
  const items = usePresentationStore((s) => s.items)

  /** Cue a presentation's first slide into Preview (Take to go live). */
  const present = useCallback((presentation: Presentation) => {
    scheduleActions.cuePresentation(presentation, 0)
  }, [])

  const remove = useCallback((id: string) => removeDeck(id), [])

  /** Create a blank deck and open it in the object editor. */
  const createAndEdit = useCallback(() => {
    usePresentationStore.getState().openNew()
  }, [])

  /**
   * Open a parsed/blank deck in the object editor, at its slide on air (or the
   * one Blank holds), else the one in Preview, else the first.
   */
  const edit = useCallback((id: string) => {
    // Each rewrite redraws today's summary deck, so edits made in the Studio would be lost.
    if (isSummaryDeck(id)) {
      notify.info("The summary changes with each rewrite", {
        detail:
          "Edit its points in the Sermon summary piece. Change its look from Theme in that piece's menu.",
      })
      return
    }
    const ps = usePresentationStore.getState()
    const { programSlide, preBlackSlide, previewSlide } = useBroadcastStore.getState()
    const slides = ps.items.find((p) => p.id === id)?.slides
    const at = [programSlide, preBlackSlide, previewSlide].find((shown) =>
      slides?.some((s) => s.id === shown?.id),
    )
    ps.openEditor(id, at?.id)
  }, [])

  /** Pick `.pptx` and `.harkpres` files and import them. */
  const importPptx = useCallback(async () => {
    await importDecks(
      await pickFiles([
        { name: "Presentations", extensions: ["pptx", "harkpres"] },
        { name: "PowerPoint", extensions: ["pptx"] },
        { name: "Hark Presentation", extensions: ["harkpres"] },
      ]),
    )
  }, [])

  /** Export an authored deck to a `.harkpres` file (PowerPoint decks aren't portable). */
  const exportDeck = useCallback((deck: Presentation) => {
    if (deck.source?.kind === "pptx") {
      notify.error("PowerPoint decks can't be shared as .harkpres", {
        detail: "Share the original .pptx file instead.",
      })
      return
    }
    void exportPresentation(deck)
      .then((result) => {
        if (result) reportExport(deck.title, result)
      })
      .catch((err) => notify.error("Couldn't export the deck", { detail: errorText(err) }))
  }, [])

  /** Import `.pptx` and `.harkpres` files dropped from the OS. */
  const importDroppedPptx = useCallback((files: File[]) => importDecks(files), [])

  /** Open a rendered deck's source in the real PowerPoint for editing. */
  const editInPowerPoint = useCallback((deck: Presentation) => {
    const opening = notify.busy("Opening in PowerPoint…")
    void invoke("open_in_powerpoint", { id: deck.id })
      .then(() =>
        notify.info("Opened in PowerPoint", {
          detail: "When you save and close, click the deck's refresh button to update the slides.",
        }),
      )
      .catch((err) =>
        notify.error("Couldn't open the deck in PowerPoint", { detail: errorText(err) }),
      )
      .finally(() => opening.done())
  }, [])

  /** Manually re-render a deck (the file-watch auto-refresh uses the same path). */
  const rerender = useCallback((deck: Presentation) => refreshRenderedDeck(deck.id), [])

  return {
    items,
    present,
    remove,
    createAndEdit,
    edit,
    importPptx,
    importDroppedPptx,
    editInPowerPoint,
    rerender,
    exportDeck,
  }
}
