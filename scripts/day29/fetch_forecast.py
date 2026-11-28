"""Day 29 (Raster): one moment of ECMWF's forecast for the whole world, for a bivariate map.

From one run of the IFS (and its wave model) in ECMWF's open data (CC BY 4.0),
on the global 0.25° grid, at one valid time (default: today's 00z run, +12 h),
these fields:

    temperature   2 m temperature (°C)
    precipitation the 6 hours to then (mm): tp at the step - tp 6 h before
    wind          10 m wind speed (m/s)
    cloud         total cloud cover (%)
    humidity      2 m relative humidity (%), from 2t and 2d (Magnus)
    vapour        total column water vapour (kg/m²)
    pressure      mean sea level pressure (hPa)
    cape          most-unstable CAPE (J/kg)
    snow          snow depth (cm): sd (m of water) / rsn (kg/m³)
    sunlight      sunlight at the ground, the 6 hours' mean (W/m²), from ssrd
    waves         significant wave height (m); none on land

Each is written as its rank: a byte per cell, the share of the world's area
(cells weighted by cos(lat)) at or below it, 0 - 254, so any two of them make
a square of colors evenly filled. 255: none (the waves on land). Fields that
are often nothing at all (precipitation, CAPE, snow, sunlight) keep 0 for
that and rank the rest 1 - 254. The values at each rank go in the JSON, for
the legend's ticks and the readout. One lossless WebP per field (grey), north
up, rows from 90°N, columns from 180°W; and the land-sea mask the same way
(lakes and seas under LAKE_CELLS cells, cut off from the ocean, filled in as
land: the map shades the sea off the coasts from it, and small lakes only
clutter it)
(0 - 255), for the coasts.

-> public/data/day29/<field>.webp, lsm.webp, forecast.json

Usage:
    scripts/.venv/bin/python scripts/day29/fetch_forecast.py [--date 20261128] [--run 00] [--step 12]
"""

import argparse
import datetime as dt
import importlib.util
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import label as connected

# Day 12's GRIB decoding and fetch (under a name of its own: the module names clash)
_spec = importlib.util.spec_from_file_location("day12_fetch_waves", Path(__file__).resolve().parents[1] / "day12" / "fetch_waves.py")
day12 = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(day12)
decode, fetch = day12.decode, day12.fetch

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "scripts" / ".cache" / "day29"
OUT_DIR = ROOT / "public" / "data" / "day29"

BASE = "https://storage.googleapis.com/ecmwf-open-data/{date}/{run}z/ifs/0p25/{stream}/{date}{run}0000-{step}h-{stream}-fc"
NONE = 255
LAKE_CELLS = 200

# key: (label, unit, decimals, has "nothing at all" below this)
FIELDS = {
    "temperature": ("Temperature", "°C", 1, None),
    "precipitation": ("Precipitation", "mm", 1, 0.05),
    "wind": ("Wind", "m/s", 1, None),
    "cloud": ("Cloud cover", "%", 0, None),
    "humidity": ("Humidity", "%", 0, None),
    "vapour": ("Water vapour", "kg/m²", 0, None),
    "pressure": ("Pressure", "hPa", 0, None),
    "cape": ("CAPE", "J/kg", 0, 5.0),
    "snow": ("Snow depth", "cm", 0, 0.5),
    "sunlight": ("Sunlight", "W/m²", 0, 1.0),
    "waves": ("Wave height", "m", 1, None),
}


def grib(date: str, run: str, step: int, stream: str, param: str) -> np.ndarray:
    """One field, (lat, lng), north first, 180°W first; missing NaN."""
    cached = CACHE / f"{date}{run}-{step}h-{param}.npy"
    if cached.exists():
        return np.load(cached)
    base = BASE.format(date=date, run=run, step=step, stream="wave" if stream == "wave" else "oper")
    entries = [json.loads(line) for line in fetch(base + ".index").decode().splitlines() if line.strip()]
    entry = next(e for e in entries if e["param"] == param and e.get("levtype", "sfc") == "sfc")
    values, _ = decode(fetch(base + ".grib2", (entry["_offset"], entry["_length"])))
    CACHE.mkdir(parents=True, exist_ok=True)
    np.save(cached, values.astype(np.float32))
    print(f"  {param} +{step}h")
    return values


