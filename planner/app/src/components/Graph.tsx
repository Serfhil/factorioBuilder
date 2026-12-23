import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon, useApp } from "./common";
import { NO_GROUP, targetTree, type FactoryFlows } from "../core/groups";
import type { Plan } from "../core/types";
import { fmt, toDisplay } from "../core/units";

/**
 * Граф фабрики: цели и подцели — блоки; слева сырьё и ввоз, справа продукты целей и побочные выходы
 * (излишки). Рёбра — потоки предметов между ними (из разнесения решения по группам), подписаны значками
 * и количествами. Колонки — по глубине зависимостей: поставщик левее потребителя.
 */

type NodeKind = "raw" | "group" | "out";
interface GNode {
  id: string; kind: NodeKind; item: string; label: string; sub?: boolean; col: number; x: number; y: number; h: number; amount?: number;
  rawIns?: { item: string; amount: number; deficit: boolean }[]; // режим «сырьё у потребителя»: входы из сырья внутри блока
}
type RawMode = "inline" | "column";
type Dir = "up" | "right"; // снизу вверх (сырьё внизу, цели наверху) или слева направо
const RAW_KEY = "se-planner.graph.raw";
const DIR_KEY = "se-planner.graph.dir";
const VGAP = 64;
const HGAP = 56; // между блоками в ряду: место для подписи бокового потока // между слоями при раскладке снизу вверх
const MARGIN = 48; // место у краёв для обратных дуг (поток из цели в её подцель)
const RAW_ROW_H = 20, RAW_PER_ROW = 2;
interface GEdge { from: string; to: string; items: { item: string; amount: number }[] }

const COL_W = 230, GROUP_W = 180, ITEM_W = 150, GROUP_H = 52, ITEM_H = 30, GAP = 14, PAD = 16;

