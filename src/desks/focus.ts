/**
 * Leaving edit layout unmounts the handles and the Done button. When focus
 * was on one of them it would drop to the page, so it goes to the desk button.
 */
export function refocusAfterEdit(): void {
  requestAnimationFrame(() => {
    const now = document.activeElement
    if (now && now !== document.body && now.isConnected) return
    document.querySelector<HTMLElement>("[data-desk-button]")?.focus()
  })
}
