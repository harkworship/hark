import { makeHands, type Hands } from "./hands"

/** One of Hark's windows, run from outside through its web view's inspector. */
export interface HarkWindow {
  /** Runs a function inside the page. It sees only what it is handed. */
  run: <T, A = undefined>(work: (hands: Hands, given: A) => T, given?: A) => Promise<Awaited<T>>
  /** A picture of the page as a data URL, for when something went wrong. */
  picture: () => Promise<string>
  /** Errors the page has logged since it opened. */
  errors: string[]
  close: () => void
}

/** The page each window opens, which is how the inspector's list names them. */
const PAGES = { main: "/", room: "/output.html", stage: "/stage.html" }
export type WindowName = keyof typeof PAGES

interface Reply {
  id?: number
  method?: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each method sends its own shape
  params?: any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- and gets its own answer back
  result?: any
  error?: { message: string }
}

const pathOf = (address: string) => {
  const { pathname } = new URL(address)
  return pathname === "" || pathname === "/index.html" ? "/" : pathname
}

/** Where a window's inspector listens, or null while the window isn't there yet. */
async function socketFor(port: number, name: WindowName): Promise<string | null> {
  const base = `127.0.0.1:${String(port)}`
  if (process.platform === "win32") {
    const list = (await (await fetch(`http://${base}/json/list`)).json()) as {
      type: string
      url: string
      webSocketDebuggerUrl: string
    }[]
    const page = list.find((one) => one.type === "page" && pathOf(one.url) === PAGES[name])
    return page?.webSocketDebuggerUrl ?? null
  }
  // WebKit lists its pages as a web page of its own, with no version for programs.
  const list = await (await fetch(`http://${base}/`)).text()
  const rows = list.matchAll(/class="targeturl">([^<]*)<.*?(\/socket\/\d+\/\d+\/\w+)/gs)
  for (const [, address, socket] of rows)
    if (pathOf(address!) === PAGES[name]) return `ws://${base}${socket!}`
  return null
}

export async function openWindow(port: number, name: WindowName): Promise<HarkWindow | null> {
  const address = await socketFor(port, name).catch(() => null)
  if (!address) return null
  const socket = new WebSocket(address)
  const chromium = process.platform === "win32"
  const waiting = new Map<number, (reply: Reply) => void>()
  const errors: string[] = []
  let last = 0
  // WebKit speaks to a page through a target, and makes a new one on a reload.
  let target: string | null = null
  let ready = () => {}
  const isReady = new Promise<void>((resolve) => (ready = resolve))

  const call = (method: string, params: object = {}) =>
    new Promise<Reply["result"]>((resolve, reject) => {
      const id = ++last
      const late = setTimeout(() => {
        waiting.delete(id)
        reject(new Error(`Hark's ${name} window stopped answering (${method})`))
      }, 15_000)
      waiting.set(id, (reply) => {
        clearTimeout(late)
        if (reply.error) reject(new Error(reply.error.message))
        else resolve(reply.result)
      })
      const message = JSON.stringify({ id, method, params })
      socket.send(
        chromium
          ? message
          : JSON.stringify({
              id: ++last,
              method: "Target.sendMessageToTarget",
              params: { targetId: target, message },
            }),
      )
    })

  const hear = (reply: Reply) => {
    if (reply.id !== undefined) {
      waiting.get(reply.id)?.(reply)
      waiting.delete(reply.id)
      return
    }
    const { method, params } = reply
    if (method === "Target.dispatchMessageFromTarget")
      hear(JSON.parse(params.message as string) as Reply)
    else if (method === "Target.targetCreated" && params.targetInfo.type === "page") {
      target = params.targetInfo.targetId as string
      ready()
      void call("Console.enable").catch(() => {})
    } else if (method === "Console.messageAdded" && params.message.level === "error")
      errors.push(params.message.text as string)
    else if (method === "Runtime.exceptionThrown")
      errors.push(
        (params.exceptionDetails.exception?.description ?? params.exceptionDetails.text) as string,
      )
    else if (method === "Runtime.consoleAPICalled" && params.type === "error")
      errors.push(
        (params.args as { value?: unknown; description?: string }[])
          .map((arg) => arg.description ?? String(arg.value))
          .join(" "),
      )
  }
  socket.onmessage = (message) => {
    hear(JSON.parse(String(message.data)) as Reply)
  }
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = () => {
      reject(new Error(`Hark's ${name} window refused the connection`))
    }
  })
  if (chromium) {
    ready()
    await call("Runtime.enable")
  }
  await isReady

  const window: HarkWindow = {
    errors,
    async run(work, given) {
      // A fault in the work is handed back as an answer. Left to throw, it would
      // show up in Hark as an error of Hark's own.
      const expression = `(async () => {
        try {
          return JSON.stringify({ gave: await (${work.toString()})((${makeHands.toString()})(), ${JSON.stringify(given ?? null)}) })
        } catch (error) {
          return JSON.stringify({ failed: String(error?.message ?? error) })
        }
      })()`
      let answer = await call("Runtime.evaluate", {
        expression,
        ...(chromium ? { awaitPromise: true, returnByValue: true } : {}),
      })
      if (!chromium && answer.result?.objectId)
        answer = await call("Runtime.awaitPromise", {
          promiseObjectId: answer.result.objectId as string,
          returnByValue: true,
        })
      const { gave, failed } = JSON.parse(answer.result.value as string) as {
        gave: never
        failed?: string
      }
      if (failed !== undefined) throw new Error(failed)
      return gave
    },
    async picture() {
      if (chromium)
        return `data:image/png;base64,${(await call("Page.captureScreenshot")).data as string}`
      const { width, height } = await window.run(() => ({ width: innerWidth, height: innerHeight }))
      return (
        await call("Page.snapshotRect", { x: 0, y: 0, width, height, coordinateSystem: "Viewport" })
      ).dataURL as string
    },
    close: () => {
      socket.close()
    },
  }
  return window
}
