import { create } from "zustand"
import type { DeviceInfo, AudioLevel } from "@/types"

interface AudioState {
  devices: DeviceInfo[]
  /** The mic list has been read at least once, so an empty one means no mics. */
  listed: boolean
  selectedDeviceId: string | null
  isCapturing: boolean
  gain: number
  level: AudioLevel
  sourceLost: boolean

  setDevices: (devices: DeviceInfo[]) => void
  selectDevice: (id: string | null) => void
  setCapturing: (capturing: boolean) => void
  setGain: (gain: number) => void
  setLevel: (level: AudioLevel) => void
  setSourceLost: (lost: boolean) => void
}

export const useAudioStore = create<AudioState>((set) => ({
  devices: [],
  listed: false,
  selectedDeviceId: null,
  isCapturing: false,
  gain: 1.0,
  level: { rms: 0, peak: 0 },
  sourceLost: false,

  setDevices: (devices) => set({ devices, listed: true }),
  selectDevice: (selectedDeviceId) => set({ selectedDeviceId }),
  setCapturing: (isCapturing) => set({ isCapturing }),
  setGain: (gain) => set({ gain }),
  setLevel: (level) => set({ level }),
  setSourceLost: (sourceLost) => set({ sourceLost }),
}))
