/** An imported image or video in the Media library, or the sound background in the schedule. */
export interface MediaItem {
  id: string
  /** `sound` has no file, and is never in the library. */
  kind: "image" | "video" | "sound"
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
  /** Zoom, position, mirror and look on the output. Absent means as fitted. */
  frame?: MediaFrame
  /** When the item was imported (epoch ms). The library sorts by it. */
  addedAt?: number
  /** Pause playback (video only). Transient, never saved to the library. */
  paused?: boolean
  /**
   * Bumped to ask the live output to restart the video from the start.
   * Transient and never persisted.
   */
  restartToken?: number
  /** Bumped to request a seek to `seekTime`. Transient and never persisted. */
  seekToken?: number
  /** Target time (seconds) for the pending `seekToken`. Transient. */
  seekTime?: number
  /**
   * Blank held the clip after it had ended, so it comes back paused on its last
   * frame and its end behavior doesn't run again. The next seek or restart, or
   * turning Loop on, drops it. Transient.
   */
  ended?: boolean
}

/** How the picture is framed on the output, on top of the fit. Saved with the item. */
export interface MediaFrame {
  /** 1 shows the picture as fitted, up to MAX_ZOOM. */
  zoom: number
  /**
   * Where the picture sits, 0 to 1 on each axis, 0.5 being the middle. A
   * zoomed picture shows this part of itself, so 0 shows the left edge.
   */
  x: number
  y: number
  /** Mirror left to right. */
  flip: boolean
  /** -100 to 100, 0 is as shot. */
  brightness: number
  contrast: number
}

/** CSS `object-fit` value for a media fit mode. */
export function objectFitOf(fit: MediaItem["fit"]): "cover" | "contain" | "fill" {
  return fit === "stretch" ? "fill" : fit
}

/** What the Rust `import_media` command returns per file. The frontend adds id and src. */
export interface ImportedMediaFile {
  kind: "image" | "video"
  path: string
  name: string
}
