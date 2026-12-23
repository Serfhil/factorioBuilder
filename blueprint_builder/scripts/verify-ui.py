"""Проверка локального визуализатора в Chromium с помощью Python Playwright."""
import base64
import tempfile
import sys
import json
from pathlib import Path
import zlib

from playwright.sync_api import sync_playwright, expect


root = Path(__file__).resolve().parents[1]


def verify_export(page):
    page.locator("#export").click()
    expect(page.locator("#copyExchange")).to_be_enabled(timeout=15000)
    encoded = page.locator("#exchange").input_value()
    assert encoded.startswith("0")
    document = json.loads(zlib.decompress(base64.b64decode(encoded[1:])))
    assert document["blueprint"]["entities"]
    return encoded, document["blueprint"]


def verify_project(browser, plan):
    widget_count = len(list((root / "Виджеты").glob("*.txt")))
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    page.goto((root / "visualizer.html").as_uri())
    expect(page.locator("#exportProject")).to_be_disabled()
    page.locator("#rulesButton").click()
    page.locator('[aria-controls="widgetPanel"]').click()
    page.locator("#widgetFolder").set_input_files(root / "Виджеты")
    expect(page.locator("#widgetStatus")).to_contain_text(f"Загружено {widget_count}")
    page.locator("#rulesApply").click()
    page.locator("#file").set_input_files(plan)
    expect(page.locator("#overview")).to_be_enabled()
    page.locator("#rulesButton").click()
    page.locator("#inserterResearch").select_option("7")
    page.locator("#rulesApply").click()
    page.locator("#turnRight").click()
    angle = page.locator("#angleValue").inner_text()
    recipe = page.locator("#recipes button[aria-pressed=true]").inner_text()
    block, _ = verify_export(page)
    page.locator("#overview").click()
    expect(page.locator("#export")).to_be_enabled(timeout=60000)
    expect(page.locator("#assemblyWork")).to_be_visible()
    page.locator("#cancelAssembly").click()
    expect(page.locator("#assemblyWork")).to_be_hidden()
    verify_export(page)
    page.locator("#rulesButton").click()
    page.locator('[aria-controls="searchPanel"]').click()
    page.locator("#scenarioLimit").fill("6")
    page.locator("#rulesApply").click()
    expect(page.locator("#export")).to_be_enabled(timeout=60000)
    first, _ = verify_export(page)
    expect(page.locator("#assemblyWork")).to_be_hidden(timeout=90000)
    assert page.locator("#exchange").input_value() == first
    page.locator("#nextVariant").click()
    variant = page.locator("#variantStatus").inner_text()
    page.locator("#rulesButton").click()
    page.locator('[aria-controls="displayPanel"]').click()
    page.locator("#zones").uncheck()
    page.locator("#rulesApply").click()
    assembly, _ = verify_export(page)
    assert page.evaluate("""() => {
        const pole = {position:{x:1,y:2}}, other = {position:{x:3,y:4}};
        const saved = JSON.stringify(encodeProjectLayouts({entities:[pole,other], wires:[[pole,other]]}));
        const scene = decodeProjectLayouts(JSON.parse(saved));
        return scene.wires[0].every((end,index) => end === scene.entities[index]);
    }""")

    with page.expect_download() as download:
        page.locator("#exportProject").click()
    saved = download.value.path()
    document = json.loads(saved.read_text(encoding="utf-8"))
    assert document["plan"] == json.loads(plan.read_text(encoding="utf-8-sig"))
    assert len(document["widgets"]) == widget_count

    restored = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = []
    restored.on("pageerror", lambda error: errors.append(str(error)))
    restored.goto((root / "visualizer.html").as_uri())
    restored.locator("#projectFile").set_input_files(saved)
    expect(restored.locator("#projectStatus")).to_have_text("Проект импортирован.")
    expect(restored.locator("#overview")).to_have_attribute("aria-pressed", "true")
    expect(restored.locator("#variantStatus")).to_have_text(variant)
    restored.locator("#rulesButton").click()
    expect(restored.locator("#inserterResearch")).to_have_value("7")
    expect(restored.locator("#scenarioLimit")).to_have_value("6")
    expect(restored.locator("#widgetStatus")).to_contain_text(f"Загружено {widget_count}")
    assert not restored.locator("#zones").is_checked()
    restored.locator("#rulesCancel").click()
    assert verify_export(restored)[0] == assembly
    restored.locator("#previousVariant").click()
    restored.locator("#nextVariant").click()
    assert verify_export(restored)[0] == assembly
    restored.get_by_role("button", name=recipe, exact=True).click()
    expect(restored.locator("#angleValue")).to_have_text(angle)
    assert verify_export(restored)[0] == block

    restored.locator("#projectFile").set_input_files({
        "name": "invalid.json", "mimeType": "application/json",
        "buffer": b'{"format":"blueprint-builder-project","version":999}',
    })
    expect(restored.locator("#projectStatus")).to_contain_text("версия файла проекта не поддерживается")
    assert verify_export(restored)[0] == block
    assert not errors, errors
    print("Экспорт и импорт проекта", flush=True)


with sync_playwright() as playwright:
    chromium = playwright.chromium
    options = {} if Path(chromium.executable_path).exists() else {"channel": "chrome"}
    browser = chromium.launch(headless=True, timeout=15000, **options)
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    page.set_default_timeout(10000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    plans = [Path(arg) for arg in sys.argv[1:]] or sorted((root / "Чертежи").rglob("*-build.json"))
    for plan in plans:
        print("Проверяю", plan.name, flush=True)
        page.goto((root / "visualizer.html").as_uri())
        page.locator("#file").set_input_files(plan)
        expect(page.locator("#overview")).to_be_enabled()
        angle = page.locator("#angleValue")
        initial = angle.inner_text()
        page.locator("#turnRight").click()
        assert angle.inner_text() != initial
        page.locator("#turnLeft").click()
        assert angle.inner_text() == initial
        for _ in range(4):
            page.locator("#turnRight").click()
        assert angle.inner_text() == initial
        page.locator("#stage").select_option("column")
        verify_export(page)
        page.locator("#overview").click()
        page.locator("#cancelAssembly").click()
        page.locator("#retryAssembly").click()
        expect(page.locator("#export")).to_be_enabled(timeout=60000)
        expect(page.locator("#advantages")).to_be_visible()
        page.screenshot(path=Path(tempfile.gettempdir()) / ("bb04-" + plan.stem + ".png"))
        if page.locator("#nextVariant").is_visible():
            page.locator("#nextVariant").click()
            page.locator("#previousVariant").click()
        verify_export(page)
        print(plan.name, page.locator("#advantagesText").inner_text(), flush=True)
        if plan.name == "fluid-example-build.json":
            page.locator("#rulesButton").click()
            page.locator('[aria-controls="searchPanel"]').click()
            page.locator("#scenarioFields select").nth(2).select_option("direct")
            page.locator("#rulesApply").click()
            expect(page.locator("#extendedOffer")).to_be_visible()
            page.locator("#extendSearch").click()
            expect(page.locator("#status")).to_contain_text("расширенного поиска")
            expect(page.locator("#export")).to_be_disabled()
        assert not errors, errors
    verify_project(browser, root / "Чертежи" / "test-fixtures" / "ground-science-build.json")
    browser.close()
