"""Проверка числа манипуляторов после импорта в отдельном сценарии Factorio."""
import json
import os
import re
import argparse
import shutil
import zipfile
from pathlib import Path
from scenario_runner import run_scenario
import tempfile
from types import SimpleNamespace

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("files", nargs="+", type=Path)
parser.add_argument("--ground-level", type=int, choices=range(8), default=7)
parser.add_argument("--remove-one", action="store_true", help="Контроль с одной снятой входной рукой на каждой космической мануфактуре")
args_cli = parser.parse_args()

source = Path(__file__).with_name("verify_scenario.lua").read_text(encoding="utf8")
marker = "local function finish_measurement()"
assert source.count(marker) == 1
source = source.replace(marker, marker + """
  result.stats = {}
  for _, entry in ipairs(placed) do
    local e = entry.entity
    if e.valid and (e.type=="furnace" or e.type=="assembling-machine") then
      local r=e.get_recipe()
      local key=r and r.name or e.name
      if not result.stats[key] then result.stats[key]={} end
      table.insert(result.stats[key], e.products_finished)
    end
  end
  result.arms = 0
  result.inputs = {}
  for _, entry in ipairs(placed) do
    if entry.entity.valid and entry.entity.type == "inserter" then
      result.arms = result.arms + 1
      local target = entry.entity.drop_target
      if target and target.valid and target.type == "assembling-machine" then
        local recipe = target.get_recipe()
        if recipe and recipe.name == "automation-science-pack" then
          local key = tostring(target.unit_number)
          result.inputs[key] = (result.inputs[key] or 0) + 1
        end
      end
    end
  end
""")
if args_cli.remove_one:
    # В контрольной копии меняется только подача пакетов, исходный экспорт сохраняется.
    point = "  if tick == options.warmup then"
    assert source.count(point) == 1
    source = source.replace(point, """
  if tick == 120 and options.surface == "space" then
    local removed = {}
    for _, entry in ipairs(placed) do
      local e = entry.entity
      if e.valid and e.type == "inserter" and e.drop_target then
        local machine = e.drop_target
        if machine.type == "assembling-machine" and machine.get_recipe() and
           machine.get_recipe().name == "automation-science-pack" and not removed[machine.unit_number] then
          removed[machine.unit_number] = true
          e.destroy()
        end
      end
    end
  end
""" + point)
with tempfile.TemporaryDirectory(prefix="bb-arms-") as temp:
    # Собираем профиль SE отдельно, пользовательский mod-list не изменяем.
    mods = Path(temp) / "mods"
    mods.mkdir()
    installed = Path(os.environ["APPDATA"]) / "Factorio/mods"
    names = {"base"}
    pending = ["space-exploration", "aai-loaders", "creative-mod"]
    while pending:
        name = pending.pop()
        if name in names:
            continue
        names.add(name)
        archives = installed.glob(name + "_*.zip")
        archive = max(archives, key=lambda f: tuple(map(int, f.stem.rsplit("_", 1)[1].split("."))))
        with zipfile.ZipFile(archive) as z:
            info = json.loads(z.read(next(n for n in z.namelist() if n.count("/") == 1 and n.endswith("/info.json"))))
        for dep in info.get("dependencies", []):
            if not dep.startswith(("?", "!", "(?)")):
                pending.append(dep.lstrip("~+ ").split()[0])
        os.link(archive, mods / archive.name)
    if (installed / "mod-settings.dat").is_file():
        shutil.copyfile(installed / "mod-settings.dat", mods / "mod-settings.dat")
    builtins = {"space-age", "quality", "elevated-rails", "recycler"}
    (mods / "mod-list.json").write_text(json.dumps({"mods": [
        dict(name=name, enabled=name in names) for name in sorted(names | builtins)]}))
    for filename in args_cli.files:
        p = json.loads(Path(filename).read_text(encoding="utf8"))
        if not re.fullmatch(r"0[A-Za-z0-9+/]+=*", p["str"]):
            raise ValueError("Некорректная строка обмена")
        args = SimpleNamespace(factorio=None, mods=mods, no_mods=False, log=None, timeout=240)
        options = dict(span=80, entities=p["entities"], surface=p["surface"],
                       warmup=3600, window=7200, limit=2, targets=["automation-science-pack"],
                       research=[f"inserter-capacity-bonus-{i}" for i in range(1, args_cli.ground_level + 1)] if p["surface"] == "ground" else [],
                       delivery=True)
        result = run_scenario(args, "check_arms", source, options,
                                       "verify-blueprint.json", 18120, p["str"])
        print(p["surface"], {key: result.get(key) for key in
              ("setup_error", "built", "arms", "inputs", "production", "delivery", "stats", "errors")}, flush=True)
        control = args_cli.remove_one and p["surface"] == "space"
        expected = [n - int(control) for n in p["inputs"]]
        assert result["built"] == p["entities"]
        assert result["arms"] == p["count"] - (len(expected) if control else 0)
        assert sorted(result["inputs"].values()) == sorted(expected)
        if control:
            assert [(e["code"], e["count"]) for e in result["errors"]] == [
                ("entity_removed_during_run", len(expected))]
            assert max(result["delivery"]["automation-science-pack"]) < 1200
        else:
            assert not result["errors"]
            assert min(result["delivery"]["automation-science-pack"]) >= 1200
