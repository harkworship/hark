import { StrictMode, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import { BlackUntilNext } from "@/components/broadcast/black-until-next"
import { ErrorBoundary } from "@/components/error-boundary"
import { initMediaRoot } from "@/lib/media-root"
import { initDeckFonts } from "@/lib/deck-fonts"
import { hideSelf, tellOperator, type Screen } from "@/lib/screens"

/**
 * Root for the fullscreen windows. They pull content from the backend, so
 * none of the control app's stores or engine load here. Returns how to take
 * it down again.
 */
export function mountScreen(screen: Screen, view: ReactNode): () => void {
  const root = createRoot(document.getElementById("root")!)
  const render = () =>
    root.render(
      <StrictMode>
        <ErrorBoundary
          fallback={(_error, _stack, retry) => <BlackUntilNext screen={screen} retry={retry} />}
          onError={(error) => tellOperator({ screen, what: "content" }, error)}
        >
          {view}
        </ErrorBoundary>
      </StrictMode>,
    )
  // Esc hides the screen, for when it covers the operator's only one. It's
  // out here so it still works when the view can't draw.
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") hideSelf(screen)
  }
  window.addEventListener("keydown", onKey)
  // Deck pictures are refs. Wait for the media folder so the first frame has them.
  // Fonts that came with decks, so the room sees the deck's own type.
  initDeckFonts()
  void initMediaRoot().then(render, render)
  return () => {
    window.removeEventListener("keydown", onKey)
    root.unmount()
  }
}
