<script setup lang="ts">
// Day 29: Raster — one moment of ECMWF's forecast for the whole world, two fields at a time, as
// one color per pixel (a bivariate map): temperature and precipitation (rain or snow), wind and
// waves, water vapour and CAPE, ... Each field comes as its rank by area (so any pair fills the
// square of colors evenly), and the GPU colors each pixel from the two. Pick a pair, or any two;
// smooth or in classes; three palettes. Point at the globe to read both there; point at the
// legend to light up the places with that mix.
// Data: scripts/day29/fetch_forecast.py
import ThreeView, { Color, geodeticToVector3, getWGS84SemiMajorAxis, vector3ToGeodetic } from '@navaramap/three'
import { DefaultPlugin, type DefaultDescriptions } from '@navaramap/three-default-plugin'
import { Ray, Sphere, Vector3 } from 'three'
import { BivariateGlobeMeshDesc, TABLE_SIZE, type BivariateGlobeConfig } from './lib/BivariateGlobeMeshDesc'
import { BorderLinesMeshDesc, type BorderLinesConfig } from './lib/BorderLinesMeshDesc'
import { bivariateTable, type Ramps } from './lib/bivariatePalette'
import { LimbGlowMeshDesc, type LimbGlowConfig } from './lib/LimbGlowMeshDesc'
import { StarfieldMeshDesc, type StarfieldConfig } from './lib/StarfieldMeshDesc'

const dataBase = `${useRuntimeConfig().app.baseURL}data/day29`

type Field = { key: string; label: string; unit: string; decimals: number; nothing: boolean; values: number[] }
type Forecast = { run: string; step: number; valid: string; width: number; height: number; none: number; fields: Field[] }

const NIGHT = '#03060f'
const START = { lng: 10, lat: 22, height: 0, distance: 15_000_000, heading: 0, pitch: -90, roll: 0 }
// The globe turns on its own at this many °/s (the camera goes west to east over it), but holds
// still while it's being moved and for this many seconds after
const SPIN = 3
const IDLE_S = 6
// The pairs worth a look first (across, up)
const PRESETS = [
  { name: 'Rain or snow', x: 'temperature', y: 'precipitation' },
  { name: 'Wind and sea', x: 'wind', y: 'waves' },
  { name: 'Storm fuel', x: 'vapour', y: 'cape' },
  { name: 'Muggy or dry', x: 'temperature', y: 'humidity' },
  { name: 'Lows and gales', x: 'pressure', y: 'wind' },
  { name: 'Clouds and sun', x: 'cloud', y: 'sunlight' },
  { name: 'Snow on the ground', x: 'temperature', y: 'snow' },
]
// The two ramps' far ends (bivariatePalette.ts), alike in lightness, some 100° apart in hue.
// Overprinted on paper: process cyan and magenta (to blue), gold and cyan (to green), then Joshua
// Stevens' bivariate palettes, quieter. Glowing from the dark (for the night sky round the
// globe): cyan and magenta (to pale pink), gold and magenta (to peach), green and blue (to sky)
const CYAN: [number, number, number] = [0, 0.68, 0.94]
const MAGENTA: [number, number, number] = [0.93, 0, 0.55]
const PALETTES: Record<string, Ramps> = {
  cyanMagenta: { x: CYAN, y: MAGENTA },
  goldCyan: { x: [0.9, 0.68, 0], y: CYAN },
  tealPink: { x: [0.353, 0.784, 0.784], y: [0.745, 0.392, 0.675] },
  greenBlue: { x: [0.451, 0.682, 0.502], y: [0.424, 0.514, 0.71] },
  redBlue: { x: [0.784, 0.353, 0.353], y: [0.392, 0.675, 0.745] },
  glowCyanMagenta: { x: [0, 0.6, 0.95], y: [0.95, 0.15, 0.6], glow: true },
  glowGoldMagenta: { x: [0.8, 0.6, 0], y: [0.95, 0.15, 0.6], glow: true },
  glowGreenBlue: { x: [0.15, 0.72, 0.2], y: [0.35, 0.4, 1], glow: true },
}
const tables = Object.fromEntries(Object.entries(PALETTES).map(([k, c]) => [k, bivariateTable(c, TABLE_SIZE)]))
// The table's color at (x, y), 0 - 1 each, bilinear (as the GPU reads it)
const colorAt = (key: string, x: number, y: number) => {
  const t = tables[key]!
  const fx = x * (TABLE_SIZE - 1)
  const fy = y * (TABLE_SIZE - 1)
  const i = Math.min(Math.floor(fx), TABLE_SIZE - 2)
  const j = Math.min(Math.floor(fy), TABLE_SIZE - 2)
  const u = fx - i
  const v = fy - j
  return [0, 1, 2].map((c) => {
    const at = (ii: number, jj: number) => t[(jj * TABLE_SIZE + ii) * 4 + c]!
    return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v
  })
}
const CLASSES = [3, 4, 0]

