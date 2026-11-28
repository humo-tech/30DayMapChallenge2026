// Lines on the globe, faint and fine, a little above the ground, for Navara (Day 29: the
// countries' borders over the bivariate shell, so the land reads as land). GL lines are a pixel
// wide on every platform, too fine: each segment is a quad instead, its two ends projected and
// pushed apart across the segment on screen, so the line is `width` CSS pixels wide at any zoom,
// its edges smoothed over a pixel.
import { MeshDesc, geodeticToVector3, setupMaterialForMRT, type MeshConfig, type MeshUpdate } from '@navaramap/three'
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Mesh, ShaderMaterial, Uint32BufferAttribute, Vector2, Vector3, type WebGLRenderer } from 'three'

type Description = {
  borderLines?: {
    /** Lines of [lng, lat] (°) */
    lines: [number, number][][]
    /** Height (m) above the ellipsoid */
    height: number
    /** Width (CSS pixels). Default: 1.5 */
    width?: number
  }
}
export type BorderLinesConfig = MeshConfig & Description
type BorderLinesUpdate = MeshUpdate & Description

const vertexShader = /* glsl */ `
  attribute vec3 other;
  attribute float side;
  attribute float edge;
  uniform vec2 uViewport;
  uniform float uWidth;
  varying vec3 vNormal;
  varying float vAcross;
  void main() {
    vNormal = normalize(normalMatrix * normalize(position));
    vec4 a = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    vec4 b = projectionMatrix * modelViewMatrix * vec4(other, 1.0);
    // Across the segment on screen (pixels), half the width (and a pixel more, for the smoothing)
    // either side of it
    vec2 along = (b.xy / b.w - a.xy / a.w) * uViewport;
    vec2 across = normalize(vec2(-along.y, along.x) + 1e-6);
    float reach = uWidth * 0.5 + 1.0;
    vAcross = edge * reach;
    a.xy += across * side * reach / uViewport * 2.0 * a.w;
    gl_Position = a;
  }
`

// setupMaterialForMRT appends the G-buffer writes before main()'s closing brace: keep main() last
const fragmentShader = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uWidth;
  varying vec3 vNormal;
  varying float vAcross;
  void main() {
    vec3 normal = vNormal; // read by the G-buffer write appended below
    float edge = 1.0 - smoothstep(uWidth * 0.5 - 0.5, uWidth * 0.5 + 0.5, abs(vAcross));
    gl_FragColor = vec4(pow(uColor, vec3(2.2)), uOpacity * edge);
  }
`

export class BorderLinesMeshDesc extends MeshDesc<BorderLinesConfig, BorderLinesUpdate, Mesh<BufferGeometry, ShaderMaterial>> {
  private config: BorderLinesConfig
  private material?: ShaderMaterial

  constructor(...args: ConstructorParameters<typeof MeshDesc<BorderLinesConfig, BorderLinesUpdate>>) {
    super(...args)
    this.config = args[2] ?? {}
  }

  override createMesh() {
    const { lines, height, width = 1.5 } = this.config.borderLines!
    const position: number[] = []
    const other: number[] = []
    const side: number[] = []
    const edge: number[] = []
    const index: number[] = []
    for (const line of lines) {
      const points = line.map(([lng, lat]) => geodeticToVector3({ lng, lat, height }))
      for (let i = 0; i + 1 < points.length; i++) {
        const p = points[i]!
        const q = points[i + 1]!
        const k = position.length / 3
        // Four corners round the quad: p's left and right, then q's right and left. Each is
        // pushed to its own left (`side` 1) or right looking at the other end, so q's own left is
        // p's right; `edge` is which side of the line it is, the same from both ends
        for (const [at, to, s, e] of [
          [p, q, 1, 1],
          [p, q, -1, -1],
          [q, p, 1, -1],
          [q, p, -1, 1],
        ] as const) {
          position.push(at.x, at.y, at.z)
          other.push(to.x, to.y, to.z)
          side.push(s)
          edge.push(e)
        }
        index.push(k, k + 1, k + 2, k, k + 2, k + 3)
      }
    }
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(position, 3))
    geometry.setAttribute('other', new Float32BufferAttribute(other, 3))
    geometry.setAttribute('side', new Float32BufferAttribute(side, 1))
    geometry.setAttribute('edge', new Float32BufferAttribute(edge, 1))
    geometry.setIndex(new Uint32BufferAttribute(index, 1))
    const material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uColor: { value: new Vector3() },
        uOpacity: { value: 1 },
        uWidth: { value: width },
        uViewport: { value: new Vector2(1, 1) },
      },
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    })
    setupMaterialForMRT(material)
    this.material = material
    const mesh = new Mesh(geometry, material)
    mesh.frustumCulled = false
    // The drawing buffer's size, for pixels on screen; the width scaled with the pixel ratio
    const size = new Vector2()
    mesh.onBeforeRender = (renderer: WebGLRenderer) => {
      renderer.getDrawingBufferSize(size)
      material.uniforms.uViewport!.value.copy(size)
      material.uniforms.uWidth!.value = width * renderer.getPixelRatio()
    }
    return mesh
  }

  /** Their color (sRGB 0 - 1) and opacity */
  setStyle(color: [number, number, number], opacity: number): void {
    const u = this.material?.uniforms
    if (!u) return
    ;(u.uColor!.value as Vector3).set(...color)
    u.uOpacity!.value = opacity
  }

  override onDestroy(): void {
    const mesh = this.raw
    super.onDestroy()
    mesh?.geometry.dispose()
    this.material?.dispose()
  }
}
