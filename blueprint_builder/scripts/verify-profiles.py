"""Профили, Worker, смена стратегий и переносимость сохранённого проекта."""
from pathlib import Path
import json
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
cases = root.parent / "output" / "2026-12-16-builder-audit" / "problems"

with sync_playwright() as pw:
    options = {} if Path(pw.chromium.executable_path).exists() else {"channel": "chrome"}
    browser = pw.chromium.launch(headless=True, **options)
    page = browser.new_page(viewport={"width": 1280, "height": 800})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto((root / "visualizer.html").as_uri())
    get = page.locator

    def apply():
        get("#rulesApply").click()

    def load(name):
        get("#file").set_input_files(cases / name / "plan-build.json")
        expect(get("#overview")).to_be_enabled()

    get("#file").set_input_files(cases / "beacon-double" / "plan-build.json")
    expect(get("#status")).to_contain_text("0 или 1")
    get("#rulesButton").click()
    get("#rulesProfile").select_option("custom")
    get("#allowMultiple").check()
    get('[aria-controls="scenarioPanel"]').click()
    get('#ruleGroups [data-step="3"] summary').click()
    get("#ruleGroups [value=corridor]").uncheck()
    expect(get("#ruleGroups [value=corridor-power]")).to_be_disabled()
    apply()
    expect(get("#overview")).to_be_enabled()
    get("#overview").click()
    expect(get("#export")).to_be_enabled(timeout=15000)
    expect(get("#assemblyWork")).to_be_hidden(timeout=15000)
    get("#rulesButton").click()
    get("#rulesProfile").select_option("se")
    apply()
    expect(get("#rulesError")).to_contain_text("0 или 1")
    get("#rulesCancel").click()
    expect(get("#export")).to_be_enabled()
    with page.expect_download() as saved:
        get("#exportProject").click()
    project = saved.value.path()
    data = json.loads(project.read_text(encoding="utf8"))
    assert data["settings"]["policy"]["disabled"] == ["corridor"]
    page.reload()
    get("#projectFile").set_input_files(project)
    expect(get("#projectStatus")).to_have_text("Проект импортирован.")
    get("#rulesButton").click()
    expect(get("#allowMultiple")).to_be_checked()
    expect(get("#ruleGroups [value=corridor]")).not_to_be_checked()
    get("#rulesCancel").click()
    load("rocket-control-single")
    expect(get("#export")).to_be_enabled()
    get("#overview").click()
    expect(get("#export")).to_be_enabled()
    get("#rulesButton").click()
    get("#rulesProfile").select_option("se")
    get('[aria-controls="scenarioPanel"]').click()
    get('#ruleGroups [data-step="1"] summary').click()
    get("#ruleGroups [value=shared-belt]").uncheck()
    apply()
    expect(get("#status")).to_contain_text("Рабочей раскладки")
    expect(get("#export")).to_be_disabled()
    expect(get("#scenarioFields option[value=shared-belt]")).to_have_count(0)
    get("#rulesButton").click()
    get('[aria-controls="scenarioPanel"]').click()
    get("#rulesReset").click()
    apply()
    expect(get("#export")).to_be_enabled()
    expect(get("#appliedScenarioList")).to_contain_text("Торцевая выгрузка")
    assert not errors, errors
    browser.close()
    print("Профили, зависимости, поиск и проект проверены")