const container = ref<HTMLDivElement>()
const legend = ref<HTMLCanvasElement>()
const loading = ref(true)
const meta = ref<Forecast>()
const xKey = ref('temperature')
const yKey = ref('precipitation')
const classes = ref(3)
const palette = ref('cyanMagenta')
const spinning = ref(true)
// What's under the pointer: both ranks (0 - 254, 255 none)
const under = ref<[number, number] | null>(null)
let view: ThreeView<DefaultDescriptions> | undefined

const fieldOf = (key: string) => meta.value?.fields.find((f) => f.key === key)
const xField = computed(() => fieldOf(xKey.value))
const yField = computed(() => fieldOf(yKey.value))
const preset = computed(() => PRESETS.find((p) => p.x === xKey.value && p.y === yKey.value)?.name)

const format = (f: Field, rank: number) => {
  if (rank === meta.value?.none) return '—'
  const v = f.values[rank]!
  return `${v.toFixed(f.decimals)} ${f.unit}`
}
// The legend's ticks: the class breaks, or the least, the median and the most (as shares 0 - 1)
const ticks = (f: Field | undefined) => {
  if (!f) return []
  const n = classes.value
  const at = n > 0 ? Array.from({ length: n - 1 }, (_, k) => (k + 1) / n) : [0, 0.5, 1]
  return at.map((t) => ({ t, text: `${f.values[Math.round(t * 254)]!.toFixed(f.decimals)}` }))
}
const xTicks = computed(() => ticks(xField.value))
const yTicks = computed(() => ticks(yField.value))
const readout = computed(() => {
  if (!under.value || !xField.value || !yField.value) return ''
  return `${xField.value.label} ${format(xField.value, under.value[0])} · ${yField.value.label} ${format(yField.value, under.value[1])}`
})
// "28 Nov 2026 12:00 UTC"
const when = computed(() => {
  if (!meta.value) return ''
  const d = new Date(meta.value.valid)
  const month = d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })
  return `${d.getUTCDate()} ${month} ${d.getUTCFullYear()} ${String(d.getUTCHours()).padStart(2, '0')}:00 UTC`
})
const runLabel = computed(() => (meta.value ? `${meta.value.run.slice(11, 13)}z +${meta.value.step} h` : ''))

// A field's ranks, a byte a cell, north first (as in the files)
const ranks = new Map<string, Promise<Uint8Array>>()
function loadRanks(key: string): Promise<Uint8Array> {
  let p = ranks.get(key)
  if (!p) {
    p = (async () => {
      const blob = await fetch(`${dataBase}/${key}.webp`).then((r) => r.blob())
      // (no color management: the bytes are ranks)
      const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      ctx.drawImage(bitmap, 0, 0)
      bitmap.close()
      const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      const out = new Uint8Array(canvas.width * canvas.height)
      for (let i = 0; i < out.length; i++) out[i] = px[i * 4]!
      return out
    })()
    ranks.set(key, p)
  }
  return p
}

