"""Проверка меню обеих чертёжных на исходном плане и файлах проекта v1."""
import json
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
fixture = root / "Чертежи" / "test-fixtures" / "ground-science-build.json"


def verify(browser, engine):
    page = browser.new_page(viewport={"width": 1280, "height": 820})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto((root / "visualizer.html").as_uri() + f"?engine={engine}")
    get = page.locator

    def open_panel(name):
        get("#rulesButton").click()
        get(f'[aria-controls="{name}Panel"]').click()

    def project():
        with page.expect_download() as download:
            get("#exportProject").click()
        return json.loads(download.value.path().read_text(encoding="utf8"))

    def restore(data):
        get("#projectFile").set_input_files({"name": "test.json", "mimeType": "application/json",
                                             "buffer": json.dumps(data).encode()})

    def order():
        return get("#priorityList li").evaluate_all("rows => rows.map(row => row.dataset.key)")

    open_panel("scenario")
    tip = get("#scenarioTip")
    assert page.evaluate("""() => Object.entries(factoryScenarios).every(([step,methods]) =>
      methods.every(m=>scenarioHint(step,m.id).length>30))""")
    expect(get("#ruleGroups label:not([data-scenario-hint])")).to_have_count(0)
    expect(get("#scenarioFields option:not([data-scenario-hint])")).to_have_count(0)
    sections = get("#ruleGroups details")
    expect(sections).to_have_count(5)
    for index, section in enumerate(sections.all()):
        summary = section.locator("summary")
        summary.click()
        options = section.locator("input")
        total = options.count()
        expect(summary.locator(".ruleCount")).to_have_text(f"{total} из {total}")
        expect(options.last).to_be_in_viewport()
        label = section.locator("label").first
        label.hover()
        expect(tip).to_be_visible()
        expect(tip).to_have_text(label.get_attribute("data-scenario-hint"))
        expect(tip).to_be_in_viewport()
        summary.hover()
        expect(tip).to_be_hidden()
        groups = section.evaluate("""el => [...el.querySelectorAll("fieldset")].map(group =>
          [group.querySelector("legend").textContent,
           [...group.querySelectorAll("input[value]")].map(i=>i.value).filter(id=>!["network","alternating"].includes(id))]
        ).filter(([,ids])=>ids.length)""")
        assert all(title and title != "Другие способы" for title, _ in groups)
        select = get("#scenarioFields select").nth(index)
        assert select.evaluate("""el => [...el.querySelectorAll("optgroup")].map(g =>
          [g.label,[...g.children].map(o=>o.value)])""") == groups
        assert select.evaluate("""el => [...el.options].map(o=>o.value)""") == [
            "", "base", *(item for _, items in groups for item in items)]
        summary.click()
    expect(get("#ruleGroups .automaticOnly")).to_have_count(2)
    get('#ruleGroups [data-step="3"] summary').click()
    get('#ruleGroups [value="corridor"]').uncheck()
    expect(get('#ruleGroups [data-step="3"] .ruleCount')).to_have_text("6 из 7")
    expect(get('#ruleGroups [data-step="5"] .ruleCount')).to_have_text("2 из 3")
    expect(get('#scenarioFields option[value="corridor-power"]')).to_have_count(0)
    get('#ruleGroups [data-step="5"] summary').click()
    get('#ruleGroups label:has([value="corridor-power"])').hover()
    expect(tip).to_contain_text("Сначала включите")
    get("#rulesReset").click()
    expect(get('#ruleGroups [data-step="5"] .ruleCount')).to_have_text("3 из 3")
    expect(get('#scenarioFields option[value="corridor-power"]')).to_have_count(1)
    get('[aria-controls="searchPanel"]').click()
    route = get("#scenarioFields select").nth(3)
    method = "global-routing" if engine == 2 else "channels"
    option = route.locator(f'option[value="{method}"]')
    hint = option.get_attribute("data-scenario-hint")
    if page.evaluate("CSS.supports('appearance','base-select')"):
        route.click()
        option.hover()
        expect(tip).to_be_visible()
        expect(tip).to_have_text(hint)
        option.click()
    else:
        route.select_option(method)
    expect(route).to_have_value(method)
    expect(route).to_have_attribute("aria-description", hint)
    get("#rulesCancel").click()

    open_panel("priority")
    default = order()
    assert len(default) == engine + 4
    assert ("externalPorts" in default) == (engine == 2)
    get("#priorityList li").last.locator("button").first.click()
    page.keyboard.press("Escape")
    open_panel("priority")
    assert order() == default
    page.set_viewport_size({"width": 390, "height": 760})
    for tab in get("#settingsNav button").all():
        tab.click()
        assert get("#settingsContent").evaluate("el => el.scrollWidth <= el.clientWidth")
        expect(get("#rulesApply")).to_be_in_viewport()
    page.set_viewport_size({"width": 1280, "height": 820})
    get('[aria-controls="searchPanel"]').click()
    get("#scenarioLimit").fill("0")
    get('[aria-controls="displayPanel"]').click()
    get("#rulesApply").click()
    expect(get("#scenarioLimit")).to_be_focused()
    get("#scenarioLimit").fill("4")
    get("#rulesApply").click()
    get("#file").set_input_files(fixture)
    expect(get("#overview")).to_be_enabled()
    if engine == 1:
        get("#overview").click()
    open_panel("priority")
    for _ in default[1:]:
        get('li[data-key="turns"] button').first.click()
    custom = order()
    assert custom == ["turns", *default[:-1]]
    get("#rulesApply").click()
    expect(get("#assemblyWork")).to_be_hidden(timeout=90000)
    expect(get("#export")).to_be_enabled()
    applied = get("#appliedScenarioList dd[data-scenario-hint]")
    assert applied.count() >= 4
    get("#sceneDetails summary").first.click()
    applied.first.hover()
    expect(tip).to_be_visible()
    expect(tip).to_have_text(applied.first.get_attribute("data-scenario-hint"))
    get("#sceneDetails summary").first.click()
    saved = project()
    assert saved["settings"]["policy"]["priorities"] == custom
    assert saved["settings"]["scenarioLimit"] == "4"
    # Проверяем результат Worker через обычный снимок, не меняя работающую сцену.
    metrics = page.evaluate("data => decodeProjectLayouts(data.layouts).assemblyResult.accepted.map(x=>x.metrics)", saved)
    scores = [tuple(m.get(k, 0) for k in custom) for m in metrics]
    assert len(scores) > 1 and scores == sorted(scores), scores
    get("#nextVariant").click()
    selected = get("#variantStatus").inner_text()
    open_panel("display")
    get("#zones").uncheck()
    get("#rulesApply").click()
    expect(get("#assemblyWork")).to_be_hidden()
    expect(get("#variantStatus")).to_have_text(selected)
    page.reload()
    restore(saved)
    expect(get("#projectStatus")).to_have_text("Проект импортирован.")
    open_panel("priority")
    assert order() == custom
    get("#priorityReset").click()
    assert order() == default
    get("#rulesCancel").click()
    assert project()["settings"]["policy"]["priorities"] == custom
    saved["settings"]["policy"]["priorities"] = ["area"] * len(default)
    restore(saved)
    expect(get("#projectStatus")).to_contain_text("приоритеты")
    expect(get("#export")).to_be_enabled()
    del saved["settings"]["policy"]["priorities"]
    saved["view"]["details"][0] = True
    restore(saved)
    expect(get("#projectStatus")).to_have_text("Проект импортирован.")
    open_panel("priority")
    assert order() == default
    get("#rulesCancel").click()
    expect(get("#export")).to_be_enabled()
    assert not errors, errors
    print(f"Чертёжная {engine} — меню, отмена, поиск, импорт, порядок {scores}", flush=True)
    page.close()


with sync_playwright() as pw:
    options = {} if Path(pw.chromium.executable_path).exists() else {"channel": "chrome"}
    with pw.chromium.launch(headless=True, **options) as browser:
        for engine in (1, 2):
            verify(browser, engine)
