import { StrictMode, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import { ErrorBoundary } from "@/components/error-boundary"
import { initMediaRoot } from "@/lib/media-root"
import { initDeckFonts } from "@/lib/deck-fonts"

/**
 * Root for the fullscreen windows. They pull content from the backend, so
 * none of the control app's stores or engine load here.
 */
export function mountScreen(view: ReactNode) {
  const root = createRoot(document.getElementById("root")!)
  const render = () =>
    root.render(
      <StrictMode>
        <ErrorBoundary>{view}</ErrorBoundary>
      </StrictMode>,
    )
  // Deck pictures are refs. Wait for the media folder so the first frame has them.
  // Fonts that came with decks, so the room sees the deck's own type.
  initDeckFonts()
  void initMediaRoot().then(render, render)
}
