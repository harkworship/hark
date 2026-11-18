import { useEffect } from "react"
import { scheduleActions, useUiStore } from "@/stores"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"

/**
 * Global operator key bindings (EasyWorship-style), mounted once at the app root.
 *
 *   ↑ / ↓        prev / next SLIDE of the active item → staged into Preview
 *   ← / →        prev / next SCHEDULE ITEM → staged into Preview
 *   Home / End   first / last slide
 *   Space        Take — publish Preview to Program (Go Live)
 *   PageUp/Down   advance the LIVE program through the live item's slides
 *
 * Arrows only STAGE (silent); Space is the explicit publish. Arrow keys are
 * skipped while focus is inside the search panel (it has its own book-tab verse
 * navigation) and while typing in any input.
 */
export function useScheduleKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      const tag = el?.tagName
      if (tag === "INPUT" || tag === "TEXTAREA" || el?.isContentEditable) return
      // The presentation editor / theme designer own the keyboard while open.
      if (usePresentationStore.getState().isEditorOpen) return
      if (useBroadcastStore.getState().isDesignerOpen) return

      // Take — publish Preview → Program.
      if (e.code === "Space" || e.key === " " || e.key === "Enter") {
        e.preventDefault()
        scheduleActions.commitLive()
        return
      }

      // Black the live screen (toggle).
      if (e.key === "b" || e.key === "B") {
        e.preventDefault()
        useBroadcastStore.getState().toggleBlack()
        return
      }

      // Keyboard cheat-sheet (Shift+/). Match the shifted key and the physical
      // key, since some webviews report "/" on keydown even with Shift held.
      if (e.key === "?" || (e.shiftKey && (e.key === "/" || e.code === "Slash"))) {
        e.preventDefault()
        useUiStore.getState().toggleHelp()
        return
      }

      const inSearchPanel = !!el?.closest?.('[data-slot="search-panel"]')

      switch (e.key) {
        case "ArrowDown":
          if (inSearchPanel) return
          e.preventDefault()
          scheduleActions.nextSlide()
          break
        case "ArrowUp":
          if (inSearchPanel) return
          e.preventDefault()
          scheduleActions.prevSlide()
          break
        case "ArrowRight":
          if (inSearchPanel) return
          e.preventDefault()
          scheduleActions.nextItem()
          break
        case "ArrowLeft":
          if (inSearchPanel) return
          e.preventDefault()
          scheduleActions.prevItem()
          break
        case "Home":
          e.preventDefault()
          scheduleActions.firstSlide()
          break
        case "End":
          e.preventDefault()
          scheduleActions.lastSlide()
          break
        case "PageDown":
          e.preventDefault()
          scheduleActions.liveAdvance(1)
          break
        case "PageUp":
          e.preventDefault()
          scheduleActions.liveAdvance(-1)
          break
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
}