function drawLegend() {
  const canvas = legend.value
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) return
  const size = Math.round(canvas.clientWidth * devicePixelRatio)
  canvas.width = canvas.height = size
  const img = ctx.createImageData(size, size)
  const n = classes.value
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let x = (i + 0.5) / size
      let y = 1 - (j + 0.5) / size
      if (n > 0) {
        x = Math.min(Math.floor(x * n), n - 1) / (n - 1)
        y = Math.min(Math.floor(y * n), n - 1) / (n - 1)
      }
      const c = colorAt(palette.value, x, y)
      img.data.set([c[0]!, c[1]!, c[2]!, 255], (j * size + i) * 4)
    }
  }
  ctx.putImageData(img, 0, 0)
  // Where the pointer is on the globe
  if (under.value && under.value[0] !== 255 && under.value[1] !== 255) {
    const [rx, ry] = under.value
    ctx.lineWidth = 2 * devicePixelRatio
    ctx.strokeStyle = '#111'
    ctx.beginPath()
    ctx.arc((rx / 254) * size, (1 - ry / 254) * size, 5 * devicePixelRatio, 0, Math.PI * 2)
    ctx.stroke()
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 1 * devicePixelRatio
    ctx.stroke()
  }
}

onMounted(async () => {
  const forecast = (await fetch(`${dataBase}/forecast.json`).then((r) => r.json())) as Forecast
  const query = useRoute().query
  const known = (k: unknown) => typeof k === 'string' && forecast.fields.some((f) => f.key === k)
  if (known(query.x)) xKey.value = query.x as string
  if (known(query.y)) yKey.value = query.y as string
  if (CLASSES.includes(Number(query.classes))) classes.value = Number(query.classes)
  if (typeof query.palette === 'string' && query.palette in PALETTES) palette.value = query.palette
  const lsm = await loadRanks('lsm')
  if (!container.value) return
  meta.value = forecast
  const { width: w, height: h } = forecast

  const v = new ThreeView<DefaultDescriptions>({
    container: container.value,
    backgroundColor: new Color().setStyle(NIGHT),
    animation: true,
    pixelRatio: mapPixelRatio(),
  })
  view = v
  v.addPlugin(new DefaultPlugin())
  await v.init()
  if (view !== v) return
  v.registerMesh('limbGlow', LimbGlowMeshDesc)
  v.registerMesh('starfield', StarfieldMeshDesc)
  v.registerMesh('bivariateGlobe', BivariateGlobeMeshDesc)
  v.registerMesh('borderLines', BorderLinesMeshDesc)
  v.globe.color = new Color().setStyle(NIGHT)
  // ?view=lng,lat,distance(km) looks straight down there instead
  const view0 = String(query.view ?? '').split(',').map(Number)
  v.setCamera(view0.length === 3 && view0.every(Number.isFinite) ? { ...START, lng: view0[0]!, lat: view0[1]!, distance: view0[2]! * 1000 } : START)
  const starfield: StarfieldConfig = { starfield: {} }
  v.addMesh<StarfieldMeshDesc>(starfield)
  const limbGlow: LimbGlowConfig = { limbGlow: { color: new Color().setStyle('#9fb4ff'), intensity: 0.5, scaleHeight: 80_000 } }
  v.addMesh<LimbGlowMeshDesc>(limbGlow)
  const globeConfig: BivariateGlobeConfig = { bivariateGlobe: { width: w, height: h } }
  const globe = v.addMesh<BivariateGlobeMeshDesc>(globeConfig).ref
  globe.setCoasts(lsm)
  // The coasts and the countries' borders as fine lines a little above the shell (it floats 1 km
  // up), dark on paper, pale in the dark: the coasts simplified and smoothed (make_lines.py), the
  // borders finer and fainter, so the land reads as land
  type Lines = { features: { geometry: { coordinates: [number, number][][] } }[] }
  for (const [name, width, opacity] of [
    ['coastline', 4, 0.55],
    ['borders', 1.2, 0.35],
  ] as const) {
    void fetch(`${dataBase}/${name}.geojson`)
      .then((r) => r.json() as Promise<Lines>)
      .then((geo) => {
        if (view !== v) return
        const config: BorderLinesConfig = { borderLines: { lines: geo.features.flatMap((f) => f.geometry.coordinates), height: 1_500, width } }
        const lines = v.addMesh<BorderLinesMeshDesc>(config).ref
        watch(palette, (key) => lines.setStyle(PALETTES[key]!.glow ? [0.8, 0.82, 0.88] : [0.1, 0.11, 0.14], opacity), { immediate: true })
      })
  }

  // The pair on the GPU: both ranks, the mask, and where both have a value. Cells without one
  // take a neighbour's ranks (two cells in), so the coasts don't blend in the "none"
  let current: [Uint8Array, Uint8Array] | undefined
  let asked = 0
  const show = async () => {
    const ticket = ++asked
    const [xs, ys] = await Promise.all([loadRanks(xKey.value), loadRanks(yKey.value)])
    if (ticket !== asked || !globe.texels) return
    current = [xs, ys]
    const t = globe.texels
    for (let i = 0; i < w * h; i++) {
      const some = xs[i] !== forecast.none && ys[i] !== forecast.none
      t[i * 4] = xs[i]!
      t[i * 4 + 1] = ys[i]!
      t[i * 4 + 2] = lsm[i]!
      t[i * 4 + 3] = some ? 255 : 0
    }
    for (const c of [0, 1]) {
      for (let pass = 0; pass < 2; pass++) {
        const from = t.slice()
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const i = y * w + x
            if (from[i * 4 + c] !== forecast.none) continue
            for (const j of [y * w + ((x + 1) % w), y * w + ((x + w - 1) % w), Math.max(y - 1, 0) * w + x, Math.min(y + 1, h - 1) * w + x]) {
              if (from[j * 4 + c] !== forecast.none) {
                t[i * 4 + c] = from[j * 4 + c]!
                break
              }
            }
          }
        }
      }
    }
    globe.refresh()
  }
  watch([xKey, yKey], show)
  await show()
  watch(
    [classes, palette],
    () => {
      globe.setLook(classes.value, tables[palette.value]!, PALETTES[palette.value]!.glow)
      nextTick(drawLegend)
    },
    { immediate: true },
  )
  watch(under, drawLegend)

  // Pointing at the globe reads both there
  // Turning on its own, unless just moved by hand
  if (query.spin === '0') spinning.value = false
  let idleFrom = 0
  const touched = () => (idleFrom = performance.now() + IDLE_S * 1000)
  container.value.addEventListener('pointerdown', touched)
  container.value.addEventListener('wheel', touched, { passive: true })
  const pole = geodeticToVector3({ lng: 0, lat: 90, height: 0 }).normalize()
  let heading = START.heading
  let lastTime = performance.now()
  v.on('preUpdate', () => {
    const now = performance.now()
    const dt = Math.min(0.1, (now - lastTime) / 1000)
    lastTime = now
    if (!spinning.value || now <= idleFrom) return
    // The point at the middle of the screen, and the camera from it (how far, which way, how high
    // an angle, in its own east, north, up): the point moved east, the camera put back the same
    // way from it, so any tilt or zoom by hand is kept
    // (where the camera is, from Navara: its three.js camera's own position isn't ECEF)
    const { x, y, z } = v.camera.positionECEF
    const origin = new Vector3(x, y, z)
    v.camera.raw.updateMatrixWorld()
    const ray = new Ray(origin, v.camera.raw.getWorldDirection(new Vector3()))
    const hit = ray.intersectSphere(new Sphere(new Vector3(), getWGS84SemiMajorAxis()), new Vector3())
    if (!hit) return
    const { lng, lat } = vector3ToGeodetic(hit)
    const from = geodeticToVector3({ lng, lat, height: 0 })
    const up = geodeticToVector3({ lng, lat, height: 1 }).sub(from).normalize()
    const east = new Vector3().crossVectors(pole, up).normalize()
    const north = new Vector3().crossVectors(up, east)
    const rel = origin.clone().sub(from)
    const distance = rel.length()
    // (straight above the point, which way it faces is lost in the rounding: kept as it was)
    const level = Math.hypot(rel.dot(east), rel.dot(north))
    if (level > distance * 1e-3) heading = ((Math.atan2(-rel.dot(east), -rel.dot(north)) * 180) / Math.PI + 360) % 360
    const pitch = (-Math.asin(Math.min(1, Math.max(-1, rel.dot(up) / distance))) * 180) / Math.PI
    v.setCamera({ lng: lng + SPIN * dt, lat, height: 0, distance, heading, pitch, roll: 0 })
  })

  v.on('pointermove', (e) => {
    if (!e.map || !current) {
      under.value = null
      return
    }
    const { lng, lat } = vector3ToGeodetic(new Vector3(e.map.x, e.map.y, e.map.z))
    const x = ((Math.round((lng + 180) / 0.25) % w) + w) % w
    const y = Math.min(h - 1, Math.max(0, Math.round((90 - lat) / 0.25)))
    under.value = [current[0][y * w + x]!, current[1][y * w + x]!]
  })
  container.value.addEventListener('pointerleave', () => (under.value = null))

  v.attribution?.add([
    { attributionHtml: 'Forecast: <a href="https://www.ecmwf.int/en/forecasts/datasets/open-data">ECMWF open data</a> (IFS), CC BY 4.0 · Borders: <a href="https://www.naturalearthdata.com/">Natural Earth</a>' },
  ])
  loading.value = false
  nextTick(drawLegend)

  // Pointing at the legend lights up the places with that mix
  const pickAt = (e: PointerEvent) => {
    const canvas = legend.value
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const x = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 0.999)
    const y = Math.min(Math.max(1 - (e.clientY - rect.top) / rect.height, 0), 0.999)
    const n = classes.value
    globe.pick(n > 0 ? [Math.floor(x * n), Math.floor(y * n)] : [x, y])
  }
  watch(legend, (canvas) => {
    if (!canvas) return
    canvas.addEventListener('pointermove', pickAt)
    canvas.addEventListener('pointerdown', pickAt)
    canvas.addEventListener('pointerleave', () => globe.pick(null))
  }, { immediate: true })
})

