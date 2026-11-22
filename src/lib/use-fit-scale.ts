import { useCallback } from "react"

/**
 * Menus and popovers read this, so a list opened from a shrunk window is
 * shrunk with it. They open in a portal outside the window, so they can't
 * inherit its scale.
 */
export const FIT_SCALE_VAR = "--dialog-fit-scale"

/**
 * A callback ref that shrinks an element as one picture, so it takes no more
 * than `fill` of the window's width and height, and never less than `min` of
 * its size. Its layout keeps its full size, so a small window shows the same
 * window a 1440 by 900 screen does, only smaller, with room around it.
 *
 * It sets the CSS `scale` property, which leaves Tailwind's translate alone,
 * and a max height that keeps the shrunk picture inside the window. Use it on
 * a modal window, since the menu scale is page-wide while it is mounted.
 */
export function useFitScale({ fill = 0.82, min = 0.8 }: { fill?: number; min?: number } = {}) {
  return useCallback(
    (el: HTMLElement | null) => {
      if (!el) return
      const root = document.documentElement.style
      const fit = () => {
        // Offset sizes are the layout's, before the scale.
        const w = el.offsetWidth
        const h = el.offsetHeight
        if (!w || !h) return
        const s = Math.min(
          1,
          Math.max(min, Math.min((innerWidth * fill) / w, (innerHeight * fill) / h)),
        )
        el.style.scale = s === 1 ? "" : String(s)
        el.style.maxHeight = `calc((100vh - 1rem) / ${s})`
        if (s === 1) root.removeProperty(FIT_SCALE_VAR)
        else root.setProperty(FIT_SCALE_VAR, String(s))
      }
      fit()
      window.addEventListener("resize", fit)
      const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit)
      watch?.observe(el)
      return () => {
        window.removeEventListener("resize", fit)
        watch?.disconnect()
        root.removeProperty(FIT_SCALE_VAR)
      }
    },
    [fill, min],
  )
}
