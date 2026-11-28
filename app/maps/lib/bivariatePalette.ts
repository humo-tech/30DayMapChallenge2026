// The square of colors of a bivariate map (Day 29), as a table the map and its legend both read:
// from paper white, one ramp across for the first field, one up for the second, multiplied, as
// inks overprinted. Where both are high it goes dark, where both are middling a little grey: the
// lightness says how much, the hue which of the two. (A take that kept every blend vivid, in
// OKLab with the chroma held, lost exactly that: everything bright, hues in between that read as
// neither, and was much harder to read.)

export type Rgb = [number, number, number]

/** The two ramps' far ends (sRGB 0 - 1), each from paper white */
export type Ramps = { x: Rgb; y: Rgb }

const PAPER: Rgb = [0.93, 0.93, 0.91]

/** The color at (x, y) in the square (0 - 1 each), sRGB 0 - 1 */
export function overprint(ramps: Ramps, x: number, y: number): Rgb {
  return PAPER.map((p, i) => ((p + (ramps.x[i]! - p) * x) * (p + (ramps.y[i]! - p) * y)) / p) as Rgb
}

/** The square as a table, `size` × `size`, RGBA bytes, rows from y = 0 */
export function bivariateTable(ramps: Ramps, size = 64): Uint8Array {
  const out = new Uint8Array(size * size * 4)
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const c = overprint(ramps, i / (size - 1), j / (size - 1))
      out.set([Math.round(c[0] * 255), Math.round(c[1] * 255), Math.round(c[2] * 255), 255], (j * size + i) * 4)
    }
  }
  return out
}
