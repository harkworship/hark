import { KeyPrompts } from "@/components/key-prompts"
import { Dashboard } from "@/components/layout/dashboard"
import { SlidesStudio } from "@/components/lazy"
import { AlertWindow } from "@/components/broadcast/windows"
import { Overlay } from "@/components/overlay"
import { BiblePicker } from "@/components/search/bible-picker"
import { Finder } from "@/components/search/finder"
import { LibraryWindow } from "@/components/search/library-window"
import { ShortcutsOverlay } from "@/components/shortcuts-overlay"
import { library, useLibrary } from "@/search/library"
import { search, useSearch } from "@/search/store"
import { useUiStore } from "@/stores/ui-store"

const useFinderOpen = () => useSearch((s) => s.open === "finder")
const usePickerOpen = () => useSearch((s) => s.open === "picker")
const useLibraryOpen = () => useLibrary().open
const useHelpOpen = () => useUiStore((s) => s.helpOpen)
const useKeyPromptOpen = () => useUiStore((s) => s.keyPrompt !== null)

export function App() {
  return (
    <>
      <Dashboard />
      <SlidesStudio />
      <Overlay
        name="Search"
        useOpen={useFinderOpen}
        close={search.close}
        onCloseAutoFocus={search.returnFocus}
      >
        <Finder />
      </Overlay>
      <Overlay
        name="Bible picker"
        useOpen={usePickerOpen}
        close={search.close}
        onCloseAutoFocus={search.returnFocus}
      >
        <BiblePicker />
      </Overlay>
      <AlertWindow />
      <Overlay name="Library" useOpen={useLibraryOpen} close={library.close}>
        <LibraryWindow />
      </Overlay>
      <Overlay
        name="Shortcuts list"
        useOpen={useHelpOpen}
        close={() => useUiStore.getState().setHelpOpen(false)}
      >
        <ShortcutsOverlay />
      </Overlay>
      <Overlay
        name="API key prompt"
        useOpen={useKeyPromptOpen}
        close={() => useUiStore.getState().setKeyPrompt(null)}
      >
        <KeyPrompts />
      </Overlay>
    </>
  )
}

export default App
