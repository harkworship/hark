import { Component, type ErrorInfo, type ReactNode } from "react"

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
  info: ErrorInfo | null
}

/**
 * Top-level error boundary. Without it, a render exception unmounts the whole
 * tree and leaves a blank white window with the error only in the console.
 * This shows the message and stack on screen instead.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, info: null }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Log it too, for the devtools console and any log capture.
    console.error("[hark] Uncaught render error:", error, info.componentStack)
    this.setState({ info })
  }

  render() {
    const { error, info } = this.state
    if (!error) return this.props.children
    return (
      <div
        style={{
          position: "fixed",
          inset: 0,
          overflow: "auto",
          padding: 24,
          background: "#0b0b0c",
          color: "#f4f4f5",
          fontFamily: "ui-monospace, monospace",
          fontSize: 13,
          lineHeight: 1.5,
          zIndex: 99999,
        }}
      >
        {/* Warning amber (--color-warning), written out so it shows even if
            the stylesheet failed. Red is for on air only. */}
        <h1 style={{ color: "#ffb020", fontSize: 16, marginBottom: 8 }}>
          Something crashed while rendering
        </h1>
        <pre style={{ whiteSpace: "pre-wrap" }}>{error.message}</pre>
        {error.stack && (
          <pre style={{ whiteSpace: "pre-wrap", opacity: 0.8, marginTop: 12 }}>{error.stack}</pre>
        )}
        {info?.componentStack && (
          <pre style={{ whiteSpace: "pre-wrap", opacity: 0.65, marginTop: 12 }}>
            {info.componentStack}
          </pre>
        )}
      </div>
    )
  }
}
