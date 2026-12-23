import { Component, type ErrorInfo, type ReactNode } from "react"

interface Props {
  children: ReactNode
  /** What shows instead. */
  fallback: (error: Error, componentStack: string | null, retry: () => void) => ReactNode
  /** Called once for each error caught. */
  onError?: (error: Error) => void
}

interface State {
  error: Error | null
  info: ErrorInfo | null
}

/** Catches a render error so the window doesn't go blank and white. */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, info: null }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    // Log it too, for the devtools console and any log capture.
    console.error("[hark] Uncaught render error:", error, info.componentStack)
    this.setState({ info })
    this.props.onError?.(error)
  }

  /** Render the children again, as a fresh mount. Nothing happens when they are up. */
  retry = () => {
    if (this.state.error) this.setState({ error: null, info: null })
  }

  override render() {
    const { error, info } = this.state
    if (!error) return this.props.children
    return this.props.fallback(error, info?.componentStack ?? null, this.retry)
  }
}