export function FactoryGraph({ plan, flows, onFocus }: { plan: Plan; flows: FactoryFlows; onFocus: (id: string) => void }) {
  const { ix, unit } = useApp();
  // где рисовать сырьё: у каждого потребителя (без длинных линий через граф) или общим столбцом слева
  const [rawMode, setRawModeState] = useState<RawMode>(() => {
    try { return localStorage.getItem(RAW_KEY) === "column" ? "column" : "inline"; } catch { return "inline"; }
  });
  const setRawMode = (m: RawMode) => { setRawModeState(m); try { localStorage.setItem(RAW_KEY, m); } catch { /* ignore */ } };
  const [dir, setDirState] = useState<Dir>(() => {
    try { return localStorage.getItem(DIR_KEY) === "right" ? "right" : "up"; } catch { return "up"; }
  });
  const setDir = (d: Dir) => { setDirState(d); try { localStorage.setItem(DIR_KEY, d); } catch { /* ignore */ } };
  const [full, setFull] = useState(false); // граф на весь экран поверх страницы
  const dragged = useRef(false); // во весь экран: было перетаскивание — клик по блоку не считается
  const disp = (item: string, v: number) => {
    const d = toDisplay(v, unit, ix.m, ix.isFluid(item));
    return `${fmt(d.value)}${d.suffix}`;
  };

  const { nodes, edges, width, height } = useMemo(() => {
    const nodes = new Map<string, GNode>();
    const edgeMap = new Map<string, GEdge>();
    const addEdge = (from: string, to: string, item: string, amount: number) => {
      const k = from + "→" + to;
      const e = edgeMap.get(k) ?? { from, to, items: [] };
      const ex = e.items.find((x) => x.item === item);
      if (ex) ex.amount += amount; else e.items.push({ item, amount });
      edgeMap.set(k, e);
    };
    const groupIds = Object.keys(flows.groups).filter((g) => g !== NO_GROUP || plan.rows.some((r) => !r.owner));
    for (const g of groupIds) {
      const t = plan.targets.find((x) => x.id === g);
      nodes.set("g:" + g, { id: "g:" + g, kind: "group", item: t?.item ?? "", label: t ? ix.itemName(t.item) : "Без цели", sub: !!t?.parent, col: 0, x: 0, y: 0, h: GROUP_H,
        amount: t ? (t.parent ? flows.subRate[t.id] : t.rate) : undefined });
    }
    for (const g of groupIds) {
      const gf = flows.groups[g];
      for (const f of gf.inputs) for (const p of f.parts) {
        if ((p.party === "@raw" || p.party === "@deficit") && rawMode === "inline") {
          const n = nodes.get("g:" + g)!;
          (n.rawIns ??= []).push({ item: f.item, amount: p.amount, deficit: p.party === "@deficit" });
        } else if (p.party === "@raw" || p.party === "@deficit") {
          const id = "raw:" + f.item;
          if (!nodes.has(id)) nodes.set(id, { id, kind: "raw", item: f.item, label: ix.itemName(f.item), col: 0, x: 0, y: 0, h: ITEM_H, amount: 0 });
          nodes.get(id)!.amount! += p.amount;
          addEdge(id, "g:" + g, f.item, p.amount);
        } else if (nodes.has("g:" + p.party)) addEdge("g:" + p.party, "g:" + g, f.item, p.amount);
      }
      for (const f of gf.outputs) for (const p of f.parts) {
        if (p.party !== "@goal" && p.party !== "@surplus") continue;
        const id = (p.party === "@goal" ? "out:" : "by:") + f.item;
        if (!nodes.has(id)) nodes.set(id, { id, kind: "out", item: f.item, label: ix.itemName(f.item) + (p.party === "@surplus" ? " (побочный)" : ""), col: 0, x: 0, y: 0, h: ITEM_H, amount: 0 });
        nodes.get(id)!.amount! += p.amount;
        addEdge("g:" + g, id, f.item, p.amount);
      }
    }
    const edges = [...edgeMap.values()];
    for (const n of nodes.values()) {
      if (!n.rawIns?.length) continue;
      n.rawIns.sort((a, b) => b.amount - a.amount);
      n.h = GROUP_H + Math.ceil(n.rawIns.length / RAW_PER_ROW) * RAW_ROW_H + 4;
    }
    const first = rawMode === "inline" ? 0 : 1; // без отдельного сырья группы начинаются с нулевого слоя

    // слои по дереву целей: подцель ниже/левее своей цели (она её снабжает); продукты — последний слой.
    // Встречные потоки (сталь из цели в её подцель) рисуются отдельно.
    const depth = new Map<string, number>(targetTree(plan).map(({ t, depth: d }) => ["g:" + t.id, d]));
    const maxD = Math.max(0, ...depth.values());
    const maxG = maxD + 1;
    for (const n of nodes.values()) if (n.kind !== "raw") n.col = n.kind === "out" ? maxG + first : first + maxD - (depth.get(n.id) ?? 0);
    // сырьё — сразу под самым нижним своим потребителем, а не общим рядом: ракетное топливо,
    // которое нужно только спутнику, стоит рядом со спутником
    for (const n of nodes.values()) {
      if (n.kind !== "raw") continue;
      const cons = edges.filter((e) => e.from === n.id).map((e) => nodes.get(e.to)!.col);
      n.col = Math.max(0, (cons.length ? Math.min(...cons) : first) - 1);
    }

    const nLayers = Math.max(...[...nodes.values()].map((n) => n.col)) + 1;
    const layers: GNode[][] = Array.from({ length: nLayers }, () => []);
    for (const n of nodes.values()) layers[n.col].push(n);
    const up = dir === "up";
    // размер блока поперёк слоёв: ширина (снизу вверх) или высота (слева направо)
    const cross = (n: GNode) => (up ? (n.kind === "group" ? GROUP_W : ITEM_W) : n.h);
    const gapX = up ? HGAP : GAP;
    const center = new Map<string, number>(); // положение центра блока поперёк слоёв

    /*
     * Раскладка от целей к сырью: каждый блок встаёт как можно ближе к среднему положению тех, кого он
     * снабжает (подцели и сырьё — под своими целями), затем блоки слоя раздвигаются без наложений.
     * Так части графа группируются, и линии почти не пересекаются.
     */
    for (let li = nLayers - 1; li >= 0; li--) {
      const layer = layers[li];
      const want = (n: GNode) => {
        const to = edges.filter((e) => e.from === n.id && center.has(e.to)).map((e) => center.get(e.to)!);
        if (to.length) return to.reduce((p, q) => p + q, 0) / to.length;
        const fr = edges.filter((e) => e.to === n.id && center.has(e.from)).map((e) => center.get(e.from)!);
        return fr.length ? fr.reduce((p, q) => p + q, 0) / fr.length : NaN;
      };
      const desired = layer.map((n) => ({ n, d: want(n) }));
      // у кого не к чему тянуться — в конец, по убыванию количества
      desired.sort((p, q) => (isNaN(p.d) ? 1 : 0) - (isNaN(q.d) ? 1 : 0) || p.d - q.d || (q.n.amount ?? 0) - (p.n.amount ?? 0));
      let edge = -Infinity;
      const placed: { n: GNode; c: number; d: number }[] = [];
      for (const { n, d } of desired) {
        const half = cross(n) / 2;
        const target = isNaN(d) ? (edge === -Infinity ? half : edge + gapX + half) : d;
        const c = Math.max(target, edge === -Infinity ? -Infinity : edge + gapX + half);
        placed.push({ n, c, d: isNaN(d) ? c : d });
        edge = c + half;
      }
      // сдвигаем слой целиком так, чтобы в среднем блоки стояли там, где хотят (без нарушения порядка)
      const shift = placed.length ? placed.reduce((acc, x) => acc + (x.d - x.c), 0) / placed.length : 0;
      for (const x of placed) center.set(x.n.id, x.c + shift);
    }
    const minC = Math.min(...[...nodes.values()].map((n) => center.get(n.id)! - cross(n) / 2));
    for (const n of nodes.values()) center.set(n.id, center.get(n.id)! - minC + (up ? PAD : PAD));

    let width: number, height: number;
    if (!up) {
      for (const n of nodes.values()) { n.x = MARGIN + n.col * COL_W; n.y = center.get(n.id)! - n.h / 2; }
      height = Math.max(...[...nodes.values()].map((n) => n.y + n.h)) + PAD;
      width = MARGIN + PAD + (nLayers - 1) * COL_W + ITEM_W;
    } else {
      for (const n of nodes.values()) n.x = center.get(n.id)! - cross(n) / 2;
      width = Math.max(...[...nodes.values()].map((n) => n.x + cross(n))) + PAD;
      const rowH = layers.map((l) => Math.max(0, ...l.map((n) => n.h)));
      let y = MARGIN;
      for (let li = nLayers - 1; li >= 0; li--) {
        if (!layers[li].length) continue;
        for (const n of layers[li]) n.y = y + (rowH[li] - n.h); // прижимаем к низу ряда: линии снизу ровнее
        y += rowH[li] + VGAP;
      }
      height = y - VGAP + MARGIN;
    }
    return { nodes, edges, width, height };
  }, [plan, flows, ix, rawMode, dir]);

  // вписываем граф в ширину панели (не мельче 60 %, дальше — прокрутка)
  const wrapRef = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(0);
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setAvail(el.clientWidth));
    ro.observe(el);
    setAvail(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const scale = avail > 0 ? Math.max(0.6, Math.min(1, (avail - 2) / width)) : 1;
  const w = (n: GNode) => (n.kind === "group" ? GROUP_W : ITEM_W);
  // точки входа/выхода ребра и кривая: слева направо — от правого края к левому; снизу вверх — от верха к низу
  // вид ребра при раскладке снизу вверх: обычное (вверх), в своём ряду (вбок), встречное (вниз — по правому краю)
  const kind = (a: GNode, b: GNode): "fwd" | "side" | "back" =>
    dir === "right" ? (b.x > a.x ? "fwd" : "back") : a.col === b.col ? "side" : b.col > a.col ? "fwd" : "back";
  const anchors = (a: GNode, b: GNode) => {
    if (dir === "right") return { x1: a.x + w(a), y1: a.y + a.h / 2, x2: b.x, y2: b.y + b.h / 2 };
    const k = kind(a, b);
    if (k === "fwd") return { x1: a.x + w(a) / 2, y1: a.y, x2: b.x + w(b) / 2, y2: b.y + b.h };
    if (k === "side") return a.x < b.x
      ? { x1: a.x + w(a), y1: a.y + a.h / 2, x2: b.x, y2: b.y + b.h / 2 }
      : { x1: a.x, y1: a.y + a.h / 2, x2: b.x + w(b), y2: b.y + b.h / 2 };
    // встречный (вниз): от низа поставщика к верху потребителя, со смещением от центра, чтобы не сливаться с входами
    return { x1: a.x + w(a) * 0.75, y1: a.y + a.h, x2: b.x + w(b) * 0.75, y2: b.y };
  };
  const curve = (a: GNode, b: GNode) => {
    const { x1, y1, x2, y2 } = anchors(a, b);
    if (dir === "right") {
      const dx = Math.max(60, Math.abs(x2 - x1) / 2); // встречный поток — петля наружу
      return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
    }
    const k = kind(a, b);
    if (k === "fwd") {
      const dy = Math.max(30, Math.abs(y1 - y2) / 2);
      return `M${x1},${y1} C${x1},${y1 - dy} ${x2},${y2 + dy} ${x2},${y2}`;
    }
    if (k === "side") {
      const mx = (x1 + x2) / 2;
      return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
    }
    const dy = Math.max(30, Math.abs(y2 - y1) / 2); // встречный: вниз, пунктиром
    return `M${x1},${y1} C${x1},${y1 + dy} ${x2},${y2 - dy} ${x2},${y2}`;
  };
  const labelAt = (a: GNode, b: GNode) => {
    const { x1, y1, x2, y2 } = anchors(a, b);
    // встречный поток — подпись ближе к поставщику, чтобы не лечь на подпись прямого потока той же пары
    const t = dir === "up" && kind(a, b) === "back" ? 0.22 : 0.5;
    return { left: x1 + (x2 - x1) * t, top: y1 + (y2 - y1) * t };
  };

  if (!plan.targets.length) return <div className="empty">Добавьте цель — здесь появится граф её подсистем.</div>;
  const canvas = (
    <>
        <svg width={width} height={height} className="graph-edges">
          {edges.map((e) => {
            const a = nodes.get(e.from)!, b = nodes.get(e.to)!;
            return <path key={e.from + e.to} d={curve(a, b)} className={"edge" + (b.kind === "out" && b.id.startsWith("by:") ? " by" : "") + (kind(a, b) === "back" ? " back" : "")} />;
          })}
        </svg>
        {[...nodes.values()].map((n) => (
          n.kind === "group" ? (
            <button key={n.id} className={"gnode group" + (n.sub ? " sub" : "")} style={{ left: n.x, top: n.y, width: GROUP_W, height: n.h }}
              onClick={() => { if (dragged.current) return; if (n.id !== "g:" + NO_GROUP) { setFull(false); onFocus(n.id.slice(2)); } }} title="Открыть эту часть фабрики">
              <span className="gnode-head">
                <Icon path={ix.m.items[n.item]?.icon} size={28} />
                <span className="gnode-text">
                  <span className="gnode-name">{n.label}</span>
                  <span className="muted small">{n.sub ? "подцель" : "цель"}{n.amount !== undefined ? ` · ${disp(n.item, n.amount)}` : ""}</span>
                </span>
              </span>
              {n.rawIns && n.rawIns.length > 0 && (
                <span className="gnode-raw" title={"Из сырья / ввоза:\n" + n.rawIns.map((r) => `${ix.itemName(r.item)}: ${disp(r.item, r.amount)}${r.deficit ? " (не хватает)" : ""}`).join("\n")}>
                  {n.rawIns.map((r) => (
                    <span key={r.item} className={"gnode-raw-item" + (r.deficit ? " bad" : "")}>
                      <Icon path={ix.m.items[r.item]?.icon} size={16} />{disp(r.item, r.amount)}
                    </span>
                  ))}
                </span>
              )}
            </button>
          ) : (
            <div key={n.id} className={"gnode item " + n.kind + (n.id.startsWith("by:") ? " by" : "")} style={{ left: n.x, top: n.y, width: ITEM_W, height: n.h }}
              title={`${n.label}: ${disp(n.item, n.amount ?? 0)}`}>
              <Icon path={ix.m.items[n.item]?.icon} size={20} />
              <span className="gnode-name small">{n.label}</span>
              <span className="small muted">{disp(n.item, n.amount ?? 0)}</span>
            </div>
          )
        ))}
        {edges.map((e) => {
          const a = nodes.get(e.from)!, b = nodes.get(e.to)!;
          if (a.kind === "raw" || b.kind === "out") return null; // у сырья и выходов количество — в самом узле
          const shown = e.items.sort((p, q) => q.amount - p.amount).slice(0, 3);
          return (
            <div key={"l" + e.from + e.to} className="edge-label" style={labelAt(a, b)}
              title={e.items.map((i) => `${ix.itemName(i.item)}: ${disp(i.item, i.amount)}`).join("\n")}>
              {shown.map((i) => <span key={i.item} className="edge-item"><Icon path={ix.m.items[i.item]?.icon} size={16} />{disp(i.item, i.amount)}</span>)}
              {e.items.length > 3 && <span className="muted">+{e.items.length - 3}</span>}
            </div>
          );
        })}
    </>
  );
  const tools = (
    <>
      <span className="seg" title="Направление графа">
        <button className={dir === "up" ? "active" : ""} onClick={() => setDir("up")} title="Сырьё внизу, цели наверху: удобно для больших фабрик">↑ снизу вверх</button>
        <button className={dir === "right" ? "active" : ""} onClick={() => setDir("right")} title="Сырьё слева, цели справа">→ слева направо</button>
      </span>
      <span className="muted small">Сырьё:</span>
      <span className="seg">
        <button className={rawMode === "inline" ? "active" : ""} onClick={() => setRawMode("inline")} title="Входные ресурсы — прямо в блоке, который их тратит: без длинных линий через граф">у потребителей</button>
        <button className={rawMode === "column" ? "active" : ""} onClick={() => setRawMode("column")} title="Входные ресурсы — отдельным рядом (снизу или слева), линии к потребителям">отдельно</button>
      </span>
    </>
  );
  return (
    <>
    <div className="graph-tools">
      {tools}
      <button className="btn small push-right" onClick={() => setFull(true)} title="Открыть граф поверх страницы: таскать мышью, колесо — масштаб. Esc — закрыть">⛶ На весь экран</button>
    </div>
    <div className="graph-wrap" ref={wrapRef}>
      <div style={{ width: width * scale, height: height * scale, margin: "0 auto" }}>
      <div className="graph" style={{ width, height, transform: `scale(${scale})`, transformOrigin: "0 0" }}>
        {canvas}
      </div>
      </div>
    </div>
    {full && createPortal(
      <FullView width={width} height={height} onClose={() => setFull(false)} dragged={dragged} tools={tools}>{canvas}</FullView>,
      document.body,
    )}
    </>
  );
}

