"""Day 29 (Raster): the coasts and the countries' land borders, for the map to draw as fine lines.

From Natural Earth (1:50m, public domain), as GeoJSON lines, coordinates
rounded to 0.01° (about 1 km):

- coastline.geojson: the coasts, simplified and smoothed for a globe seen from
  afar: islands and rings shorter than MIN_COAST° all round dropped, the rest
  thinned (Douglas-Peucker, SIMPLIFY°) and rounded off (Chaikin's corner
  cutting, twice). No lakes: they aren't in the coastline set.
- borders.geojson: the land borders as they are.

-> public/data/day29/coastline.geojson, borders.geojson

Download and unzip beforehand into scripts/.cache/naturalearth/:
    https://naciscdn.org/naturalearth/50m/physical/ne_50m_coastline.zip
    https://naciscdn.org/naturalearth/50m/cultural/ne_50m_admin_0_boundary_lines_land.zip

Usage:
    scripts/.venv/bin/python scripts/day29/make_lines.py
"""

import json
from pathlib import Path

import shapefile
from shapely.geometry import LineString

ROOT = Path(__file__).resolve().parents[2]
NE = ROOT / "scripts" / ".cache" / "naturalearth"
COAST_SHP = NE / "ne_50m_coastline" / "ne_50m_coastline.shp"
BORDERS_SHP = NE / "ne_50m_admin_0_boundary_lines_land" / "ne_50m_admin_0_boundary_lines_land.shp"
OUT_DIR = ROOT / "public" / "data" / "day29"

MIN_COAST = 3.0
SIMPLIFY = 0.12
SMOOTHING = 2


def lines_of(shp: Path) -> list[list[tuple[float, float]]]:
    out = []
    for shape in shapefile.Reader(str(shp)).shapes():
        parts = list(shape.parts) + [len(shape.points)]
        out += [[tuple(p) for p in shape.points[a:b]] for a, b in zip(parts[:-1], parts[1:])]
    return out


def chaikin(points: list[tuple[float, float]], closed: bool) -> list[tuple[float, float]]:
    """Each corner cut off at a quarter and three quarters along its two sides."""
    out = [] if closed else [points[0]]
    n = len(points) if closed else len(points) - 1
    for i in range(n):
        (x0, y0), (x1, y1) = points[i], points[(i + 1) % len(points)]
        out += [(0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1), (0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1)]
    if closed:
        out.append(out[0])
    else:
        out.append(points[-1])
    return out


def rounded(line: list[tuple[float, float]]) -> list[list[float]]:
    out: list[list[float]] = []
    for lng, lat in line:
        p = [round(lng, 2), round(lat, 2)]
        if not out or p != out[-1]:
            out.append(p)
    return out


def write(name: str, lines: list[list[list[float]]]) -> None:
    lines = [line for line in lines if len(line) > 1]
    collection = {
        "type": "FeatureCollection",
        "features": [{"type": "Feature", "properties": {}, "geometry": {"type": "MultiLineString", "coordinates": lines}}],
    }
    path = OUT_DIR / name
    path.write_text(json.dumps(collection, separators=(",", ":")))
    print(f"{name}: {len(lines)} lines, {sum(map(len, lines))} points; {path.stat().st_size / 1e3:.0f} kB")


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    coasts = []
    for points in lines_of(COAST_SHP):
        line = LineString(points)
        if line.length < MIN_COAST:
            continue
        closed = points[0] == points[-1]
        simple = list(line.simplify(SIMPLIFY, preserve_topology=False).coords)
        if len(simple) < (4 if closed else 2):
            continue
        for _ in range(SMOOTHING):
            simple = chaikin(simple[:-1] if closed else simple, closed)
        coasts.append(rounded(simple))
    write("coastline.geojson", coasts)
    write("borders.geojson", [rounded(points) for points in lines_of(BORDERS_SHP)])


if __name__ == "__main__":
    main()
