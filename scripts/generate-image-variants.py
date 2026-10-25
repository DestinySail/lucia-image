"""Generate responsive AVIF/WebP variants for the oversized 4K background JPEGs.

The 4K originals are kept under `scripts/asset-originals/` (not shipped); the files in
`public/` become: a primary WebP, a primary AVIF, one or two smaller `srcset` WebPs, and
a *downscaled* JPEG fallback for browsers without WebP support.

Run: <python> scripts/generate-image-variants.py
"""
import shutil
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
BACKUP = ROOT / "scripts" / "asset-originals"

# stem -> config
#   primary: main WebP/AVIF size
#   extras:  smaller sizes for srcset  [(label, size), ...]
#   jpeg:    downscaled JPEG fallback size
PLAN = {
    "starfield-bg": dict(
        primary=(1920, 1080), webp=62, avif=40, jpeg=(1280, 720), jpeg_q=72, extras=[],
    ),
    "bg": dict(
        primary=(1920, 1080), webp=68, avif=45, jpeg=(1280, 720), jpeg_q=75,
        extras=[("1280", (1280, 720))],
    ),
    "bg-mobile": dict(
        primary=(1080, 1920), webp=68, avif=45, jpeg=(720, 1280), jpeg_q=75,
        extras=[("720", (720, 1280))],
    ),
}


def encode(image, stem, size, webp_q, avif_q):
    out = image if image.size == size else image.resize(size, Image.LANCZOS)
    webp = PUBLIC / f"{stem}.webp"
    avif = PUBLIC / f"{stem}.avif"
    out.save(webp, "WEBP", quality=webp_q, method=6)
    out.save(avif, "AVIF", quality=avif_q, speed=4)
    return webp, avif


def main():
    BACKUP.mkdir(parents=True, exist_ok=True)
    rows = []
    for stem, cfg in PLAN.items():
        src = PUBLIC / f"{stem}.jpg"
        if not src.exists():
            print(f"skip {stem}: missing {src}")
            continue

        backup = BACKUP / f"{stem}.jpg"
        if not backup.exists():
            shutil.copy2(src, backup)
        original_kb = backup.stat().st_size / 1024

        with Image.open(backup) as opened:
            image = opened.convert("RGB")

        webp, avif = encode(image, stem, cfg["primary"], cfg["webp"], cfg["avif"])
        rows.append((f"{stem}.webp", str(cfg["primary"]), webp.stat().st_size, original_kb))
        rows.append((f"{stem}.avif", str(cfg["primary"]), avif.stat().st_size, original_kb))

        for label, size in cfg["extras"]:
            w, a = encode(image, f"{stem}-{label}", size, cfg["webp"], cfg["avif"])
            rows.append((f"{stem}-{label}.webp", str(size), w.stat().st_size, None))
            rows.append((f"{stem}-{label}.avif", str(size), a.stat().st_size, None))

        # Replace the shipped JPEG with a downscaled fallback.
        image.resize(cfg["jpeg"], Image.LANCZOS).save(
            src, "JPEG", quality=cfg["jpeg_q"], optimize=True, progressive=True
        )
        rows.append((f"{stem}.jpg (fallback)", str(cfg["jpeg"]), src.stat().st_size, original_kb))

    print(f"{'file':30} {'size':>12} {'KB':>8} {'was KB':>8}")
    for name, size, got, before in rows:
        was = f"{before:.0f}" if before else "-"
        print(f"{name:30} {size:>12} {got/1024:>8.1f} {was:>8}")

    total = sum(p.stat().st_size for p in PUBLIC.iterdir() if p.suffix in {".jpg", ".webp", ".avif"})
    # Bytes a modern browser downloads for the landing page (AVIF path) and the gallery (starfield).
    print(f"\npublic/ image bytes total: {total/1024/1024:.2f} MB")
    print(f"originals moved to: {BACKUP}")


if __name__ == "__main__":
    main()