def fields(date: str, run: str, step: int) -> dict[str, np.ndarray]:
    g = lambda param, s=step: grib(date, run, s, "oper", param)  # noqa: E731
    t2, d2 = g("2t") - 273.15, g("2d") - 273.15
    # Relative humidity from the dew point (Magnus, over water)
    magnus = lambda t: np.exp(17.625 * t / (243.04 + t))  # noqa: E731
    sd, rsn = g("sd"), g("rsn")
    return {
        "temperature": t2,
        "precipitation": np.maximum(g("tp") - g("tp", step - 6), 0) * 1000,
        "wind": np.hypot(g("10u"), g("10v")),
        "cloud": g("tcc") * 100,
        "humidity": np.clip(100 * magnus(d2) / magnus(t2), 0, 100),
        "vapour": g("tcwv"),
        "pressure": g("msl") / 100,
        "cape": np.nan_to_num(g("mucape"), nan=0.0),
        "snow": np.where(rsn > 0, sd * 1000 / np.maximum(rsn, 1) * 100, 0),
        "sunlight": np.maximum(g("ssrd") - g("ssrd", step - 6), 0) / (6 * 3600),
        "waves": grib(date, run, step, "wave", "swh"),
    }


def ranks(values: np.ndarray, weight: np.ndarray, nothing: float | None) -> tuple[np.ndarray, list[float]]:
    """Each cell's rank by area (0 - 254; 255 none) and the value at each rank."""
    out = np.full(values.shape, NONE, np.uint8)
    valid = np.isfinite(values)
    lo = 0
    if nothing is not None:
        zero = valid & (values < nothing)
        out[zero] = 0
        valid &= ~zero
        lo = 1
    v = values[valid]
    w = weight[valid]
    order = np.argsort(v, kind="stable")
    # The share of the area below each cell's middle, 0 - 1
    cum = np.cumsum(w[order])
    share = np.empty_like(cum)
    share[order] = (cum - w[order] / 2) / cum[-1]
    out[valid] = np.clip(np.rint(lo + share * (254 - lo)), lo, 254).astype(np.uint8)
    # The value at each rank: the weighted quantile there
    qs = (np.arange(255) - lo) / (254 - lo)
    table = np.interp(np.clip(qs, 0, 1), (cum - w[order] / 2) / cum[-1], v[order])
    if nothing is not None:
        table[0] = 0.0
    return out, table.tolist()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--date", default=dt.datetime.now(dt.timezone.utc).strftime("%Y%m%d"))
    parser.add_argument("--run", default="00", choices=["00", "06", "12", "18"])
    parser.add_argument("--step", type=int, default=12)
    args = parser.parse_args()

    data = fields(args.date, args.run, args.step)
    lsm = grib(args.date, args.run, 0, "oper", "lsm")
    h, w = lsm.shape
    lat = 90 - np.arange(h) * 180 / (h - 1)
    weight = np.broadcast_to(np.cos(np.radians(lat))[:, None], (h, w)) + 1e-6

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    meta_fields = []
    for key, (label, unit, decimals, nothing) in FIELDS.items():
        rank, table = ranks(data[key], weight, nothing)
        Image.fromarray(rank, "L").save(OUT_DIR / f"{key}.webp", "WEBP", lossless=True, quality=100, method=6)
        meta_fields.append(
            {"key": key, "label": label, "unit": unit, "decimals": decimals, "nothing": nothing is not None, "values": [round(x, decimals + 1) for x in table]}
        )
        v = data[key]
        size = (OUT_DIR / f"{key}.webp").stat().st_size
        print(f"{key:14s} {np.nanmin(v):9.1f} .. {np.nanmax(v):9.1f} {unit:6s} median {table[127]:8.1f}  {size / 1e3:.0f} kB")
    mask = np.clip(np.rint(np.nan_to_num(lsm) * 255), 0, 255).astype(np.uint8)
    # Small lakes and seas filled in (round the globe: the two edges' water joined)
    water, _ = connected(mask < 128)
    edges = {(a, b) for a, b in zip(water[:, 0], water[:, -1]) if a and b and a != b}
    sizes = np.bincount(water.ravel())
    for a, b in edges:
        sizes[a] = sizes[b] = sizes[a] + sizes[b]
    small = (sizes < LAKE_CELLS) & (np.arange(len(sizes)) > 0)
    mask[small[water]] = 255
    print(f"{small.sum()} lakes and seas under {LAKE_CELLS} cells filled in")
    Image.fromarray(mask, "L").save(OUT_DIR / "lsm.webp", "WEBP", lossless=True, quality=100, method=6)

    run = dt.datetime.strptime(args.date + args.run, "%Y%m%d%H")
    meta = {
        "run": run.strftime("%Y-%m-%dT%H:%MZ"),
        "step": args.step,
        "valid": (run + dt.timedelta(hours=args.step)).strftime("%Y-%m-%dT%H:%MZ"),
        "width": w,
        "height": h,
        "none": NONE,
        "fields": meta_fields,
        "source": "ECMWF open data, IFS and its wave model (CC BY 4.0)",
    }
    (OUT_DIR / "forecast.json").write_text(json.dumps(meta, separators=(",", ":")) + "\n")
    print(f"valid {meta['valid']}, {w} x {h}")


if __name__ == "__main__":
    main()
