/**
 * What the windows send to Rust and listen for, read with the types TypeScript
 * gives each value. Names often go through a variable or a table, so the text
 * alone wouldn't show them.
 */
import { join } from "node:path"
import ts from "typescript"

const ROOT = join(__dirname, "../..").replaceAll("\\", "/")

/** The packages whose types carry a name or a value to Rust. The rest only slow this down. */
const FOLLOWED = /^(?:@\/|\.|zustand|@tauri-apps|react$)/

function read(): ts.Program {
  const config = ts.getParsedCommandLineOfConfigFile(
    `${ROOT}/tsconfig.app.json`,
    { types: [], lib: ["lib.es2022.d.ts", "lib.dom.d.ts"] },
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
  )!
  const { options } = config
  const host = ts.createCompilerHost(options)
  const cache = ts.createModuleResolutionCache(ROOT, (name) => name, options)
  host.resolveModuleNameLiterals = (names, from) =>
    names.map(({ text }) =>
      FOLLOWED.test(text)
        ? ts.resolveModuleName(text, from, options, host, cache)
        : { resolvedModule: undefined },
    )
  const speaks = (file: string) =>
    !/\.test\.tsx?$/.test(file) && /@tauri-apps\/api|engine\/tauri/.test(ts.sys.readFile(file)!)
  return ts.createProgram(config.fileNames.filter(speaks), options, host)
}

const program = read()
export const checker = program.getTypeChecker()

export interface Call {
  /** File and line. */
  at: string
  args: readonly ts.Expression[]
}

/** The function a name stands for, through its import. */
function functionOf(name: ts.Identifier): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(name)
  if (!symbol || !(symbol.flags & ts.SymbolFlags.Alias)) return symbol
  return checker.getAliasedSymbol(symbol)
}

/** Every call in the windows' code of the function by this name, or of this very function. */
export function callsOf(called: string | ts.Identifier): Call[] {
  const name = typeof called === "string" ? called : called.text
  const target = typeof called === "string" ? undefined : functionOf(called)
  const calls = (to: ts.Expression) =>
    ts.isIdentifier(to) && to.text === name && (!target || functionOf(to) === target)
  const out: Call[] = []
  for (const file of program.getSourceFiles()) {
    if (!file.fileName.startsWith(`${ROOT}/src/`)) continue
    const walk = (node: ts.Node) => {
      if (ts.isCallExpression(node) && calls(node.expression)) {
        const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1
        const at = `${file.fileName.slice(ROOT.length + 1)}:${line}`
        out.push({ at, args: node.arguments })
      }
      ts.forEachChild(node, walk)
    }
    walk(file)
  }
  return out
}

/** The types a value can have, without null and undefined. */
export function without(type: ts.Type): { types: ts.Type[]; empty: boolean } {
  const all = type.isUnion() ? type.types : [type]
  const types = all.filter((t) => !(t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)))
  return { types, empty: types.length < all.length }
}

export interface Names {
  at: string
  /** How the page writes it. */
  text: string
  /** The strings it can be, or null when its type is only `string`. */
  names: string[] | null
}

/**
 * The names a call gives in its argument `index`. Where a function passes its
 * own parameter on, as `on(event)` does to `listen`, they come from its callers.
 */
export function namesGiven({ at, args }: Call, index: number): Names[] {
  const value = args[index]!
  const text = value.getText()
  const { types } = without(checker.getTypeAtLocation(value))
  if (types.every((t) => t.isStringLiteral())) {
    return [{ at, text, names: types.map((t) => t.value) }]
  }
  const from = checker.getSymbolAtLocation(value)?.valueDeclaration
  if (from && ts.isParameter(from) && ts.isFunctionDeclaration(from.parent) && from.parent.name) {
    const place = from.parent.parameters.indexOf(from)
    return callsOf(from.parent.name).flatMap((call) => namesGiven(call, place))
  }
  return [{ at, text, names: null }]
}
