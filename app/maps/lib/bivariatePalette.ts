// The square of colors of a bivariate map (Day 29), as a table the map and its legend both read.
// Two ways to mix the two ramps, one across for the first field, one up for the second:
//
// - Overprinted, as inks on paper (multiplied): from paper white where both are low to dark
//   where both are high, a little grey where both are middling.
// - Glowing, as lights in the dark (screened): from the night's dark where both are low to
//   brightest where both are high. For the dark globe on the night sky, where the paper white of
//   the first way makes the places with least going on stand out most.
//
// Either way the lightness says how much and the hue which of the two; so the two ramps' far
// ends are picked as alike in lightness (OKLab L within ~0.1), and some 100° apart in hue
// (complements mix to grey in the middle). (A take that kept every blend vivid, in OKLab with the
// chroma held, lost the lightness order: everything bright, hues in between that read as
// neither, and was much harder to read.)

export type Rgb = [number, number, number]

/** The two ramps' far ends (sRGB 0 - 1); `glow`: screened from the dark, not overprinted on paper */
export type Ramps = { x: Rgb; y: Rgb; glow?: boolean }

const PAPER: Rgb = [0.93, 0.93, 0.91]
/** The dark the glowing ones start from: the night's, a little lifted off the sky */
export const DARK: Rgb = [0.07, 0.08, 0.11]

/** The color at (x, y) in the square (0 - 1 each), sRGB 0 - 1 */
export function mixRamps(ramps: Ramps, x: number, y: number): Rgb {
  if (ramps.glow) {
    // How much light each adds over the dark (0 - 1), screened
    return DARK.map((d, i) => {
      const a = ((ramps.x[i]! - d) / (1 - d)) * x
      const b = ((ramps.y[i]! - d) / (1 - d)) * y
      return d + (1 - (1 - a) * (1 - b)) * (1 - d)
    }) as Rgb
  }
  return PAPER.map((p, i) => ((p + (ramps.x[i]! - p) * x) * (p + (ramps.y[i]! - p) * y)) / p) as Rgb
}

/** The square as a table, `size` × `size`, RGBA bytes, rows from y = 0 */
export function bivariateTable(ramps: Ramps, size = 64): Uint8Array {
  const out = new Uint8Array(size * size * 4)
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const c = mixRamps(ramps, i / (size - 1), j / (size - 1))
      out.set([Math.round(c[0] * 255), Math.round(c[1] * 255), Math.round(c[2] * 255), 255], (j * size + i) * 4)
    }
  }
  return out
}
