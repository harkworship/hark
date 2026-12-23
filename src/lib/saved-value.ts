/**
 * How one saved value is read back from disk. A value the setting can't have
 * reads as undefined, and the caller keeps its default.
 */
export const text = (v: unknown) => (typeof v === "string" ? v : undefined)
export const flag = (v: unknown) => (typeof v === "boolean" ? v : undefined)
export const number = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined)
export const oneOf =
  <T extends string>(...choices: T[]) =>
  (v: unknown) =>
    choices.find((c) => c === v)
