/**
 * What the backend says when asked to stop something that was not running.
 * The engines take these replies as a confirmed stop, so they must match the
 * Rust strings exactly. not-running.test.ts checks them against the Rust.
 */
export const NOT_RUNNING = {
  http: "HTTP API server is not running",
  osc: "OSC listener is not running",
} as const
