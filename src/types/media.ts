/** An imported image or video in the Media library. */
export interface MediaItem {
  id: string
  kind: "image" | "video"
  /** Asset-protocol URL for display in the webview (derived from `path`). */
  src: string
  /** Absolute path of the file copied into the app's media folder. */
  path: string
  /** Display name (original file stem). */
  name: string
  /** How the media fills the frame on the live output. */
  fit: "cover" | "contain" | "stretch"
  /** Loop playback (video only). */
  loop: boolean
  /** Mute audio (video only). */
  mute: boolean
  /** Output audio volume 0–1 (video only). */
  volume?: number
  /** What to do when a non-looping video ends. Defaults to "hold". */
  onEnd?: "hold" | "next" | "black"
  /** Trim start (seconds, video only). Playback begins here. Default 0. */
  inPoint?: number
  /** Trim end (seconds, video only). Playback ends/loops here. Default = duration. */
  outPoint?: number
  /** When the item was imported (epoch ms) — used for sorting the library. */
  addedAt?: number
  /** Pause playback (video only). Transient — not persisted to the library. */
  paused?: boolean
  /**
   * Bumped to ask the live output to seek the video back to the start. Transient
   * — not persisted; the output watches it to restart playback.
   */
  restartToken?: number
  /** Bumped to request a seek to `seekTime`. Transient — not persisted. */
  seekToken?: number
  /** Target time (seconds) for the pending `seekToken`. Transient. */
  seekTime?: number
}

/** CSS `object-fit` value for a media fit mode. */
export function objectFitOf(fit: MediaItem["fit"]): "cover" | "contain" | "fill" {
  return fit === "stretch" ? "fill" : fit
}

/** What the Rust `import_media` command returns per file (FE adds id + src). */
export interface ImportedMediaFile {
  kind: "image" | "video"
  path: string
  name: string
}
