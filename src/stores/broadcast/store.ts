import { create } from "zustand"
import { blank } from "./blank"
import { designer } from "./designer"
import { preview } from "./preview"
import { program } from "./program"
import { themeLibrary } from "./themes"
import type { BroadcastState } from "./state"

export const useBroadcastStore = create<BroadcastState>((...api) => ({
  ...themeLibrary(...api),
  ...preview(...api),
  ...program(...api),
  ...blank(...api),
  ...designer(...api),
}))
