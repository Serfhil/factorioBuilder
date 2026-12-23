"""Оформление обеих чертёжных. С ключом --dist проверяет также веб-сборку."""
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
fixture = root / "Чертежи/test-fixtures/ground-science-build.json"
folders = [root]
if "--dist" in sys.argv:
    folders.append(root.parent / "planner/app/dist/blueprint-builder")


def check_width(page, width):
    page.set_viewport_size({"width": width, "height": 820})
    overflow = page.evaluate("""() => {
      const panels = document.querySelectorAll('html,header,main,.bar,aside,#recipes,dialog[open],#settingsContent');
      return [...panels].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.id || el.tagName);
    }""")
    assert not overflow, (width, overflow)


def check(browser, folder, engine):
    page = browser.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto((folder / "visualizer.html").as_uri() + f"?engine={engine}")
    get = page.locator
    check_width(page, 390)
    expect(get(".emptyRecipes")).to_be_visible()
    get("#file").set_input_files(fixture)
    expect(get("#overview")).to_be_enabled()
    expect(get(".emptyRecipes")).to_be_hidden()
    expect(get("#recipeCount")).to_have_text("4")
    expect(get("#recipes .recipeIcon.loaded")).to_have_count(4, timeout=15000)
    expect(get("#export")).to_be_enabled(timeout=30000)
    widths = [320, 360, 390, 480, 700, 800, 801, 900, 1040, 1101, 1280, 1440]
    for width in widths:
        check_width(page, width)
    get("#recipes button").last.click()
    expect(get("#recipes button").last).to_have_attribute("aria-pressed", "true")
    for width in reversed(widths):
        check_width(page, width)
    get("#rulesButton").click()
    for tab in get("#settingsNav button").all():
        tab.click()
        check_width(page, 390)
        expect(get("#rulesApply")).to_be_in_viewport()
    page.keyboard.press("Escape")
    get("#compare").click()
    expect(get("#copyBuilder")).to_be_enabled()
    check_width(page, 390)
    get("#closeComparison").click()
    assert not errors, errors
    print(f"{folder.name} · версия {engine} · {len(widths)} размеров окна · значки, настройки и сравнение проверены", flush=True)
    page.close()


with sync_playwright() as pw:
    options = {} if Path(pw.chromium.executable_path).exists() else {"channel": "chrome"}
    with pw.chromium.launch(headless=True, **options) as browser:
        for folder in folders:
            for engine in (1, 2):
                check(browser, folder, engine)
