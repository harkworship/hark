/** Which tools a narrow stage has folded into More. */

/** Makes a button with Words round once its words hide. */
export const ICON_WHEN_NARROW = "@max-[1200px]/stage:w-10 @max-[1200px]/stage:px-0"

/** Folded tools showing in the bar right now. Each is null or hidden once its tools fold. */
export const shown: { wide: HTMLElement | null; mid: HTMLElement | null } = {
  wide: null,
  mid: null,
}

export const isFolded = (at: "wide" | "mid") => {
  const node = shown[at]
  return !node || node.getClientRects().length === 0
}
