import type { ReactNode } from "react";
import { Icon, ModuleSelect, PlacementBadge, useApp } from "./common";
import { moduleAllowed } from "../core/effects";
import { categoryHint, categoryLabel } from "../core/categories";
import type { ChainSettings } from "../core/types";

export function SettingsEditor({ value, onChange, categories, wide }: {
  wide?: boolean; // широкая раскладка (окно глобальных настроек): машины карточками в несколько колонок
  value: ChainSettings;
  onChange: (next: ChainSettings) => void;
  categories: { key: string; recipe: string }[];
}) {
  const { ix } = useApp();
  const allModules = Object.keys(ix.m.modules);
  const beacon = value.beacon.name ? ix.m.beacons[value.beacon.name] : null;
  const beaconModules = beacon ? allModules.filter((m) => moduleAllowed(ix.m.modules[m], beacon, null)) : [];
  const setBeacon = (b: Partial<ChainSettings["beacon"]>) => onChange({ ...value, beacon: { ...value.beacon, ...b } });
  return (
    <div className="settings">
      <Field label="Продуктивность буров" hint="Суммарный бонус исследований добычи. Складывается с продуктивностью модулей; действует только на буры и нефтяные вышки.">
        <span className="field">
          <input className="num" type="number" min={0} step={1} aria-label="Продуктивность буров, %"
            value={Math.round((value.miningProductivity ?? 0) * 1e8) / 1e6}
            onChange={(e) => {
              const percent = Number(e.target.value);
              onChange({ ...value, miningProductivity: Number.isFinite(percent) ? Math.max(0, percent) / 100 : 0 });
            }} />
        </span>
        <span className="muted small">% от исследований</span>
      </Field>
      <Field label="Модули" hint="Вставляется во все слоты каждой машины, где разрешён">
        <span className="field"><ModuleSelect title="Модуль" value={value.module} options={allModules} onChange={(m) => onChange({ ...value, module: m })} /></span>
        <span className="muted small" title="Если основной модуль в машину или рецепт нельзя (например, продуктивность в космический завод)">если нельзя:</span>
        <span className="field"><ModuleSelect title="Запасной модуль" value={value.moduleFallback} options={allModules} onChange={(m) => onChange({ ...value, moduleFallback: m })} /></span>
      </Field>
      <Field label="Маяк">
        <span className="field row-gap">
          <button className={"slot" + (!beacon ? " active" : "")} onClick={() => setBeacon({ name: null })} title="Без маяка">∅</button>
          {Object.keys(ix.m.beacons).map((bn) => (
            <button key={bn} className={"slot" + (bn === value.beacon.name ? " active" : "")} onClick={() => setBeacon({ name: bn })}
              title={`${ix.m.beacons[bn].name.ru}\nэффективность ${ix.m.beacons[bn].effectivity}, слотов ${ix.m.beacons[bn].moduleSlots}`}>
              <Icon path={ix.m.beacons[bn].icon} size={26} />
            </button>
          ))}
        </span>
      </Field>
      {beacon && (
        <Field label="">
          <span className="muted small">модуль в маяке</span>
          <ModuleSelect title="Модуль в маяке" value={value.beacon.module} options={beaconModules} onChange={(m) => setBeacon({ module: m })} />
          <Stepper value={value.beacon.count} onChange={(count) => setBeacon({ count })} title="Маяков на одну машину" />
        </Field>
      )}
      {categories.length > 0 && (
        <Field label="Машины" hint="Какую машину ставить для каждого типа рецептов">
          <div className={wide ? "set-machines-grid" : "set-machines-list"}>
            {categories.map(({ key, recipe }) => {
              const list = ix.machinesFor(recipe);
              const current = value.machines[key] && list.includes(value.machines[key]) ? value.machines[key] : list[list.length - 1];
              const hint = categoryHint(ix, key);
              return (
                <div key={key} className="set-card">
                  <div className="set-card-head" title={hint.full}>
                    <Icon path={ix.recipe(recipe).icon} size={18} />
                    <b>{categoryLabel(key)}</b>
                    {wide && <span className="muted">{hint.short}</span>}
                  </div>
                  <div className="set-row">
                  <span className="field row-gap">
                    {list.map((mn) => (
                      <button key={mn} className={"slot" + (mn === current ? " active" : "")}
                        onClick={() => onChange({ ...value, machines: { ...value.machines, [key]: mn } })}
                        title={`${ix.machine(mn).name.ru}\nскорость ${ix.machine(mn).speed}, слотов ${ix.machine(mn).moduleSlots}`}>
                        <Icon path={ix.machine(mn).icon} size={26} />
                      </button>
                    ))}
                  </span>
                  <PlacementBadge placement={ix.machine(current).placement} />
                  </div>
                </div>
              );
            })}
          </div>
        </Field>
      )}
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="set-row">
      <span className="set-label" title={hint}>{label}</span>
      {children}
    </div>
  );
}

export function Stepper({ value, onChange, title, min = 1 }: { value: number; onChange: (v: number) => void; title?: string; min?: number }) {
  return (
    <span className="stepper" title={title}>
      <button className="btn ghost" onClick={() => onChange(Math.max(min, value - 1))}>−</button>
      <span>×{value}</span>
      <button className="btn ghost" onClick={() => onChange(value + 1)}>+</button>
    </span>
  );
}

