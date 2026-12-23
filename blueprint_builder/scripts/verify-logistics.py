"""Проверка выбранной раскладки химпакетов и режима анализа."""
import sys
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
with sync_playwright() as driver:
    chromium = driver.chromium
    options = {} if Path(chromium.executable_path).exists() else {"channel": "chrome"}
    browser = chromium.launch(headless=True, **options)
    page = browser.new_page(viewport={"width": 1440, "height": 940})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.set_default_timeout(8000)
    page.goto((root / "visualizer.html").as_uri())
    loc = page.locator
    loc("#file").set_input_files(sys.argv[1] if len(sys.argv)>1 else root / "Чертежи/test-fixtures/chemical-science.json")
    loc('button[value="sulfur"]').click()
    loc("#turnRight").click()
    expect(loc("#angleValue")).to_have_text("270°")
    loc('button[value="chemical-science-pack"]').click()
    for _ in range(2):
        loc("#nextVariant").click()
    expect(loc("#variantStatus")).to_contain_text("3")
    loc("#overview").click()
    expect(loc("#export")).to_be_enabled(timeout=120000)
    loc("#nextVariant").click()
    loc("#analyze").click()
    print(loc("#analysis").inner_text(), flush=True)
    loc("#beforeRoutes").click()
    expect(loc("#export")).to_be_disabled()
    loc("#issueList button").filter(has_text="разделителя").first.click()
    expect(loc('#issueList button[aria-pressed="true"]')).to_have_count(1)
    for state in ("before", "after"):
        if state == "after":
            loc("#afterRoutes").click()
            expect(loc("#export")).to_be_enabled()
            expect(loc("#savedRoutes")).to_contain_text("зелёным")
        page.screenshot(path=Path(tempfile.gettempdir()) / ("logistics-" + state + ".png"))
    loc("#fit").click()
    loc("#assemblyStage").select_option("factory")
    expect(loc("#analysis")).to_be_hidden()
    loc("#assemblyStage").select_option("powered")
    expect(loc("#analysis")).to_be_visible()
    loc("#analyze").click()
    expect(loc("#analysis")).to_be_hidden()
    with page.expect_download() as download:
        loc("#exportProject").click()
    saved = download.value.path()
    if len(sys.argv)>2:
        download.value.save_as(sys.argv[2])
    loc("#projectFile").set_input_files(saved)
    expect(loc("#projectStatus")).to_contain_text("Проект импортирован")
    expect(loc("#variantStatus")).to_contain_text("Раскладка 2")
    loc("#analyze").click()
    expect(loc("#beforeRoutes")).to_be_visible()
    loc("#beforeRoutes").click()
    expect(loc("#issueList")).to_contain_text("разделителя")
    assert not errors, errors
    browser.close()
