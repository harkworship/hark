import { invoke } from "@tauri-apps/api/core"
import type { NdiOutputId } from "@/stores/ndi-store"

/*
 * NDI pieces the screen windows need. Kept free of stores so those windows
 * do not load zustand or the settings store.
 */

/** Stable NDI source ids per surface (the Rust session keys). */
export const NDI_OUTPUT_IDS: Record<NdiOutputId, string> = {
  audience: "hark-audience",
  stage: "hark-stage",
}

/**
 * Sent to every window when an NDI session starts or stops, so the capturing
 * windows re-check `get_ndi_status` and start or stop their capture loop. The
 * Rust `NdiRuntime` owns the state, so the event carries no payload.
 */
export const NDI_CONFIG_EVENT = "ndi-config-changed"

export interface NdiStatus {
  active: boolean
  width: number
  height: number
  fps: number
  /** The feed carries alpha, so the verse goes out without its background. */
  seeThrough: boolean
}

/** An output's session, or null when none is running. Rejects when it can't be read. */
export function getNdiStatus(outputId: string): Promise<NdiStatus | null> {
  return invoke<NdiStatus | null>("get_ndi_status", { outputId })
}

/**
 * The backend's error in words for the operator. A missing NDI library comes
 * back as a list of file paths, which says nothing to someone at the desk.
 */
export function ndiErrorText(error: string): string {
  return /(unable to locate|failed to load) NDI library/i.test(error)
    ? "Hark couldn't find NDI on this computer."
    : error
}
