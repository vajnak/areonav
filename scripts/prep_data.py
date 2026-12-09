"""Crop the HiRISE DTM and orthoimage into the files the AreoNav app loads.

Inputs (not in the repo, ~450 MB; download from USGS Astrogeology / HiRISE):
  DTEEC_048842_1985_048908_1985_U01.IMG   elevation, PDS3, 32-bit float, 1.0097 m/px
  ESP_048842_1985_RED_C_01_ORTHO.JP2      matching orthoimage on the same pixel grid

Usage:
  pip install numpy pillow
  python scripts/prep_data.py [--dir PATH_TO_INPUTS] [--x0 1100] [--y0 6300] [--size 2000]

Outputs in data/:
  dem.u16     uint16 little-endian, size*size, row-major, north row first.
              elevation_m = z0 + value * scale   (value 65535 = no data)
  ortho.jpg   orthoimage crop, linear 2-98 percentile stretch, no sharpening
  meta.json   grid size, cell size, elevation range, georeferencing, provenance

Positions reported by the app come from the PDS label values read below.
"""
import argparse
import json
import math
import os
import re

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None

DEM_FILE = "DTEEC_048842_1985_048908_1985_U01.IMG"
ORTHO_FILE = "ESP_048842_1985_RED_C_01_ORTHO.JP2"
QUANT_M = 0.01  # elevation quantisation step, metres (5 mm max error)


def parse_label(path):
    """Read the PDS3 label (plain text at the start of the .IMG)."""
    with open(path, "rb") as f:
        head = f.read(200000).decode("ascii", "replace").replace("\r", "")
    label = head.split("\nEND\n")[0]

    def num(key):
        m = re.search(r"^\s*%s\s*=\s*([-+0-9.eE]+)" % key, label, re.M)
        if not m:
            raise SystemExit("label field not found: " + key)
        return float(m.group(1))

    record_bytes = int(num("RECORD_BYTES"))
    label_records = int(num("LABEL_RECORDS")) if re.search(r"^\s*LABEL_RECORDS", label, re.M) else 1
    return {
        "header_bytes": record_bytes * label_records,
        "lines": int(num("LINES")),
        "samples": int(num("LINE_SAMPLES")),
        "radius_km": num("A_AXIS_RADIUS"),
        "center_lat": num("CENTER_LATITUDE"),
        "center_lon": num("CENTER_LONGITUDE"),
        "res_pix_per_deg": num("MAP_RESOLUTION"),
        "scale_m": num("MAP_SCALE"),
        "line_offset": num("LINE_PROJECTION_OFFSET"),
        "sample_offset": num("SAMPLE_PROJECTION_OFFSET"),
    }


def pixel_to_latlon(lab, col, row):
    """Equirectangular, planetocentric, east-positive (PDS3 IMAGE_MAP_PROJECTION).
    col, row are 0-based pixel indices; returns (lat, lon) in degrees."""
    lat = (lab["line_offset"] - row) / lab["res_pix_per_deg"]
    lon = lab["center_lon"] + (col - lab["sample_offset"]) / (
        lab["res_pix_per_deg"] * math.cos(math.radians(lab["center_lat"]))
    )
    return lat, lon


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=".")
    ap.add_argument("--x0", type=int, default=1100)
    ap.add_argument("--y0", type=int, default=6300)
    ap.add_argument("--size", type=int, default=2000)
    ap.add_argument("--out", default="data")
    a = ap.parse_args()

    dem_path = os.path.join(a.dir, DEM_FILE)
    lab = parse_label(dem_path)
    print("label: %d x %d px, %.5f m/px" % (lab["samples"], lab["lines"], lab["scale_m"]))

    dem = np.memmap(dem_path, dtype="<f4", mode="r", offset=lab["header_bytes"],
                    shape=(lab["lines"], lab["samples"]))
    z = np.array(dem[a.y0:a.y0 + a.size, a.x0:a.x0 + a.size], dtype="float32")
    if z.shape != (a.size, a.size):
        raise SystemExit("crop falls outside the DTM")

    # Missing data in PDS DTMs is a huge negative sentinel (here about -3.4e38).
    bad = ~np.isfinite(z) | (z < -1e30)
    n_bad = int(bad.sum())
    print("missing pixels in crop: %d (%.4f%%)" % (n_bad, 100.0 * n_bad / z.size))
    valid = z[~bad]
    z0 = float(valid.min())
    q = np.round((z - z0) / QUANT_M)
    if q[~bad].max() >= 65535:
        raise SystemExit("elevation range too large for uint16 at %.3f m steps" % QUANT_M)
    q[bad] = 65535
    os.makedirs(a.out, exist_ok=True)
    q.astype("<u2").tofile(os.path.join(a.out, "dem.u16"))

    # Orthoimage: same pixel grid as the DTM.
    ortho = Image.open(os.path.join(a.dir, ORTHO_FILE))
    if ortho.size != (lab["samples"], lab["lines"]):
        raise SystemExit("ortho and DTM are not on the same grid: %s" % (ortho.size,))
    o = np.asarray(ortho.crop((a.x0, a.y0, a.x0 + a.size, a.y0 + a.size)), dtype="float32")
    v = o[o > 0]
    lo, hi = np.percentile(v, [2, 98]) if v.size else (0.0, 255.0)
    o8 = (np.clip((o - lo) / max(hi - lo, 1e-6), 0, 1) * 255).astype("uint8")
    Image.fromarray(o8).save(os.path.join(a.out, "ortho.jpg"), quality=88, optimize=True)

    # Georeferencing of the crop (pixel centres of the four corners and the middle).
    s = a.size - 1
    corners = {
        name: dict(zip(("lat", "lon"), pixel_to_latlon(lab, a.x0 + dx, a.y0 + dy)))
        for name, (dx, dy) in {"nw": (0, 0), "ne": (s, 0), "sw": (0, s), "se": (s, s)}.items()
    }
    center = dict(zip(("lat", "lon"), pixel_to_latlon(lab, a.x0 + s / 2, a.y0 + s / 2)))

    meta = {
        "n": a.size,
        "cell_m": lab["scale_m"],
        "size_m": round(a.size * lab["scale_m"], 2),
        "elevation": {"z0": z0, "scale": QUANT_M, "nodata": 65535,
                      "min": float(valid.min()), "max": float(valid.max())},
        "missing_pixels": n_bad,
        "crop": {"x0": a.x0, "y0": a.y0, "dtm_samples": lab["samples"], "dtm_lines": lab["lines"]},
        "georef": {
            "projection": "equirectangular, planetocentric, east-positive",
            "body_radius_km": lab["radius_km"],
            "corners": corners,
            "center": center,
        },
        "source": {
            "dtm": DEM_FILE,
            "ortho": ORTHO_FILE,
            "credit": "NASA/JPL-Caltech/University of Arizona; DTM produced by USGS Astrogeology",
        },
    }
    with open(os.path.join(a.out, "meta.json"), "w") as f:
        json.dump(meta, f, indent=2)
    print("centre %.5f N, %.5f E | elevation %.1f to %.1f m" % (
        center["lat"], center["lon"], meta["elevation"]["min"], meta["elevation"]["max"]))


if __name__ == "__main__":
    main()
