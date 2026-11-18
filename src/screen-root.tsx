import { StrictMode, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import { ErrorBoundary } from "@/components/error-boundary"

/**
 * Root for the fullscreen windows. They pull content from the backend, so
 * none of the control app's stores or engine load here.
 */
export function mountScreen(view: ReactNode) {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <ErrorBoundary>{view}</ErrorBoundary>
    </StrictMode>,
  )
}
