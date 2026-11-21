/**
 * The church brand kit: one logo, a few saved colours and the two fonts the
 * Theme Studio applies to the verse and the reference. Saved on its own in
 * brand-kit.json, apart from the themes.
 */
import { create } from "zustand"
import { load, type Store } from "@tauri-apps/plugin-store"

export interface BrandKit {
  /** The logo as a data URL, so it survives restarts and moves with the file. */
  logo: string | null
  /** Saved church colours, as #rrggbb. */
  colours: string[]
  fonts: { verse: string | null; reference: string | null }
}

export const EMPTY_KIT: BrandKit = {
  logo: null,
  colours: [],
  fonts: { verse: null, reference: null },
}

/** The most colours the kit keeps. */
export const MAX_BRAND_COLOURS = 8

interface BrandState extends BrandKit {
  setLogo: (logo: string | null) => void
  addColour: (hex: string) => void
  removeColour: (hex: string) => void
  setFonts: (fonts: BrandKit["fonts"]) => void
}

export const useBrandStore = create<BrandState>((set) => ({
  ...EMPTY_KIT,
  setLogo: (logo) => set({ logo }),
  addColour: (hex) =>
    set((s) => {
      const c = hex.toLowerCase()
      if (s.colours.includes(c)) return s
      return { colours: [...s.colours, c].slice(-MAX_BRAND_COLOURS) }
    }),
  removeColour: (hex) => set((s) => ({ colours: s.colours.filter((c) => c !== hex) })),
  setFonts: (fonts) => set({ fonts }),
}))

export function brandKit(): BrandKit {
  const { logo, colours, fonts } = useBrandStore.getState()
  return { logo, colours, fonts }
}

export function isKitEmpty(kit: BrandKit): boolean {
  return !kit.logo && kit.colours.length === 0 && !kit.fonts.verse && !kit.fonts.reference
}

let store: Store | null = null
let hydration: Promise<void> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null

async function brandFile(): Promise<Store> {
  if (!store) store = await load("brand-kit.json", { autoSave: false, defaults: {} })
  return store
}

/** Load the kit once, then save it a moment after each change. */
export function hydrateBrandKit(): Promise<void> {
  if (hydration) return hydration
  hydration = (async () => {
    try {
      const file = await brandFile()
      const saved = (await file.get("kit")) as Partial<BrandKit> | undefined
      if (saved && typeof saved === "object") {
        useBrandStore.setState({
          logo: typeof saved.logo === "string" ? saved.logo : null,
          colours: Array.isArray(saved.colours)
            ? saved.colours.filter((c) => typeof c === "string").slice(0, MAX_BRAND_COLOURS)
            : [],
          fonts: {
            verse: saved.fonts?.verse ?? null,
            reference: saved.fonts?.reference ?? null,
          },
        })
      }
    } catch {
      console.warn("[brand] Failed to load the brand kit")
    }
    useBrandStore.subscribe((s, prev) => {
      if (s.logo === prev.logo && s.colours === prev.colours && s.fonts === prev.fonts) return
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        saveTimer = null
        void (async () => {
          try {
            const file = await brandFile()
            await file.set("kit", brandKit())
            await file.save()
          } catch {
            console.warn("[brand] Failed to save the brand kit")
          }
        })()
      }, 500)
    })
  })()
  return hydration
}
