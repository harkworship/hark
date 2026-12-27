/**
 * Web fonts for canvas drawing. A canvas never asks the browser for a web
 * font, so a theme drawn before its faces load uses a fallback. Callers load
 * the faces first, or draw and then draw again once they arrive.
 */
import type { BroadcastTheme } from "@/types/broadcast"

type TextStyle = Pick<BroadcastTheme["verseText"], "fontFamily" | "fontWeight"> & {
  fontStyle?: BroadcastTheme["verseText"]["fontStyle"]
}

const face = (r: TextStyle) =>
  `${r.fontStyle === "italic" ? "italic " : ""}${r.fontWeight} 40px "${r.fontFamily}"`

/** The faces a theme draws with: verse text, title, a song look's chorus and the label. */
export function themeFaces(theme: BroadcastTheme): string[] {
  const styles: TextStyle[] = [theme.verseText, theme.reference]
  const chorus = theme.song?.chorus?.text
  if (chorus) styles.push(chorus)
  if (theme.label?.text) styles.push(theme.label)
  return [...new Set(styles.map(face))]
}

const loading = new Map<string, Promise<unknown>>()

function fontSet(): FontFaceSet | undefined {
  return typeof document !== "undefined" ? document.fonts : undefined
}

/** Load faces, sharing one request per face. `fresh` skips a past request. */
export function loadFaces(faces: string[], fresh = false): Promise<void> {
  const fonts = fontSet()
  if (!fonts?.load) return Promise.resolve()
  return Promise.all(
    faces.map((f) => {
      let p = fresh ? undefined : loading.get(f)
      if (!p) {
        p = fonts.load(f).catch(() => [])
        loading.set(f, p)
      }
      return p
    }),
  ).then(() => undefined)
}

/** Load the faces a theme uses. Resolves at once for faces already loaded. */
export function loadThemeFonts(theme: BroadcastTheme): Promise<void> {
  return loadFaces(themeFaces(theme))
}

/**
 * Make sure a theme's faces are loaded. Returns true when they already are.
 * Otherwise starts loading them and calls `onReady` once they arrive, so the
 * caller can draw again. A system font, which needs no loading, counts as
 * ready.
 */
export function ensureThemeFonts(theme: BroadcastTheme, onReady: () => void): boolean {
  const fonts = fontSet()
  if (!fonts?.check) return true
  const missing = themeFaces(theme).filter((f) => !fonts.check(f))
  if (missing.length === 0) return true
  // check() is the truth here: a face it misses gets a new request, even if
  // an earlier one settled.
  void loadFaces(missing, true).then(onReady)
  return false
}
