/**
 * The pixel ratio to draw a map at: the device's, but at most 2 — and 1.5 on phones, whose GPU
 * memory the screen-sized buffers (several, half-float, for the effects) soon fill, and Safari
 * then takes the WebGL context away. (Passing a pixel ratio to Navara bypasses its own mobile
 * caps, so the cap is here.)
 */
export function mapPixelRatio(max = 2): number {
  const phone = matchMedia('(pointer: coarse)').matches || window.innerWidth <= 768
  return Math.min(window.devicePixelRatio || 1, max, phone ? 1.5 : max)
}