const choose = (p: (typeof PRESETS)[number]) => {
  xKey.value = p.x
  yKey.value = p.y
}
const swap = () => {
  ;[xKey.value, yKey.value] = [yKey.value, xKey.value]
}
const swatch = (key: string) => {
  const c = colorAt(key, 1, 1)
  const a = colorAt(key, 1, 0)
  const b = colorAt(key, 0, 1)
  const css = (c: number[]) => `rgb(${c.map(Math.round).join(',')})`
  return `linear-gradient(135deg, ${css(b)} 0 33%, ${css(c)} 33% 66%, ${css(a)} 66%)`
}

onBeforeUnmount(() => {
  view?.dispose()
  view = undefined
})
</script>

<template>
  <div class="map-canvas day29">
    <div ref="container" class="map-canvas" />
    <div v-if="!loading && meta" class="panel">
      <div class="presets">
        <button v-for="p in PRESETS" :key="p.name" type="button" :aria-pressed="preset === p.name" @click="choose(p)">
          {{ p.name }}
        </button>
      </div>
      <div class="pair">
        <select v-model="xKey" aria-label="Across">
          <option v-for="f in meta.fields" :key="f.key" :value="f.key">{{ f.label }}</option>
        </select>
        <button type="button" class="swap" aria-label="Swap" @click="swap">⇄</button>
        <select v-model="yKey" aria-label="Up">
          <option v-for="f in meta.fields" :key="f.key" :value="f.key">{{ f.label }}</option>
        </select>
      </div>
      <div class="legend">
        <span class="y-label">{{ yField?.label }} ({{ yField?.unit }}) →</span>
        <div class="square">
          <canvas ref="legend" />
          <span v-for="tk in yTicks" :key="`y${tk.t}`" class="tick y" :style="{ bottom: `${tk.t * 100}%` }">{{ tk.text }}</span>
          <span v-for="tk in xTicks" :key="`x${tk.t}`" class="tick x" :style="{ left: `${tk.t * 100}%` }">{{ tk.text }}</span>
        </div>
        <span class="x-label">{{ xField?.label }} ({{ xField?.unit }}) →</span>
      </div>
      <div class="look">
        <div class="seg" role="group" aria-label="Classes">
          <button v-for="n in CLASSES" :key="n" type="button" :aria-pressed="classes === n" @click="classes = n">
            {{ n ? `${n}×${n}` : 'smooth' }}
          </button>
        </div>
        <div class="seg" role="group" aria-label="Palette">
          <button
            v-for="(_, key) in PALETTES"
            :key="key"
            type="button"
            class="swatch"
            :aria-pressed="palette === key"
            :aria-label="key"
            :style="{ background: swatch(key) }"
            @click="palette = key"
          />
        </div>
      </div>
      <p class="readout">{{ readout || 'Point at the globe, or at the legend' }}</p>
      <div class="foot">
        <p class="when">ECMWF IFS · {{ when }} ({{ runLabel }})</p>
        <button type="button" class="spin" :aria-pressed="spinning" :aria-label="spinning ? 'Stop turning' : 'Turn the globe'" @click="spinning = !spinning">
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
            <path d="M16 10a6 6 0 1 1-1.8-4.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
            <path d="M15.5 2.5v3.6h-3.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>
    </div>
    <div v-if="loading" class="loading">Loading…</div>
  </div>
