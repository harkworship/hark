import { Component, type ErrorInfo, type ReactNode } from "react"

interface Props {
  children: ReactNode
  /**
   * What the control window shows instead. Without it the window goes black,
   * which is right for a room screen: the congregation shouldn't see an error.
   */
  fallback?: (error: Error, componentStack: string | null, retry: () => void) => ReactNode
}

interface State {
  error: Error | null
  info: ErrorInfo | null
}

/** Catches a render error so the window doesn't go blank and white. */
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

  /** Render the children again, as a fresh mount. */
  retry = () => this.setState({ error: null, info: null })

  render() {
    const { error, info } = this.state
    if (!error) return this.props.children
    const { fallback } = this.props
    if (!fallback) return <div className="fixed inset-0 bg-black" />
    return fallback(error, info?.componentStack ?? null, this.retry)
  }
}
