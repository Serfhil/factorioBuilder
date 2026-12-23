"""Запуск тестового сценария Factorio в изолированном каталоге."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


class SimulationError(Exception):
    """Игровой стенд не смог завершить проверку."""


def find_factorio(explicit):
    if explicit:
        candidates = [Path(explicit)]
    else:
        steam = Path(os.environ.get("ProgramFiles(x86)", "C:/Program Files (x86)"))
        candidates = [
            os.environ.get("FACTORIO_EXE"),
            shutil.which("factorio"),
            steam / "Steam/steamapps/common/Factorio/bin/x64/factorio.exe",
        ]
    for path in candidates:
        if path and Path(path).is_file():
            return Path(path).resolve()
    raise ValueError("Factorio не найден. Укажи --factorio или FACTORIO_EXE.")


def copy_mods(source, destination, data):
    destination.mkdir()
    if source is None:
        built_in = [{"name": "base", "enabled": True}]
        for manifest in sorted(data.glob("*/info.json")):
            name = manifest.parent.name
            if name not in {"base", "core"}:
                built_in.append({"name": name, "enabled": False})
        (destination / "mod-list.json").write_text(json.dumps({"mods": built_in}), encoding="utf-8")
        return
    manifest = source / "mod-list.json"
    enabled = {entry["name"] for entry in read_json(manifest)["mods"] if entry["enabled"]}
    for entry in source.iterdir():
        if entry.name in {"mod-list.json", "mod-settings.dat"}:
            shutil.copyfile(entry, destination / entry.name)
        elif entry.stem.rsplit("_", 1)[0] in enabled or entry.name in enabled:
            local = destination / entry.name
            if entry.is_dir():
                shutil.copytree(entry, local)
            elif entry.suffix == ".zip":
                try:
                    os.link(entry, local)
                except OSError:
                    shutil.copyfile(entry, local)


def run_scenario(args, scenario_name, script, options, result_name, ticks, exchange=None):
    executable = find_factorio(args.factorio)
    data = executable.parent.parent.parent / "data"
    if not (data / "base").is_dir():
        raise ValueError(f"Рядом с Factorio отсутствуют игровые данные: {data}.")
    source = args.mods
    if source is None and not args.no_mods:
        appdata = os.environ.get("APPDATA")
        candidates = [Path(appdata) / "Factorio/mods"] if appdata else [Path.home() / ".factorio/mods"]
        candidates.append(data.parent / "mods")
        source = next((folder for folder in candidates if (folder / "mod-list.json").is_file()), None)

    with tempfile.TemporaryDirectory(prefix="factorio-test-") as directory:
        root = Path(directory)
        scenario = root / "scenarios" / scenario_name
        scenario.mkdir(parents=True)
        for folder in ("saves", "script-output", "temp", "archive", "config", "player-data"):
            (root / folder).mkdir()
        result_path = root / "script-output" / result_name
        result_path.touch()
        config = root / "config.ini"
        config.write_text(
            f"[path]\nread-data={data.as_posix()}\nwrite-data={root.as_posix()}\n",
            encoding="utf-8",
        )
        copy_mods(source, root / "mods", data)
        # Строка обмена содержит только символы Base64. JSON помещается в Lua
        # через строковый литерал с экранированием, без исполнения данных чертежа.
        params = json.dumps(options, ensure_ascii=False, separators=(",", ":"))
        header = f'local options_json = {json.dumps(params, ensure_ascii=False)}\n'
        if exchange is not None:
            header += f'local exchange = "{exchange}"\n'
        (scenario / "control.lua").write_text(header + script, encoding="utf-8")
        command = [
            str(executable), "--config", str(config), "--mod-directory", str(root / "mods"),
            "--no-log-rotation", "--test-scenario", scenario_name, "--test-ticks", str(ticks),
        ]
        process = subprocess.run(
            command, cwd=root, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            encoding="utf-8", errors="replace", timeout=args.timeout,
        )
        if args.log is not None:
            args.log.write_text(process.stdout, encoding="utf-8")
        if process.returncode or not result_path.stat().st_size:
            errors = [line.strip() for line in process.stdout.splitlines()
                      if any(word in line.lower() for word in ("error", "failed", "exception", "control.lua:"))]
            raise SimulationError(f"Сценарий Factorio завершился без результата ({process.returncode}). "
                                  + " | ".join(errors[-5:])[-1500:])
        return read_json(result_path)


