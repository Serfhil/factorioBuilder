import { RecoveryBoundary } from "./components/RecoveryBoundary";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

const status = document.querySelector<HTMLMetaElement>('meta[name="factorio-data"]')?.content;

function Setup() {
  return <main className="setup">
    <h1>{status === "missing" ? "Дамп Factorio не найден" : "Дамп найден. Создайте модель"}</h1>
    <p>Планировщику нужны рецепты и машины из вашей игры. Данные останутся на компьютере.</p>
    <ol>
      {status === "missing" && <>
        <li>Включите нужные моды в Factorio и закройте игру. В Steam откройте свойства Factorio → «Общие» и добавьте <code>--dump-data</code> в параметры запуска. Для отдельной установки запустите <code>factorio.exe --dump-data</code>.</li>
        <li>Запустите игру и дождитесь выгрузки. Закройте игру, если она осталась открытой. Уберите параметр в Steam.</li>
        <li>Нажмите Win + R и откройте <code>%APPDATA%\Factorio\script-output</code>. Скопируйте <code>data-raw-dump.json</code> в папку <code>planner/data</code> внутри проекта. Создайте папку, если её нет.</li>
      </>}
      <li>В корне проекта рядом с <code>run.bat</code> откройте PowerShell и выполните команду с Python 3.10 или новее.
        <pre>python -I planner/importer/import_dump.py</pre>
        Значки необязательны. Как добавить их, описано в <code>planner/docs/README.md</code>.</li>
    </ol>
    {import.meta.env.PROD && <p>Для готовой сборки повторите <code>npm.cmd --prefix planner/app run build</code> после импорта.</p>}
    <button className="btn" onClick={() => location.reload()}>Проверить снова</button>
  </main>;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RecoveryBoundary>{status === "ready" ? <App /> : <Setup />}</RecoveryBoundary>
  </StrictMode>,
);
