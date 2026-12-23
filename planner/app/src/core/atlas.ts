/** Атлас иконок (importer/build_atlas.py): несколько листов WebP вместо тысяч отдельных PNG. */
export interface Atlas {
  px: number; // размер иконки на листе
  cols: number; // иконок в ряду листа
  sheets: string[];
  map: Record<string, number>; // путь иконки → сквозной номер
}

let atlas: Atlas | null = null;

/** Загружает атлас и сразу начинает качать листы. Без атласа интерфейс берёт отдельные PNG. */
export async function loadAtlas(url = "/atlas/atlas.json"): Promise<void> {
  try {
    const res = await fetch(url);
    if (!res.ok) return;
    const a = (await res.json()) as Atlas;
    a.sheets = a.sheets.map((s) => `/atlas/${s}`);
    for (const s of a.sheets) new Image().src = s; // прогрев кеша: листы качаются параллельно с моделью
    atlas = a;
  } catch {
    atlas = null;
  }
}

/** Стиль фона для иконки размера size или null, если её нет в атласе. */
export function atlasStyle(path: string, size: number): Record<string, string> | null {
  const i = atlas?.map[path];
  if (atlas == null || i === undefined) return null;
  const per = atlas.cols * atlas.cols;
  const j = i % per;
  return {
    backgroundImage: `url(${atlas.sheets[Math.floor(i / per)]})`,
    backgroundSize: `${atlas.cols * size}px auto`,
    backgroundPosition: `${-(j % atlas.cols) * size}px ${-Math.floor(j / atlas.cols) * size}px`,
  };
}
