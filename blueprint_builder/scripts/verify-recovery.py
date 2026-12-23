"""Переключатели трёх способов трассировки и их сохранение в проекте."""
import base64
import json
import sys
from pathlib import Path
import zlib
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
fixture = root / "Чертежи" / "test-fixtures" / "kovarex-many-build.json"
with sync_playwright() as pw:
    options = {} if Path(pw.chromium.executable_path).exists() else {"channel": "chrome"}
    browser = pw.chromium.launch(headless=True, **options)
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    get = page.locator
    url = (root / "visualizer.html").as_uri()
    page.goto(url)
    expect(get('#ruleGroups [value="port-access"], #ruleGroups [value="remote-junctions"], #ruleGroups [value="grid-junctions"]')).to_have_count(0)
    page.goto(url + "?engine=2")
    get("#rulesButton").click()
    get('[aria-controls="scenarioPanel"]').click()
    get('#ruleGroups [data-step="4"] summary').click()
    get('#ruleGroups [value="port-access"]').uncheck()
    expect(get('#ruleGroups [value="remote-junctions"]')).to_be_checked()
    expect(get('#ruleGroups [value="grid-junctions"]')).to_be_checked()
    get("#rulesApply").click()
    get("#file").set_input_files(fixture)
    expect(get("#export")).to_be_enabled(timeout=60000)
    expect(get("#assemblyWork")).to_be_hidden(timeout=60000)
    get("#rulesButton").click()
    get('[aria-controls="searchPanel"]').click()
    route = get("#scenarioFields select").nth(3)
    expect(route.locator('[value="port-access"]')).to_have_count(0)
    expect(route.locator('[value="grid-junctions"]')).to_have_count(1)
    route.select_option("remote-junctions")
    get("#rulesApply").click()
    expect(get("#assemblyWork")).to_be_hidden(timeout=60000)
    expect(get("#export")).to_be_enabled(timeout=60000)
    with page.expect_download() as download:
        get("#exportProject").click()
    file = download.value.path()
    data = json.loads(file.read_text(encoding="utf8"))
    assert "port-access" in data["settings"]["policy"]["disabled"]
    page.reload()
    get("#projectFile").set_input_files(file)
    expect(get("#projectStatus")).to_have_text("Проект импортирован.")
    get("#rulesButton").click()
    expect(route).to_have_value("remote-junctions")
    get("#rulesCancel").click()
    get("#export").click()
    expect(get("#copyExchange")).to_be_enabled(timeout=15000)
    payload = get("#exchange").input_value()
    doc = json.loads(zlib.decompress(base64.b64decode(payload[1:])))
    assert doc["blueprint"]["entities"] and not errors, errors
    print("OK", len(doc["blueprint"]["entities"]))
    # Необязательный большой план без решения в обычном режиме.
    if len(sys.argv) > 1:
        page.reload()
        get("#file").set_input_files(Path(sys.argv[1]).resolve())
        expect(get("#tryGrid")).to_be_visible(timeout=480000)
        get("#tryGrid").click()
        get("#rulesButton").click()
        expect(route).to_have_value("grid-junctions")
        expect(get("#scenarioLimit")).to_have_value("2")
        expect(get("#scenarioVariants")).to_have_value("6")
        get("#rulesCancel").click()
        expect(get("#assemblyWork")).to_be_hidden(timeout=480000)
        expect(get("#export")).to_be_enabled()
        expect(get("#tryGrid")).to_be_hidden()
        get("#export").click()
        expect(get("#copyExchange")).to_be_enabled(timeout=30000)
        payload = get("#exchange").input_value()
        doc = json.loads(zlib.decompress(base64.b64decode(payload[1:])))
        assert doc["blueprint"]["entities"] and not errors, errors
        if len(sys.argv) > 2:
            reference = Path(sys.argv[2]).read_text(encoding="utf8")
            expected = json.loads(zlib.decompress(base64.b64decode(reference[1:])))
            assert expected["blueprint"]["entities"] == doc["blueprint"]["entities"]
        print("OK grid-junctions", len(doc["blueprint"]["entities"]))
    browser.close()
