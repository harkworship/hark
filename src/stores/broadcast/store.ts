import { create } from "zustand"
import { cover } from "./cover"
import { designer } from "./designer"
import { preview } from "./preview"
import { program } from "./program"
import { themeLibrary } from "./themes"
import type { BroadcastState } from "./state"

export const useBroadcastStore = create<BroadcastState>((...api) => ({
  ...themeLibrary(...api),
  ...preview(...api),
  ...program(...api),
  ...cover(...api),
  ...designer(...api),
}))
