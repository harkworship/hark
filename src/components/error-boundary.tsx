import { Component, type ErrorInfo, type ReactNode } from "react"

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
  info: ErrorInfo | null
}

/**
 * Top-level error boundary. Without it, any render-time exception unmounts the
 * whole tree and leaves a blank white window with the error only in the console.
 * This renders the message + stack on screen so failures are diagnosable.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, info: null }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Also log so it shows up in the devtools console / any log capture.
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
        <h1 style={{ color: "#f87171", fontSize: 16, marginBottom: 8 }}>
          Something crashed while rendering
        </h1>
        <pre style={{ whiteSpace: "pre-wrap", color: "#fca5a5" }}>
          {error.message}
        </pre>
        {error.stack && (
          <pre style={{ whiteSpace: "pre-wrap", opacity: 0.8, marginTop: 12 }}>
            {error.stack}
          </pre>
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
