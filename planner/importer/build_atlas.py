"""Атлас иконок: все иконки, на которые ссылается model.json, — в несколько листов WebP.

Запуск (из корня проекта; нужен Pillow, поэтому без -I):
    python importer/build_atlas.py

Читает:
    app/public/model.json
    app/public/icons/<kind>/<name>.png         — дамп иконок (--dump-icon-sprites), 64×64
Пишет:
    app/public/atlas/atlas.json     — {px, cols, sheets: [...], map: {путь иконки: номер}}
    app/public/atlas/icons-<i>-<хеш>.webp

Зачем: тысячи отдельных PNG браузер грузит сотнями запросов (по 6 параллельно) и при каждом
открытии перепроверяет у dev-сервера. Несколько листов с хешем в имени грузятся один раз.
"""
from __future__ import annotations

import hashlib
import io
import json
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ICONS = ROOT / "app" / "public" / "icons"
MODEL = ROOT / "app" / "public" / "model.json"
OUT = ROOT / "app" / "public" / "atlas"

PX = 48  # самый крупный значок в интерфейсе — 40 px; 48 — запас на масштаб экрана 125–150 %
COLS = 32  # лист 32×32 иконки = 1536×1536 px
QUALITY = 90


def referenced_icons(node, acc: set[str]) -> None:
    if isinstance(node, dict):
        for k, v in node.items():
            if k == "icon" and isinstance(v, str):
                acc.add(v)
            else:
                referenced_icons(v, acc)
    elif isinstance(node, list):
        for v in node:
            referenced_icons(v, acc)


def main() -> int:
    model = json.loads(MODEL.read_text(encoding="utf-8"))
    names: set[str] = set()
    referenced_icons(model, names)
    ordered = sorted(n for n in names if (ICONS / f"{n}.png").exists())
    missing = len(names) - len(ordered)

    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob("icons-*.webp"):
        old.unlink()

    per = COLS * COLS
    sheets: list[str] = []
    total = 0
    for s in range(0, len(ordered), per):
        chunk = ordered[s:s + per]
        rows = (len(chunk) + COLS - 1) // COLS
        sheet = Image.new("RGBA", (COLS * PX, rows * PX), (0, 0, 0, 0))
        for j, n in enumerate(chunk):
            im = Image.open(ICONS / f"{n}.png").convert("RGBA")
            if im.size != (PX, PX):
                im = im.resize((PX, PX), Image.LANCZOS)
            sheet.paste(im, ((j % COLS) * PX, (j // COLS) * PX))
        buf = io.BytesIO()
        sheet.save(buf, "WEBP", quality=QUALITY, alpha_quality=100, method=6)
        data = buf.getvalue()
        name = f"icons-{len(sheets)}-{hashlib.sha1(data).hexdigest()[:10]}.webp"
        (OUT / name).write_bytes(data)
        sheets.append(name)
        total += len(data)

    atlas = {"px": PX, "cols": COLS, "sheets": sheets, "map": {n: i for i, n in enumerate(ordered)}}
    (OUT / "atlas.json").write_text(json.dumps(atlas, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Атлас: {len(ordered)} иконок, {len(sheets)} лист(ов), {total // 1024} КБ"
          + (f"; нет файла у {missing}" if missing else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
