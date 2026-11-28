// Two fields of the world at once, as one color per pixel, for Navara (Day 29): a shell over the
// globe that reads two rasters (as ranks by area, 0 - 1: see scripts/day29/fetch_forecast.py)
// and colors each pixel by both, from a square of colors: a table, the first across, the second
// up (bivariatePalette.ts: two ramps, overprinted as inks). Smooth, or in classes
// (3 × 3, 4 × 4). The coasts drawn from the land-sea mask, on the GPU as the rest. Any
// one corner of the square can be lit up: the pixels near it there, the rest dimmed.
import { MeshDesc, setupMaterialForMRT, type MeshConfig, type MeshUpdate } from '@navaramap/three'
import { BufferGeometry, ClampToEdgeWrapping, DataTexture, LinearFilter, Mesh, RGBAFormat, RepeatWrapping, ShaderMaterial, UnsignedByteType, Vector2, Vector3 } from 'three'
import { ellipsoidGrid } from './waveField'

type Description = {
  bivariateGlobe?: {
    /** Grid cells across and down (the rasters', from 180°W and 90°N) */
    width: number
    height: number
  }
}
export type BivariateGlobeConfig = MeshConfig & Description
type BivariateGlobeUpdate = MeshUpdate & Description

// The shell sits this high (m)
const LIFT = 1_000
/** The color table's side (bivariateTable) */
export const TABLE_SIZE = 64

const vertexShader = /* glsl */ `
  varying vec2 vGeo;
  varying vec3 vNormal;
  void main() {
    vGeo = uv;
    vNormal = normalize(normalMatrix * normalize(position));
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

// setupMaterialForMRT appends the G-buffer writes before main()'s closing brace: keep main() last
const fragmentShader = /* glsl */ `
  uniform sampler2D uData;
  uniform vec2 uGrid;
  uniform float uClasses;
  uniform sampler2D uTable;
  uniform vec3 uNone;
  uniform vec3 uCoast;
  uniform vec2 uPick;
  uniform float uPicking;
  varying vec2 vGeo;
  varying vec3 vNormal;

  vec3 toLinear(vec3 c) { return pow(c, vec3(2.2)); }

  void main() {
    vec3 normal = vNormal; // read by the G-buffer write appended below
    // vGeo: lng from 180°W, lat from 90°S (0 - 1); the grid's cell centres: from 180°W, 90°N
    vec2 tc = vec2(vGeo.x + 0.5 / uGrid.x, ((1.0 - vGeo.y) * (uGrid.y - 1.0) + 0.5) / uGrid.y);
    vec4 d = texture2D(uData, tc);
    vec2 r = clamp(d.rg * (255.0 / 254.0), 0.0, 1.0);
    vec2 cell = uClasses > 0.0 ? min(floor(r * uClasses), uClasses - 1.0) : r;
    vec2 t = uClasses > 0.0 ? cell / (uClasses - 1.0) : r;
    vec3 color = texture2D(uTable, (t * ${(TABLE_SIZE - 1).toFixed(1)} + 0.5) / ${TABLE_SIZE.toFixed(1)}).rgb;
    bool some = d.a > 0.5;
    if (!some) color = uNone;

    // Lit up: near the picked spot in the square (in its class, or close by), the rest dimmed
    if (uPicking > 0.5) {
      bool near = some && (uClasses > 0.0 ? all(equal(cell, uPick)) : distance(r, uPick) < 0.09);
      if (!near) color = mix(vec3(dot(color, vec3(0.3, 0.59, 0.11))), uNone, 0.55) * 0.55;
    }

    // The coast: where the land-sea mask crosses a half, a line about a pixel and a half wide
    float l = d.b;
    float line = 1.0 - smoothstep(0.6, 1.4, abs(l - 0.5) / max(fwidth(l), 1e-4));
    color = mix(color, uCoast, 0.75 * line);
    gl_FragColor = vec4(toLinear(color), 1.0);
  }
`

export class BivariateGlobeMeshDesc extends MeshDesc<BivariateGlobeConfig, BivariateGlobeUpdate, Mesh<BufferGeometry, ShaderMaterial>> {
  private config: BivariateGlobeConfig
  private material?: ShaderMaterial
  private texture?: DataTexture
  private table?: DataTexture
  /** R, G: the two ranks; B: the land-sea mask; A: 255 where both have a value. Set, then `refresh()` */
  texels?: Uint8Array

  constructor(...args: ConstructorParameters<typeof MeshDesc<BivariateGlobeConfig, BivariateGlobeUpdate>>) {
    super(...args)
    this.config = args[2] ?? {}
  }

  override createMesh() {
    const { width, height } = this.config.bivariateGlobe!
    const texels = (this.texels = new Uint8Array(width * height * 4))
    const texture = new DataTexture(texels, width, height, RGBAFormat, UnsignedByteType)
    texture.minFilter = texture.magFilter = LinearFilter
    texture.wrapS = RepeatWrapping
    texture.generateMipmaps = false
    texture.needsUpdate = true
    this.texture = texture
    const table = new DataTexture(new Uint8Array(TABLE_SIZE * TABLE_SIZE * 4), TABLE_SIZE, TABLE_SIZE, RGBAFormat, UnsignedByteType)
    table.minFilter = table.magFilter = LinearFilter
    table.wrapS = table.wrapT = ClampToEdgeWrapping
    table.generateMipmaps = false
    this.table = table
    const material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uData: { value: texture },
        uGrid: { value: new Vector2(width, height) },
        uClasses: { value: 0 },
        uTable: { value: table },
        uNone: { value: new Vector3(0.24, 0.26, 0.3) },
        uCoast: { value: new Vector3(0.1, 0.11, 0.14) },
        uPick: { value: new Vector2() },
        uPicking: { value: 0 },
      },
    })
    setupMaterialForMRT(material)
    this.material = material
    const mesh = new Mesh(ellipsoidGrid(1440, 720, LIFT), material)
    mesh.frustumCulled = false
    return mesh
  }

  /** Uploads `texels` again */
  refresh(): void {
    if (this.texture) this.texture.needsUpdate = true
  }

  /** Classes a side (0: smooth) and the color table (bivariateTable, TABLE_SIZE a side) */
  setLook(classes: number, table: Uint8Array): void {
    const u = this.material?.uniforms
    if (!u || !this.table) return
    u.uClasses!.value = classes
    ;(this.table.image.data as Uint8Array).set(table)
    this.table.needsUpdate = true
  }

  /** Lights up the pixels at (x, y) in the square (ranks 0 - 1, or the class with classes); null: none */
  pick(at: [number, number] | null): void {
    const u = this.material?.uniforms
    if (!u) return
    u.uPicking!.value = at ? 1 : 0
    if (at) (u.uPick!.value as Vector2).set(...at)
  }

  override onDestroy(): void {
    const mesh = this.raw
    super.onDestroy()
    mesh?.geometry.dispose()
    this.material?.dispose()
    this.texture?.dispose()
    this.table?.dispose()
  }
}