/**
 * Граф на весь экран поверх страницы (сама страница не меняется): перетаскивание мышью,
 * колесо — масштаб вокруг курсора, «вписать» — весь граф в окно. Esc или ✕ — закрыть.
 */
function FullView({ width, height, onClose, dragged, tools, children }: {
  width: number; height: number; onClose: () => void; dragged: React.MutableRefObject<boolean>; tools: React.ReactNode; children: React.ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ x: 0, y: 0, z: 1 });
  const fit = () => {
    const el = boxRef.current;
    if (!el) return;
    const z = Math.min(1.5, Math.max(0.1, Math.min(el.clientWidth / width, el.clientHeight / height) * 0.95));
    setView({ z, x: (el.clientWidth - width * z) / 2, y: (el.clientHeight - height * z) / 2 });
  };
  useLayoutEffect(fit, [width, height]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  // колесо: масштаб вокруг курсора (обработчик не пассивный — чтобы не прокручивалась страница)
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const h = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      setView((v) => {
        const z = Math.min(3, Math.max(0.1, v.z * Math.exp(-e.deltaY * 0.0015)));
        return { z, x: mx - ((mx - v.x) * z) / v.z, y: my - ((my - v.y) * z) / v.z };
      });
    };
    el.addEventListener("wheel", h, { passive: false });
    return () => el.removeEventListener("wheel", h);
  }, []);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    dragged.current = false;
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!dragged.current && Math.abs(dx) + Math.abs(dy) > 4) {
      // сдвинули — это перетаскивание, не клик; захватываем указатель только теперь, чтобы клик по блоку работал
      dragged.current = true;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    }
    if (!dragged.current) return;
    setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
  };
  const onUp = () => { drag.current = null; setTimeout(() => { dragged.current = false; }, 0); };
  const zoom = (k: number) => {
    const el = boxRef.current;
    if (!el) return;
    const mx = el.clientWidth / 2, my = el.clientHeight / 2;
    setView((v) => {
      const z = Math.min(3, Math.max(0.1, v.z * k));
      return { z, x: mx - ((mx - v.x) * z) / v.z, y: my - ((my - v.y) * z) / v.z };
    });
  };
  return (
    <div className="graph-full" role="dialog" aria-label="Граф фабрики">
      <div className="graph-full-bar graph-tools">
        <b>Граф фабрики</b>
        {tools}
        <span className="spacer" />
        <span className="muted small">тащите мышью · колесо — масштаб</span>
        <span className="seg">
          <button onClick={() => zoom(1 / 1.25)} title="Мельче">−</button>
          <button onClick={fit} title="Вписать весь граф">{Math.round(view.z * 100)}%</button>
          <button onClick={() => zoom(1.25)} title="Крупнее">+</button>
        </span>
        <button className="btn small" onClick={onClose} title="Закрыть (Esc)">✕</button>
      </div>
      <div className="graph-full-box" ref={boxRef} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <div className="graph" style={{ width, height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})`, transformOrigin: "0 0" }}>
          {children}
        </div>
      </div>
    </div>
  );
}
