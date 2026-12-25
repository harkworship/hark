import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import { invoke } from "@tauri-apps/api/core"
import "../index.css"
import "./scenes.css"
import { loadArt } from "./round"
import { SetupWindow, type About } from "./setup"

const root = createRoot(document.getElementById("root")!)
void Promise.all([invoke<About>("setup_about"), loadArt()]).then(([about]) => {
  flushSync(() => root.render(<SetupWindow about={about} />))
  void invoke("setup_show")
})
