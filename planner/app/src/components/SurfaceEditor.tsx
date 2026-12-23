import type { Surface } from '../core/types';
export function SurfaceEditor({ value, onChange, inherit, unsetLabel }: { value?: Surface; onChange: (value?: Surface) => void; inherit?: boolean; unsetLabel?: string }) {
  return <div className="surface-editor">
    <label>Поверхность <select aria-label="Тип поверхности" value={value?.kind ?? ''} onChange={e => onChange(e.target.value ? { name: value?.name ?? '', kind: e.target.value as Surface['kind'] } : undefined)}>
      <option value="">{unsetLabel ?? (inherit ? 'Как у фабрики' : 'Не задана (без проверки размещения)')}</option>
      <option value="ground">Планета / луна</option><option value="space">Орбита / космос</option>
    </select></label>
    {value && <label>Название <input aria-label="Название поверхности" value={value.name} placeholder={value.kind === 'ground' ? 'Наувис' : 'Орбита Наувиса'} onChange={e => onChange({ ...value, name: e.target.value })} /></label>}
  </div>;
}
