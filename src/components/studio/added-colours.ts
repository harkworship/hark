/**
 * Colours the operator adds to "Document colours". Every colour panel shows
 * them until the Studio opens something else. A colour that is used stays in
 * the list without this, because the panels read the document itself.
 */
import { create } from "zustand"

export const useAddedColours = create<{ colours: string[] }>(() => ({ colours: [] }))

export function addColour(colour: string): void {
  const { colours } = useAddedColours.getState()
  if (!colours.includes(colour)) useAddedColours.setState({ colours: [...colours, colour] })
}

export const forgetAddedColours = () => useAddedColours.setState({ colours: [] })
