const paths = {
  import: "M12 15V3m-5 5 5-5 5 5M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
  export: "M12 3v12m-5-5 5 5 5-5M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
  settings: "M3 6h3m5 0h10M3 18h10m5 0h3M3 12h10m5 0h3M11 6a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM18 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM18 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z",
  tune: "M3 7h4m5 0h9M3 17h9m5 0h4M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM17 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  cube: "M12 2 3 7v10l9 5 9-5V7Zm0 20V12l9-5M3 7l9 5m-4.5-7.5 9 5",
  layers: "m2 7 10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5",
  copy: "M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Zm6-3a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2",
  left: "m15 6-6 6 6 6",
  right: "m9 6 6 6-6 6",
  ccw: "M3 4v6h6M3 10a9 9 0 1 1 1 7",
  cw: "M21 4v6h-6m6 0a9 9 0 1 0-1 7",
  close: "M6 6l12 12M6 18 18 6",
  chart: "M4 20h17M6 16v-5m6 5V4m6 12V8",
  branches: "M4 9h5v6H4zM15 3h6v6h-6zM15 15h6v6h-6zM9 12h3m3-6h-3v12h3",
  list: "M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1",
  target: "M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM12 1v5m0 12v5M1 12h5m12 0h5m-9 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z",
  trash: "M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7",
  up: "M12 20V4m-6 6 6-6 6 6",
  down: "M12 4v16m-6-6 6 6 6-6",
  help: "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM9 9a3 3 0 1 1 4.3 2.7Q12 12.3 12 14m0 3v.2",
};

export function Glyph({ name, size = 16 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg className="glyph" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}

export function Brand() {
  return (
    <div className="brand">
      <svg width="32" height="32" viewBox="0 0 36 36" aria-hidden="true">
        <path fill="#ffb454" d="M18 1 33 9.5 18 18 3 9.5Z" />
        <path fill="#e88133" d="m3 12 14 8v6L8 21v3l9 5v6L3 27Z" />
        <path fill="#ff9f40" d="m33 12-14 8v15l14-8v-6l-9 5v-3l9-5Z" />
      </svg>
      SE Planner <span>0.3</span>
    </div>
  );
}
