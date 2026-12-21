#!/usr/bin/env python3
"""Build web copies for the Hollywood photo-eval article.

Usage: hollywood_photo_eval_assets.py <column> <input_dir> [--out assets/hollywood-photo-eval]

Rule ("Bytes", hollywood-plan.md step 3): JPEG quality 90, long side <= 2048,
no upscaling, EXIF/ICC stripped (orientation baked in first). Writes
<out>/<column>/<id>[-profile].jpg and <out>/<column>/manifest.json with the
source SHA-256 (full-size file) and the web-copy SHA-256.

Naming: columns "before-fix" and "after-fix" keep the profile (01-qwen_edit);
every other column is named by the two-digit photo id alone.
Optional --dedupe-against <column>: when a web copy is byte-identical to the
same-named file in that column (e.g. after-fix qwen_edit/flux2_klein_edit equal
before-fix, same seed), the duplicate is not kept; the manifest entry points at
the existing file ("web_file") and records "same_web_copy_as".
Requires Pillow.
"""
import argparse, hashlib, json, os, sys
from PIL import Image, ImageOps

MAX_SIDE, QUALITY = 2048, 90
PROFILE_COLUMNS = {"before-fix", "after-fix"}


def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("column")
    ap.add_argument("input_dir")
    ap.add_argument("--dedupe-against", default=None)
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "assets", "hollywood-photo-eval"))
    a = ap.parse_args()
    outdir = os.path.join(a.out, a.column)
    os.makedirs(outdir, exist_ok=True)
    rows = {}
    for fn in sorted(os.listdir(a.input_dir)):
        stem, ext = os.path.splitext(fn)
        if ext.lower() not in (".jpg", ".jpeg", ".png") or not stem[:2].isdigit():
            continue
        name = stem if a.column in PROFILE_COLUMNS else stem[:2]
        src = os.path.join(a.input_dir, fn)
        im = ImageOps.exif_transpose(Image.open(src))
        im.load()
        w0, h0 = im.size
        if max(w0, h0) > MAX_SIDE:
            s = MAX_SIDE / max(w0, h0)
            im = im.resize((round(w0 * s), round(h0 * s)), Image.LANCZOS)
        if im.mode not in ("RGB", "L"):
            im = im.convert("RGB")
        dst = os.path.join(outdir, name + ".jpg")
        im.save(dst, "JPEG", quality=QUALITY, optimize=True)  # no exif/icc passed: stripped
        dup = None
        if a.dedupe_against:
            other = os.path.join(a.out, a.dedupe_against, name + ".jpg")
            if os.path.exists(other) and sha(other) == sha(dst):
                os.remove(dst)
                dup = f"{a.dedupe_against}/{name}.jpg"
                dst = other
        rows[name] = {
            "src_file": fn, "src_sha256": sha(src), "src_size": [w0, h0],
            "web_file": dup or f"{a.column}/{name}.jpg", "web_sha256": sha(dst),
            "web_size": list(im.size), "web_bytes": os.path.getsize(dst),
        }
        if dup:
            rows[name]["same_web_copy_as"] = dup
    with open(os.path.join(outdir, "manifest.json"), "w") as f:
        json.dump(rows, f, indent=1, sort_keys=True)
    print(f"{a.column}: {len(rows)} web copies")


if __name__ == "__main__":
    sys.exit(main())
