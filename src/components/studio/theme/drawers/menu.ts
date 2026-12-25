/** Tells the studio a menu is open, so a key press goes to the menu. */
import { themeUi } from "../studio-ui"

export const menuOpen = (o: boolean) => themeUi.set({ menuOpen: o })
