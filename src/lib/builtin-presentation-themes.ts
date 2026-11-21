import type { PresentationTheme, SlideMaster } from "@/types"

function master(background: SlideMaster["background"]): SlideMaster {
  return { background, elements: [], textDefaults: {}, shapeDefaults: {} }
}

/**
 * Built-in presentation themes. They only set backgrounds. Users add overlay
 * elements and logos by editing the master and saving it again. They always
 * show in the theme selector and are never persisted.
 */
export const BUILTIN_PRESENTATION_THEMES: PresentationTheme[] = [
  {
    id: "builtin-pres-black",
    name: "Black",
    builtin: true,
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    master: master({ type: "solid", color: "#000000", gradient: null, image: null }),
  },
  {
    id: "builtin-pres-white",
    name: "White",
    builtin: true,
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    master: master({ type: "solid", color: "#ffffff", gradient: null, image: null }),
  },
  {
    id: "builtin-pres-midnight",
    name: "Midnight",
    builtin: true,
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    master: master({
      type: "gradient",
      color: "#0b1220",
      gradient: {
        type: "linear",
        angle: 135,
        stops: [
          { color: "#0f172a", position: 0 },
          { color: "#1e3a5f", position: 100 },
        ],
      },
      image: null,
    }),
  },
  {
    id: "builtin-pres-ember",
    name: "Ember",
    builtin: true,
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    master: master({
      type: "gradient",
      color: "#1a1410",
      gradient: {
        type: "linear",
        angle: 120,
        stops: [
          { color: "#1c1917", position: 0 },
          { color: "#7c2d12", position: 100 },
        ],
      },
      image: null,
    }),
  },
]
