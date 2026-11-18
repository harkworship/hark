/** Crash reports for the control window's error card. */

/** Everything someone fixing Hark needs, as plain text. */
export function crashDetails(error: Error, componentStack: string | null): string {
  return [
    `Hark ${__HARK_VERSION__}`,
    `OS: ${navigator.platform || "unknown"}`,
    `Browser: ${navigator.userAgent}`,
    "",
    `Error: ${error.message}`,
    "",
    "Stack:",
    error.stack ?? "(none)",
    "",
    "Component stack:",
    componentStack?.trim() || "(none)",
  ].join("\n")
}
