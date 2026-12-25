import { createRef, StrictMode, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import { BlackScreen } from "@/components/broadcast/black-screen"
import { ErrorBoundary } from "@/components/error-boundary"
import { all } from "@/engine/tauri"
import { initMediaRoot } from "@/lib/media-root"
import { initDeckFonts } from "@/lib/deck-fonts"
import { followState, hideSelf, tellOperator, type Screen } from "@/lib/screens"

/** What brings a screen something new to draw, and the command that reads it. */
const CONTENT = {
  live: [["live-output-changed", "get_live_output"]],
  stage: [
    ["live-output-changed", "get_live_output"],
    ["stage-data-changed", "get_stage_data"],
  ],
} as const satisfies Record<Screen, readonly (readonly [event: string, command: string])[]>

/**
 * Root for the fullscreen windows. They pull content from the backend, so
 * none of the control app's stores or engine load here. A view that can't
 * draw goes black until something new comes. Returns how to take it down again.
 */
export function mountScreen(screen: Screen, view: ReactNode): () => void {
  const root = createRoot(document.getElementById("root")!)
  const boundary = createRef<ErrorBoundary>()
  const render = () =>
    root.render(
      <StrictMode>
        <ErrorBoundary
          ref={boundary}
          fallback={() => <BlackScreen screen={screen} />}
          onError={(error) => tellOperator({ screen, what: "content" }, error)}
        >
          {view}
        </ErrorBoundary>
      </StrictMode>,
    )
  // Followed from out here, before the view, so nothing new is missed while it can't draw.
  const unfollow = all(
    CONTENT[screen].map(([event, command]) =>
      followState(event, command, (_, changed) => {
        if (changed) boundary.current?.retry()
      }),
    ),
  )
  // Esc hides the screen, for when it covers the operator's only one. It's
  // out here so it still works when the view can't draw. WebKitGTK sends a key
  // the page didn't take round again. The window is hidden by then, and it's
  // the next Esc, the next time the screen covers Hark, that would be lost.
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return
    e.preventDefault()
    hideSelf(screen)
  }
  window.addEventListener("keydown", onKey)
  // A picture, clip or sound that won't load or play. These errors don't
  // bubble, so catch them on the way down, for every view at once. The room
  // sees nothing in its place, not the web view's broken-picture icon.
  const onError = (e: Event) => {
    const el = e.target
    if (el instanceof HTMLImageElement) el.style.visibility = "hidden"
    if (el instanceof HTMLImageElement || el instanceof HTMLMediaElement)
      tellOperator({ screen, what: "media" }, el.currentSrc || el.src)
  }
  const onLoad = (e: Event) => {
    if (e.target instanceof HTMLImageElement) e.target.style.visibility = ""
  }
  window.addEventListener("error", onError, true)
  // A load never reaches the window, only the page.
  document.addEventListener("load", onLoad, true)
  // Deck pictures are refs. Wait for the media folder so the first frame has them.
  // Fonts that came with decks, so the room sees the deck's own type.
  initDeckFonts()
  void initMediaRoot().then(render, render)
  return () => {
    unfollow()
    window.removeEventListener("keydown", onKey)
    window.removeEventListener("error", onError, true)
    document.removeEventListener("load", onLoad, true)
    root.unmount()
  }
}
