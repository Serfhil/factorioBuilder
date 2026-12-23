"""Подсказки и линии общего визуализатора на планах обоих запусков."""
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

root = Path(__file__).resolve().parents[1]


def hover(page, condition):
    target = page.evaluate("""condition => {
        const e = scene.entities.find(e => Object.entries(condition).every(([k,v]) => e[k] === v));
        const r = canvas.getBoundingClientRect();
        return {x:r.left+canvas.clientLeft+ox+scale*e.x, y:r.top+canvas.clientTop+oy+scale*e.y,
                label:e.resource && itemLabel(e.resource), lanes:e.lanes && laneText(e)};
    }""", condition)
    page.mouse.move(target["x"], target["y"])
    return target


def check_ports(page):
    # Сравниваем ширину основания и кончика метки по пикселям холста.
    result = page.evaluate("""() => {
        const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        const ports=scene.entities.flatMap(e=>e.fluidPorts || []);
        return ports.map(p=>{
            const [dx,dy]=core.routeDirs[p.face/4];
            const rgb=p.input?[145,229,221]:[255,180,110];
            function width(distance) {
                let hits=0;
                for (let t=-.25;t<=.25;t+=.025) {
                    const x=Math.floor((ox+scale*(p.x+dx*distance-dy*t))*devicePixelRatio);
                    const y=Math.floor((oy+scale*(p.y+dy*distance+dx*t))*devicePixelRatio);
                    const start=(x+y*canvas.width)*4;
                    if (rgb.every((v,i)=>Math.abs(data[start+i]-v)<15)) hits++;
                }
                return hits;
            }
            return [p.face,p.input,width(.52),width(.74)];
        });
    }""")
    assert {row[1] for row in result} == {True, False}
    for face, inlet, outside, inside in result:
        base, tip = (outside, inside) if inlet else (inside, outside)
        assert base > tip and base >= 8, (face, inlet, base, tip)
    return {row[0] for row in result}


def check(page, engine, name, fluid):
    page.goto((root / "visualizer.html").as_uri() + f"?engine={engine}")
    page.locator("#file").set_input_files(next((root / "Чертежи").rglob(name)))
    expect(page.locator("#export")).to_be_enabled(timeout=60000)
    expect(page.locator("#assemblyWork")).to_be_hidden(timeout=90000)
    page.locator("#scene").scroll_into_view_if_needed()
    state = page.evaluate("JSON.stringify(scene.entities)")
    tip = page.locator("#resourceTip")
    cases = {"source": "вход", "sink": "выход"}
    if fluid:
        check_ports(page)
        cases.update(pipe="Труба", underground="Подземная труба")
    for kind, role in cases.items():
        hit = hover(page, {"kind": kind})
        expect(tip).to_be_visible()
        expect(tip.locator("strong")).to_have_text(hit["label"])
        if kind in ("source", "sink"):
            role = ("Труба" if fluid else "Сундук") + " · " + role
        expect(tip.locator("span")).to_have_text(role)
        assert page.evaluate("""() => {
            const c=canvas.getBoundingClientRect(), t=resourceTip.getBoundingClientRect();
            return t.left>=c.left && t.top>=c.top && t.right<=c.right && t.bottom<=c.bottom;
        }""")
    if fluid:
        assert page.evaluate("hoverHighlights(hoveredTransfer).length === 2")
        before = page.evaluate("scale")
        page.mouse.wheel(0, -350)
        page.wait_for_function("value => scale > value", arg=before)
        expect(tip.locator("strong")).to_have_text(hit["label"])
    else:
        page.locator("#sceneDetails summary").click()
        expect(page.locator("#inserterLegend span")).to_have_count(5)
        assert page.evaluate("""() => {
            const arm=scene.entities.find(e=>e.kind==="arm" && e.name==="bulk-inserter");
            const x=Math.floor((ox+scale*(arm.x-.27))*devicePixelRatio);
            const y=Math.floor((oy+scale*(arm.y-.27))*devicePixelRatio);
            const [r,g,b]=ctx.getImageData(x,y,1,1).data;
            const entry=[...document.querySelectorAll("#inserterLegend span")]
                .find(s=>s.textContent==="Массовый");
            return g>r && r>b && getComputedStyle(entry,"::before").backgroundColor===`rgb(${r}, ${g}, ${b})`;
        }""")
        page.locator("#sceneDetails summary").click()
        page.locator("#scene").scroll_into_view_if_needed()
        hover(page, {"kind": "arm"})
        assert page.evaluate("hoverHighlights(hoveredTransfer).every(([target])=>!!target)")
        hover(page, {"kind": "source", "resource": "coal"})
        expect(tip.locator("strong")).to_have_text("Уголь")
        bend = page.evaluate("""() => {
            const [e]=transportView().bends.keys();
            return {kind:e.kind,x:e.x,y:e.y};
        }""")
        hit = hover(page, bend)
        expect(tip).to_be_hidden()
        expect(page.locator("#detail")).to_contain_text(hit["lanes"])
    page.mouse.move(1, 1)
    expect(tip).to_be_hidden()
    assert page.evaluate("JSON.stringify(scene.entities)") == state
    page.locator("#export").click()
    expect(page.locator("#copyExchange")).to_be_enabled(timeout=15000)
    assert page.locator("#exchange").input_value().startswith("0")
    print(f"Чертежная {engine} · {name} — OK", flush=True)


with sync_playwright() as playwright:
    chromium = playwright.chromium
    options = {} if Path(chromium.executable_path).exists() else {"channel": "chrome"}
    browser = chromium.launch(headless=True, **options)
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    for mode in (1, 2):
        check(page, mode, "ground-science-build.json", False)
        check(page, mode, "fluid-example-build.json", True)
        page.locator("#recipes button").first.click()
        faces = set()
        for _ in range(4):
            page.locator("#turnRight").click()
            faces.update(check_ports(page))
        assert faces == {0, 4, 8, 12}
        print(f"Чертежная {mode} · метки портов при четырёх поворотах — OK", flush=True)
    browser.close()
    assert not errors, errors
