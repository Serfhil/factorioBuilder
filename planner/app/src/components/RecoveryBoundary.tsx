import { Component, type ReactNode } from 'react';

/** A render failure must leave recovery and a raw backup download accessible. */
export class RecoveryBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(error: Error) { return { error: error.message }; }
  download = () => {
    try {
      const data = Object.fromEntries(['se-planner.project.v1', 'se-planner.project.v1.backup', 'se-planner.prefs.v1', 'se-planner.plan.v1'].map(key => [key, localStorage.getItem(key)]));
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a'); a.href = url; a.download = 'se-planner-recovery.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { this.setState({ error: 'Браузер не разрешил прочитать сохранения.' }); }
  };
  restore = () => {
    try {
      const backup = localStorage.getItem('se-planner.project.v1.backup');
      if (!backup) { this.setState({ error: 'Предыдущего сохранения нет. Скачайте данные для восстановления.' }); return; }
      // Keep the failing state for manual recovery; never silently discard it.
      localStorage.setItem('se-planner.project.v1.failed', localStorage.getItem('se-planner.project.v1') ?? '');
      localStorage.setItem('se-planner.project.v1', backup);
      window.location.reload();
    } catch { this.setState({ error: 'Не удалось восстановить сохранение: браузер запретил запись.' }); }
  };
  render() {
    if (!this.state.error) return this.props.children;
    return <main className="panel reliability-message" role="alert">
      <h2>Не удалось показать фабрику</h2>
      <p>Скачайте сохранения перед восстановлением. Файл содержит исходные данные для восстановления вручную.</p>
      <p>{this.state.error}</p>
      <button className="btn" onClick={this.download}>Скачать данные для восстановления</button>{' '}
      <button className="btn" onClick={this.restore}>Восстановить предыдущее сохранение</button>{' '}
      <button className="btn" onClick={() => window.location.reload()}>Перезагрузить</button>
    </main>;
  }
}