</template>

<style scoped>
.day29 {
  position: relative;
}

/* Matches the page's header panel */
.panel {
  position: absolute;
  left: 12px;
  bottom: 36px;
  z-index: 10;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 300px;
  padding: 10px 12px;
  font-size: 12px;
  color: var(--fg);
  background: rgba(15, 20, 25, 0.82);
  backdrop-filter: blur(6px);
  border: 1px solid var(--border);
  border-radius: 10px;
}

.panel button {
  font: inherit;
  color: var(--fg);
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid var(--border);
  border-radius: 7px;
  cursor: pointer;
}

.panel button:hover {
  color: var(--accent);
}

.panel button[aria-pressed='true'] {
  color: var(--bg);
  background: var(--accent);
  border-color: var(--accent);
}

.presets {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.presets button {
  padding: 3px 7px;
}

.pair {
  display: flex;
  align-items: center;
  gap: 6px;
}

.pair select {
  flex: 1;
  min-width: 0;
  padding: 4px;
  font: inherit;
  color: var(--fg);
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid var(--border);
  border-radius: 7px;
}

.pair .swap {
  width: 28px;
  height: 26px;
  padding: 0;
}

/* The square, its y label up the left, its x label under it, ticks along both */
.legend {
  display: grid;
  grid-template-columns: 18px 1fr;
  grid-template-rows: auto auto;
  gap: 4px 6px;
  padding: 2px 0 0 34px;
}

.square {
  position: relative;
  width: 150px;
  margin-bottom: 14px;
}

.square canvas {
  display: block;
  width: 150px;
  height: 150px;
  border-radius: 3px;
  cursor: crosshair;
  touch-action: none;
}

.y-label {
  writing-mode: vertical-rl;
  transform: rotate(180deg);
  justify-self: center;
  align-self: center;
  color: var(--fg-muted);
  margin-left: -34px;
}

.x-label {
  grid-column: 2;
  color: var(--fg-muted);
}

.tick {
  position: absolute;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--fg-muted);
  white-space: nowrap;
}

.tick.y {
  right: calc(100% + 4px);
  transform: translateY(50%);
}

.tick.x {
  top: calc(100% + 2px);
  transform: translateX(-50%);
}

.look {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
}

.seg {
  display: flex;
  gap: 4px;
}

.seg button {
  padding: 3px 7px;
}

.seg .swatch {
  width: 24px;
  height: 22px;
  padding: 0;
}

.seg .swatch[aria-pressed='true'] {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.readout {
  margin: 0;
  min-height: 2.6em;
  font-variant-numeric: tabular-nums;
}

.foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.foot .spin {
  flex: none;
  display: grid;
  place-items: center;
  width: 28px;
  height: 26px;
  padding: 0;
}

.when {
  margin: 0;
  font-size: 11px;
  color: var(--fg-muted);
}

.loading {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--fg-muted);
  pointer-events: none;
}

@media (max-width: 560px) {
  .panel {
    left: 8px;
    right: 8px;
    bottom: 28px;
    width: auto;
    gap: 6px;
  }

  .presets {
    flex-wrap: nowrap;
    overflow-x: auto;
  }

  .presets button {
    flex: none;
  }

  .square,
  .square canvas {
    width: 96px;
  }

  .square canvas {
    height: 96px;
  }
}
</style>
