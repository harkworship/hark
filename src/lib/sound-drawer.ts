/**
 * Draws the light of the sound background with WebGL. It is small and scaled
 * up, since soft light has no detail to lose, and that keeps an old laptop's
 * graphics free for the words.
 */
import { parseColour } from "@/lib/readability"
import type { SoundLevel, SoundLight, SoundLook } from "@/types/sound-background"

const WIDTH = 480
const HEIGHT = 270

/** One moment of the light. `colours` is red, green and blue, 0 to 1, for each of the four. */
export interface SoundMoment {
  look: SoundLook
  light: boolean
  colours: Float32Array
  level: SoundLevel
  /** How far the movement has got, in seconds. */
  time: number
}

export interface SoundDrawer {
  /** Fit the picture to the shape of the screen. The next draw fills it. */
  fit: (width: number, height: number) => void
  draw: (moment: SoundMoment) => void
}

const VERTEX = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}"

/** Each look adds one colour's light to `o`, from its number `k` and its loudness `v`. */
const LOOKS: Record<SoundLook, string> = {
  glow: `
    vec2 h=vec2(i==0||i==3?.14:.86,i<2?.80:.16);
    vec2 p=h+vec2(.13*sin(t*(.11+.03*k)+k*2.1),.12*cos(t*(.09+.04*k)+k*1.3));
    vec2 d=(u-p)*vec2(a,1.);
    float r=.62+.34*v;
    float f=max(0.,1.-dot(d,d)/(r*r));
    o+=c[i]*f*f*(.22+.75*v);`,
  waves: `
    float y=.36-.075*k+(.05+.15*v)*sin(u.x*(4.+k)+t*(.5+.13*k)+k)+.04*v*sin(u.x*11.-t*.9+k);
    float d=y-u.y;
    float f=d>0.?exp(-d*5.):exp(d*60.);
    o+=c[i]*f*(.10+.42*v);`,
  rays: `
    vec2 d=(u-vec2(.5,1.12))*vec2(a,1.);
    float g=atan(d.x,-d.y);
    float w=.5+.5*sin(g*(5.+2.*k)+t*(.13+.05*k)+k*1.9);
    w=w*w*w;
    float f=max(0.,1.-length(d)/(.9+.7*v));
    o+=c[i]*w*f*(.12+.6*v);`,
}

/**
 * The colours meet softly instead of burning out, and past a set brightness
 * they rise more and more slowly, so white words stay readable at the loudest
 * moment. A grain too fine to see hides the steps between dark shades.
 */
const fragment = (look: SoundLook) => `
precision mediump float;
uniform vec2 s;uniform highp float t;uniform vec3 e;uniform vec3 c[4];uniform float most;
float n(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}
void main(){
  highp vec2 u=gl_FragCoord.xy/s;
  float a=s.x/s.y;
  vec3 o=vec3(0.);
  float ev[4];ev[0]=e.x;ev[1]=e.y;ev[2]=e.z;ev[3]=e.y;
  for(int i=0;i<4;i++){
    float k=float(i);float v=ev[i];${LOOKS[look]}
  }
  o=most*(1.-exp(-1.25*o));
  float y=dot(o,vec3(.3,.6,.1));
  if(y>.3)o*=(.3+.2*(1.-exp((.3-y)/.2)))/y;
  float m=max(o.r,max(o.g,o.b));
  o+=(n(gl_FragCoord.xy)-.5)/255.;
  gl_FragColor=vec4(clamp(o,0.,m),m);
}`

function build(gl: WebGLRenderingContext, look: SoundLook) {
  const program = gl.createProgram()
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, fragment(look)],
  ] as const) {
    const shader = gl.createShader(type)
    if (!shader) return null
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.bindAttribLocation(program, 0, "a")
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    if (!gl.isContextLost()) console.error("[sound]", gl.getProgramInfoLog(program))
    return null
  }
  const at = (name: string) => gl.getUniformLocation(program, name)
  return { program, s: at("s"), t: at("t"), e: at("e"), c: at("c"), most: at("most") }
}

/** Null when this computer's graphics can't draw it. */
export function soundDrawer(canvas: HTMLCanvasElement): SoundDrawer | null {
  const gl = canvas.getContext("webgl", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "low-power",
  })
  if (!gl) return null
  canvas.width = WIDTH
  canvas.height = HEIGHT
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)

  const built = new Map<SoundLook, ReturnType<typeof build>>()
  const forLook = (look: SoundLook) => {
    if (!built.has(look)) built.set(look, build(gl, look))
    return built.get(look)
  }
  if (!forLook("glow") && !gl.isContextLost()) return null

  return {
    fit: (width, height) => {
      if (width <= 0 || height <= 0) return
      const tall = Math.round((WIDTH * height) / width)
      if (canvas.height !== tall) canvas.height = tall
    },
    draw: ({ look, light, colours, level, time }) => {
      const p = forLook(look)
      if (!p) return
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.useProgram(p.program)
      gl.uniform2f(p.s, canvas.width, canvas.height)
      gl.uniform1f(p.t, time)
      gl.uniform3f(p.e, level.low, level.mid, level.high)
      gl.uniform3fv(p.c, colours)
      gl.uniform1f(p.most, light ? 0.55 : 0.72)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
  }
}

export function colourParts(colours: string[]): Float32Array {
  return new Float32Array(colours.flatMap((c) => parseColour(c).map((v) => v / 255)))
}

/** A level as the light shows it, for how calm or lively the church wants it. */
export function withStrength(level: SoundLevel, strength: number): SoundLevel {
  const by = 0.4 + 0.9 * strength
  const part = (v: number) => Math.min(1, v * by)
  return { low: part(level.low), mid: part(level.mid), high: part(level.high) }
}

/** A singing church, frozen, for the pictures that stand for the movement. */
const FROZEN = { level: { low: 0.7, mid: 0.6, high: 0.5 }, time: 7 }

/** What a picture of the light shows. */
export function frozen(light: SoundLight): SoundMoment {
  return {
    look: light.look,
    light: light.light,
    colours: colourParts(light.colours),
    level: withStrength(FROZEN.level, light.strength),
    time: FROZEN.time,
  }
}

let stills: { canvas: HTMLCanvasElement; drawer: SoundDrawer | null } | null = null

/**
 * Paint a still of the light onto a plain canvas. All stills share one WebGL
 * canvas, since a webview allows only a few.
 */
export function paintStill(to: HTMLCanvasElement, light: SoundLight): void {
  if (!stills || stills.drawer === null) {
    const canvas = document.createElement("canvas")
    stills = { canvas, drawer: soundDrawer(canvas) }
    canvas.addEventListener("webglcontextlost", () => (stills = null))
  }
  const ctx = to.getContext("2d")
  if (!ctx || !stills.drawer) return
  to.width = WIDTH
  to.height = HEIGHT
  stills.drawer.draw(frozen(light))
  ctx.drawImage(stills.canvas, 0, 0)
}
