/**
 * Studio keyboard commands. One pure function turns a key press into a
 * command so the canvas and the tests agree on every shortcut.
 */
import { isTab, MOD, SHIFT } from "@/lib/keys"

export type CanvasCommand =
  | { kind: "nudge"; dx: number; dy: number }
  | { kind: "resize"; dw: number; dh: number }
  | { kind: "rotate"; deg: number }
  | { kind: "delete" }
  | { kind: "duplicate" }
  | { kind: "copy" }
  | { kind: "cut" }
  | { kind: "paste" }
  | { kind: "undo" }
  | { kind: "redo" }
  | { kind: "group" }
  | { kind: "ungroup" }
  | { kind: "lock" }
  | { kind: "forward" }
  | { kind: "backward" }
  | { kind: "selectAll" }
  | { kind: "edit" }
  | { kind: "cycle"; back: boolean }
  | { kind: "escape" }

export interface KeyLike {
  key: string
  code?: string
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
}

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}

/**
 * The command for a key press on the canvas, or null to let it through.
 * Arrows nudge 1 px (Shift for 10). Alt with arrows resizes, and Alt with
 * Shift and Left or Right rotates by 15°.
 */
export function canvasCommand(e: KeyLike): CanvasCommand | null {
  const mod = !!(e.ctrlKey || e.metaKey)
  const shift = !!e.shiftKey
  const alt = !!e.altKey
  const arrow = ARROWS[e.key]
  if (arrow && !mod) {
    if (alt && shift && arrow[0] !== 0) return { kind: "rotate", deg: arrow[0] * 15 }
    const n = shift ? 10 : 1
    if (alt) return { kind: "resize", dw: arrow[0] * n, dh: arrow[1] * n }
    return { kind: "nudge", dx: arrow[0] * n, dy: arrow[1] * n }
  }
  if (!mod && !alt) {
    if (e.key === "Delete" || e.key === "Backspace") return { kind: "delete" }
    if (e.key === "Escape") return { kind: "escape" }
    if (e.key === "Enter") return { kind: "edit" }
    if (isTab(e)) return { kind: "cycle", back: shift }
    return null
  }
  if (!mod) return null
  // Letters match on the code too, so a non-English layout still works.
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const is = (letter: string) => k === letter || e.code === `Key${letter.toUpperCase()}`
  if (is("z")) return shift ? { kind: "redo" } : { kind: "undo" }
  if (is("y")) return { kind: "redo" }
  if (is("c") && !shift) return { kind: "copy" }
  if (is("x") && !shift) return { kind: "cut" }
  if (is("v") && !shift) return { kind: "paste" }
  if (is("d")) return { kind: "duplicate" }
  if (is("a") && !shift) return { kind: "selectAll" }
  if (is("g")) return shift ? { kind: "ungroup" } : { kind: "group" }
  if (is("l") && shift) return { kind: "lock" }
  if (e.key === "]" || e.code === "BracketRight") return { kind: "forward" }
  if (e.key === "[" || e.code === "BracketLeft") return { kind: "backward" }
  return null
}

export type GridCommand =
  | { kind: "focus"; delta: number; extend: boolean }
  | { kind: "move"; delta: number }
  | { kind: "open" }
  | { kind: "toggle" }
  | { kind: "delete" }
  | { kind: "duplicate" }
  | { kind: "selectAll" }
  | { kind: "escape" }

/**
 * Keys for the slide grid. Arrows move focus (Shift extends the selection),
 * Ctrl with arrows moves the selected slides, Enter opens a slide, Space
 * toggles it in the selection.
 */
export function gridCommand(e: KeyLike, columns: number): GridCommand | null {
  const mod = !!(e.ctrlKey || e.metaKey)
  const step =
    e.key === "ArrowLeft"
      ? -1
      : e.key === "ArrowRight"
        ? 1
        : e.key === "ArrowUp"
          ? -columns
          : e.key === "ArrowDown"
            ? columns
            : 0
  if (step)
    return mod
      ? { kind: "move", delta: step }
      : { kind: "focus", delta: step, extend: !!e.shiftKey }
  if (e.key === "Enter") return { kind: "open" }
  if (e.key === " ") return { kind: "toggle" }
  if (e.key === "Delete" || e.key === "Backspace") return { kind: "delete" }
  if (e.key === "Escape") return { kind: "escape" }
  if (mod && (e.key.toLowerCase() === "d" || e.code === "KeyD")) return { kind: "duplicate" }
  if (mod && (e.key.toLowerCase() === "a" || e.code === "KeyA")) return { kind: "selectAll" }
  return null
}

/** Key hint text the way the hint row and menus show it. */
export const KEY = {
  copy: `${MOD}C`,
  paste: `${MOD}V`,
  duplicate: `${MOD}D`,
  delete: "Del",
  forward: `${MOD}]`,
  backward: `${MOD}[`,
  group: `${MOD}G`,
  ungroup: `${MOD}${SHIFT}G`,
  lock: `${MOD}${SHIFT}L`,
  undo: `${MOD}Z`,
  redo: `${MOD}${SHIFT}Z`,
  selectAll: `${MOD}A`,
  bold: `${MOD}B`,
  italic: `${MOD}I`,
  underline: `${MOD}U`,
  zoom: `${MOD.trim()} wheel`,
} as const
