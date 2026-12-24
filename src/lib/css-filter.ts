/**
 * CSS filters worked out by hand, for a webview whose canvas has no `filter`.
 * WebKit draws Hark on macOS and Linux, and keeps it switched off there. The
 * sums are the ones in the Filter Effects spec, so a photo looks the same on
 * every computer.
 */

/** A step of a filter. Colours run from 0 to 255, and each step clamps them before the next. */
export type FilterStep =
  /** Each channel out is a row of the matrix over the red, green and blue in. */
  | { kind: "mix"; matrix: readonly number[] }
  /** The same sum on each channel by itself. */
  | { kind: "channel"; of: (c: number) => number }
  /** A Gaussian blur, by its standard deviation in px. */
  | { kind: "blur"; px: number }

const LUMA = [0.213, 0.715, 0.072]
const GREY = [0.2126, 0.7152, 0.0722]
const SEPIA = [0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131]

/** Red, green and blue left as they are for `keep` of the way, and through `full` for the rest. */
function blend(full: readonly number[], keep: number): number[] {
  return full.map((v, i) => v * (1 - keep) + (i % 4 === 0 ? keep : 0))
}

function hueRotate(degrees: number): number[] {
  const c = Math.cos((degrees * Math.PI) / 180)
  const s = Math.sin((degrees * Math.PI) / 180)
  // prettier-ignore
  const turn = [
    -0.213, -0.715,  0.928,
     0.143,  0.140, -0.283,
    -0.787,  0.715,  0.072,
  ]
  return blend([...LUMA, ...LUMA, ...LUMA], c).map((v, i) => v + s * turn[i]!)
}

const mix = (matrix: number[]): FilterStep => ({ kind: "mix", matrix })

const STEPS: Record<string, (n: number) => FilterStep> = {
  grayscale: (n) => mix(blend([...GREY, ...GREY, ...GREY], 1 - Math.min(1, n))),
  sepia: (n) => mix(blend(SEPIA, 1 - Math.min(1, n))),
  saturate: (n) => mix(blend([...LUMA, ...LUMA, ...LUMA], n)),
  "hue-rotate": (n) => mix(hueRotate(n)),
  brightness: (n) => ({ kind: "channel", of: (c) => c * n }),
  contrast: (n) => ({ kind: "channel", of: (c) => (c - 127.5) * n + 127.5 }),
  blur: (n) => ({ kind: "blur", px: n }),
}

/** The steps of a CSS filter, in order. Null when it has one Hark can't work out. */
export function filterSteps(css: string): FilterStep[] | null {
  const steps: FilterStep[] = []
  const rest = css.replace(/([a-z-]+)\(\s*(-?[\d.]+)(%|deg|px)?\s*\)/g, (all, name, n, unit) => {
    const step = STEPS[name as string]
    if (!step) return all as string
    steps.push(step(Number(n) / (unit === "%" ? 100 : 1)))
    return ""
  })
  return rest.trim() && rest.trim() !== "none" ? null : steps
}

const clamp = (c: number) => Math.min(255, Math.max(0, c))

/** Put RGBA pixels, not premultiplied, through one step after another. */
export function filterPixels(
  px: Uint8ClampedArray,
  width: number,
  height: number,
  steps: readonly FilterStep[],
): void {
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!
    if (step.kind === "blur") blurPixels(px, width, height, step.px)
    else if (step.kind === "mix") mixChannels(px, step.matrix)
    else {
      // Channel steps in a row become one table, which costs one look per channel.
      const run = [step.of]
      for (let next = steps[i + 1]; next?.kind === "channel"; next = steps[++i + 1]) {
        run.push(next.of)
      }
      const table = Uint8ClampedArray.from({ length: 256 }, (_, c) =>
        run.reduce((v, of) => clamp(of(v)), c),
      )
      for (let p = 0; p < px.length; p += 4) {
        px[p] = table[px[p]!]!
        px[p + 1] = table[px[p + 1]!]!
        px[p + 2] = table[px[p + 2]!]!
      }
    }
  }
}

/**
 * The sums come from tables of whole numbers, 65536 to the unit. WebKit takes
 * about four times as long to turn a fraction back into a colour.
 */
