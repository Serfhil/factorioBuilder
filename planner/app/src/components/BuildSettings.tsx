import { resolveBuildDefaults } from "../core/build-defaults";
import type { BuildDefaultKey, BuildDefaults, Surface } from "../core/types";
import { Icon, useApp } from "./common";
import { SurfaceEditor } from "./SurfaceEditor";

const labels: Record<string, string> = {
  "transport-belt": "лента", "underground-belt": "подземная лента", splitter: "разделитель",
  "lane-splitter": "разделитель полос", loader: "загрузчик", "loader-1x1": "загрузчик",
};

export function BuildSettings({ value, belt, pump, surface, onSurface, onChange }: {
  value: BuildDefaults;
  belt: string | null;
  pump: string | null;
  surface?: Surface;
  onSurface: (surface?: Surface) => void;
  onChange: (key: BuildDefaultKey, names: string[]) => void;
}) {
  const { ix } = useApp();
  const catalog = ix.m.buildEntities ?? {};
  const options = resolveBuildDefaults(ix.m, value, belt, pump, surface);
  const item = (name: string) => ix.m.items[catalog[name]?.items?.[0] ?? name];
  const itemName = (name: string) => item(name)?.name.ru ?? name;

  return (
    <section aria-label="Объекты для экспорта">
      <div className="build-surface">
        <SurfaceEditor value={surface} onChange={onSurface} unsetLabel="Из фабрики и строк" />
        <p className="muted small">Эта поверхность заменяет выбор фабрики и строк при расчёте и экспорте. Калькулятор подбирает совместимые машины и объекты.</p>
      </div>
      <p className="build-settings-hint muted small">Выберите один или несколько вариантов в каждой доступной категории.</p>
      <div className="build-settings-grid">
        {options.map(({ key, label, names, choices }) => {
          const saved = value[key] ?? [];
          const family = names.flatMap(name => catalog[name]?.family ?? []);
          const toggle = (name: string, checked: boolean) => {
            const selectedNames = checked ? [...names, name] : names.filter(n => n !== name);
            const otherSurfaces = saved.filter(n => !choices.includes(n));
            if (selectedNames.length) onChange(key, [...otherSurfaces, ...selectedNames]);
          };
          return (
            <fieldset key={key} className="build-setting" data-category={key}>
              <legend>{label}</legend>
              {choices.length > 0 ? (
                <div className="build-setting-options">
                  {choices.map(name => {
                    const checked = names.includes(name);
                    const required = checked && names.length === 1;
                    return (
                      <label key={name} className="build-setting-option"
                        title={required && choices.length > 1 ? "Сначала выбери другой вариант" : undefined}>
                        <input type="checkbox" checked={checked} disabled={required} onChange={e => toggle(name, e.target.checked)} />
                        <Icon path={item(name)?.icon} size={20} />
                        <span>{itemName(name)}</span>
                      </label>
                    );
                  })}
                </div>
              ) : <span className="muted small">Нет вариантов для этой поверхности</span>}
              {family.length > 0 && <span className="build-setting-family muted small">
                {[...new Set(family.map(member => labels[catalog[member]?.category]).filter(Boolean))].join(" · ")}
              </span>}
            </fieldset>
          );
        })}
      </div>
    </section>
  );
}
