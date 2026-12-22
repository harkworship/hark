/** The decks in the library. Saved. */
import { SAMPLE_PRESENTATION } from "@/lib/sample-presentation"
import type { LibraryState, Part } from "./state"

export const library: Part<LibraryState> = (set) => ({
  items: [SAMPLE_PRESENTATION],
  addItems: (incoming) =>
    set((state) => {
      const seen = new Set(state.items.map((i) => i.id))
      const fresh = incoming.filter((i) => !seen.has(i.id))
      return { items: [...fresh, ...state.items] }
    }),
  upsert: (p) =>
    set((state) => {
      const exists = state.items.some((i) => i.id === p.id)
      return {
        items: exists ? state.items.map((i) => (i.id === p.id ? p : i)) : [p, ...state.items],
      }
    }),
  removeItem: (id) => set((state) => ({ items: state.items.filter((i) => i.id !== id) })),
  renameDeck: (id, title) => {
    const trimmed = title.trim()
    if (!trimmed) return
    set((state) => ({
      items: state.items.map((i) =>
        i.id === id ? { ...i, title: trimmed, updatedAt: Date.now() } : i,
      ),
    }))
  },
})