function mixChannels(px: Uint8ClampedArray, matrix: readonly number[]): void {
  const times = (at: number) =>
    Int32Array.from({ length: 256 }, (_, c) => Math.round(c * matrix[at]! * 65536))
  const [rr, rg, rb] = [times(0), times(1), times(2)]
  const [gr, gg, gb] = [times(3), times(4), times(5)]
  const [br, bg, bb] = [times(6), times(7), times(8)]
  for (let p = 0; p < px.length; p += 4) {
    const r = px[p]!
    const g = px[p + 1]!
    const b = px[p + 2]!
    px[p] = (rr[r]! + rg[g]! + rb[b]! + 32768) >> 16
    px[p + 1] = (gr[r]! + gg[g]! + gb[b]! + 32768) >> 16
    px[p + 2] = (br[r]! + bg[g]! + bb[b]! + 32768) >> 16
  }
}

/** Three box blurs, which the spec allows in place of a Gaussian. Outside the pixels is clear. */
function blurPixels(px: Uint8ClampedArray, width: number, height: number, sigma: number): void {
  const d = Math.floor(sigma * 3 * (Math.sqrt(2 * Math.PI) / 4) + 0.5)
  if (d < 2) return
  premultiply(px)
  // An even box can't sit on a pixel, so the first leans left and the second right.
  const half = Math.floor(d / 2)
  const boxes =
    d % 2
      ? [half, half, half].map((n) => [n, n])
      : [
          [half, half - 1],
          [half - 1, half],
          [half, half],
        ]
  const spare = new Uint8ClampedArray(px.length)
  for (const [before, after] of boxes as [number, number][]) {
    blurAcross(px, spare, width, height, before, after)
    blurDown(spare, px, width, height, before, after)
  }
  unpremultiply(px)
}

/** Average each pixel with `before` to its left and `after` to its right. */
function blurAcross(
  from: Uint8ClampedArray,
  to: Uint8ClampedArray,
  width: number,
  height: number,
  before: number,
  after: number,
): void {
  const share = 1 / (before + after + 1)
  const row = width * 4
  for (let start = 0; start < row * height; start += row) {
    const end = start + row
    let r = 0
    let g = 0
    let b = 0
    let a = 0
    for (let p = start; p < Math.min(end, start + after * 4); p += 4) {
      r += from[p]!
      g += from[p + 1]!
      b += from[p + 2]!
      a += from[p + 3]!
    }
    for (let p = start; p < end; p += 4) {
      const come = p + after * 4
      if (come < end) {
        r += from[come]!
        g += from[come + 1]!
        b += from[come + 2]!
        a += from[come + 3]!
      }
      const go = p - (before + 1) * 4
      if (go >= start) {
        r -= from[go]!
        g -= from[go + 1]!
        b -= from[go + 2]!
        a -= from[go + 3]!
      }
      to[p] = r * share
      to[p + 1] = g * share
      to[p + 2] = b * share
      to[p + 3] = a * share
    }
  }
}

/** The same with the pixels above and below. It goes a row at a time, since a column at a time is slow. */
function blurDown(
  from: Uint8ClampedArray,
  to: Uint8ClampedArray,
  width: number,
  height: number,
  before: number,
  after: number,
): void {
  const share = 1 / (before + after + 1)
  const row = width * 4
  const sums = new Int32Array(row)
  const clear = new Uint8ClampedArray(row)
  const line = (y: number) => (y >= 0 && y < height ? from.subarray(y * row, (y + 1) * row) : clear)
  for (let y = 0; y < after; y++) line(y).forEach((c, i) => (sums[i]! += c))
  for (let y = 0; y < height; y++) {
    const come = line(y + after)
    const go = line(y - before - 1)
    for (let i = 0; i < row; i++) {
      sums[i]! += come[i]! - go[i]!
      to[y * row + i] = sums[i]! * share
    }
  }
}

/** A clear pixel must not lend its colour to the ones beside it. */
function premultiply(px: Uint8ClampedArray): void {
  for (let p = 0; p < px.length; p += 4) {
    const a = px[p + 3]!
    if (a === 255) continue
    for (let c = p; c < p + 3; c++) px[c] = (px[c]! * a) / 255
  }
}

function unpremultiply(px: Uint8ClampedArray): void {
  for (let p = 0; p < px.length; p += 4) {
    const a = px[p + 3]!
    if (a === 255 || a === 0) continue
    for (let c = p; c < p + 3; c++) px[c] = (px[c]! * 255) / a
  }
}
