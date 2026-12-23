# Разработка Blueprint Builder

[Руководство](../README.md) · [Спецификация](../SPEC.md) · [Решения](../DECISIONS.md) · [План проверок](../PLAN.md) · [Текущий статус](../STATUS.md)

## Карта кода

[Граф каналов и расширение](../js/core/eda/globalRouting.js) · [Проверки графа](../js/tests/globalRouting.test.js) · [Внутренняя диагностика незавершённых связей](diagnose-routes.md)

В корне построителя находятся точка входа visualizer.html, стили visualizer.css, руководство и документы проекта. [scripts/](../scripts/) содержит сборку и проверки, [Чертежи/](../Чертежи/) — планы, [Виджеты/](../Виджеты/) — загружаемые конструкции.

| Каталог | Назначение |
| --- | --- |
| [js/core/plan](../js/core/plan/) | Входные данные, расчёт нагрузки по потокам плана, виджеты и замеры |
| [js/core/layout](../js/core/layout/) | Геометрия рядов, блоков, размещения и питания |
| [js/core/logistics](../js/core/logistics/) | Подача, маршруты и локальные улучшения |
| [js/core/eda](../js/core/eda/) | Планирование сети, синтез подключений и автоматические стратегии |
| [js/core/search](../js/core/search/) | Правила, [метрики и приоритеты](../js/core/search/metrics.js), сценарии и отбор вариантов |
| [js/core/validation](../js/core/validation/) | Проверки и кодирование результата |
| [js/ui](../js/ui/) | [Настройки](../js/ui/settings.js), [отрисовка](../js/ui/sceneView.js), обмен с Worker, проекты и действия пользователя |
| [js/tests](../js/tests/) | Тесты Node.js. Общая точка входа для тестов и утилит — [builderTestContext.js](../js/builderTestContext.js) |

### Основные модули

| Участок | Модули |
| --- | --- |
| Чтение [плана](../../planner/docs/build-plan.md) и баланс | [parser.js](../js/core/plan/parser.js), [productionFlows.js](../js/core/plan/productionFlows.js) |
| [Принципы второй чертёжной](principles.md) | [networkPlanner.js](../js/core/eda/networkPlanner.js), [edaChannels.js](../js/core/eda/edaChannels.js), [cellSynthesis.js](../js/core/eda/cellSynthesis.js), [edaSearch.js](../js/core/eda/edaSearch.js), [exportCheck.js](../js/core/validation/exportCheck.js) |
| [Плотные ряды и трассировка](../../output/2026-12-16-dense/REPORT.md) | [edaHighRate.js](../js/core/eda/edaHighRate.js), [edaMultiRow.js](../js/core/eda/edaMultiRow.js), [edaCycleRow.js](../js/core/eda/edaCycleRow.js), [edaRouting.js](../js/core/eda/edaRouting.js) |
| Ряды, блоки, передача | [rowBuilder.js](../js/core/layout/rowBuilder.js), [recipeBlock.js](../js/core/layout/recipeBlock.js), [directTransfer.js](../js/core/layout/directTransfer.js) |
| Поиск и размещение | [scenarioSearch.js](../js/core/search/scenarioSearch.js), [factoryScenarios.js](../js/core/search/factoryScenarios.js), [factoryOptimizer.js](../js/core/search/factoryOptimizer.js) |
| Трассы, питание, локальные улучшения | [router.js](../js/core/logistics/router.js), [factorySupply.js](../js/core/logistics/factorySupply.js), [powerPlacer.js](../js/core/layout/powerPlacer.js), [localLogistics.js](../js/core/logistics/localLogistics.js) |
| Проверка и экспорт | [validator.js](../js/core/validation/validator.js), [exporter.js](../js/core/validation/exporter.js) |

[Описание алгоритма](algorithm.md) объясняет выбор вариантов, ограничения и метрики. [Спецификация](../SPEC.md) фиксирует требования и критерии приёмки.

## Браузерная сборка

[visualizer.html](../visualizer.html) использует [оформление](../visualizer.css), [готовое ядро](../js/builderCore.generated.js), [фоновый поиск](../js/ui/searchClient.js), [сохранение проектов](../js/ui/projectFile.js), [сохранение сравнений](../js/ui/comparison.js), [анализ пар](../js/ui/comparisonAnalysis.js) и [интерфейс](../js/ui/visualizer.js). Для запуска с диска оставьте `visualizer.css` рядом с HTML и сохраните структуру папки `js/`. Браузеру нужна поддержка Web Worker и Blob URL.

Список модулей ядра задаёт [build-core.js](../scripts/build-core.js). После правок исходников выполните из `blueprint_builder/` команду `node scripts/build-core.js`. Сгенерированный файл пересобирается целиком. Затем выполните [проверки](../PLAN.md). Ресурсы для запуска через планировщик перечислены в [конфигурации Vite](../../planner/app/vite.config.ts).

### Значки рецептов

[Индекс значков](../js/ui/recipeIcons.generated.js) сопоставляет ключи рецептов и предметов с координатами в [атласе планировщика](../../planner/app/public/atlas/). После обновления атласа из каталога построителя выполните `node scripts/build-icon-index.js`. Индекс нужен при загрузке с диска, где браузер ограничивает чтение JSON. Адреса изображений из плана не используются. Если листы недоступны, у рецепта остаются название и контурная метка.

[Проверка интерфейса](../scripts/verify-interface.py) запускается командой `python scripts/verify-interface.py`. После сборки планировщика ключ `--dist` добавляет проверку собранной версии. Для обеих чертёжных проверяются значки, длинные названия, настройки, сравнение и отсутствие горизонтальной прокрутки на 12 ширинах от 320 до 1440 пикселей.

### Настройки и проверка сборки

Применённые параметры хранятся отдельно от полей диалога. Файл проекта v1 содержит порядок в `settings.policy.priorities`. В [политике плана](../js/core/search/scenarioPolicy.js) он проверяется как перестановка всех критериев текущего движка. Отсутствующее поле даёт исходный порядок. При смене порядка создаётся новый поиск. Отрисовка и экспорт читают применённые настройки, в том числе пока открыто меню.

Из каталога построителя выполните следующие проверки. Браузерные сценарии используют Python Playwright и Chromium либо Chrome.

```powershell
node scripts/build-core.js --check
node --test "js/tests/*.test.js"
python scripts/verify-settings.py
python scripts/verify-profiles.py
python scripts/verify-recovery.py
python scripts/verify-ui.py Чертежи/fluid-example-build.json Чертежи/test-fixtures/ground-science-build.json
```

Без аргументов verify-ui.py требует успешного экспорта каждого файла *-build.json первой версией, включая сложные тестовые входы второй версии. Для проверки конкретных планов передайте их пути. При добавлении файлов интерфейса обновите HTML и список ресурсов Vite. [Автотест структуры](../js/tests/structure.test.js) проверяет состав обеих сборок.

## Сравнения

У каждого сохранения отдельный каталог. В режиме локального сервера имя включает время UTC, рецепт или `factory` и уникальный суффикс. Сначала прочитайте `comparison.json`. Формат 2 содержит сводку и отдельный список различий. Формат 1 читается той же утилитой без изменения файлов.

| Файл | Содержимое |
| --- | --- |
| `comparison.json` | Выбранная раскладка, параметры плана, ссылки на обе стороны, состав, совмещение и сводка различий |
| `changes.jsonl` | По одной записи на различие, без неизменённых объектов. Пустой файл означает отсутствие различий в проверенных полях. |
| `builder.json` и `user.json` | Распакованные документы Factorio. В `blueprint.entities` находятся имена, координаты, направления и оборудование. Сравнивайте относительное расположение, номера сущностей локальны для каждого документа. |
| `builder.txt` и `user.txt` | Строка текущей раскладки и вставленная строка пользователя. Их можно импортировать в Factorio. |
| `plan.json` | Входной план калькулятора с целями, потоками и прототипами |
| `blueprint-project.json` | Снимок построителя на момент открытия диалога. Открывается через «Импорт проекта». |

[Обработчик Vite](../../planner/app/comparisons.ts) принимает только локальные запросы с того же источника и записывает фиксированный набор файлов. Готовая папка публикуется после записи всех файлов. Автономная версия пишет в выбранный каталог, `comparison.json` создаётся последним. Размер каждой строки ограничен 16 МБ, распакованного чертежа — 64 МБ, запроса к серверу — 128 МБ.

### Чтение по участкам

Из корня проекта используйте [read-comparison.js](../scripts/read-comparison.js). В PowerShell замените имя папки на сохранённое.

```powershell
$pair = "output/comparisons/ИМЯ_ПАПКИ"
node blueprint_builder/scripts/read-comparison.js $pair
node blueprint_builder/scripts/read-comparison.js $pair --changes --limit 10
node blueprint_builder/scripts/read-comparison.js $pair --changes --name fast-inserter
node blueprint_builder/scripts/read-comparison.js $pair --near 12 8 3
```

1. В сводке `view` задаёт выбранный вид, `context` — цели и условия расчёта. `fullRecipeFlowsPerSecond` относится ко всему рецепту плана даже при просмотре одного ряда. `deltaByName` и `deltaByRecipe` показывают разность «пользователь минус построитель». Число объектов с явным рецептом не включает машины без поля `recipe`.
2. Проверьте `diff.alignment` и `diff.warnings`. Алгоритм подбирает перенос по совпадению прототипов и рецептов, проверяя до 12 кандидатов и нулевой сдвиг. К исходным координатам пользователя прибавляется `addToUser`. Общий поворот и отражение не компенсируются. При разных схемах или повторяющихся фрагментах привязка может быть неоднозначна.
3. `--changes` выводит различия. `at` — центр в координатах построителя. Сравнение ведётся по месту, поэтому перемещение может выглядеть как удаление и добавление. `fields` перечисляет изменённые поля в той же позиции. `index` с нуля указывает на запись массива `blueprint.entities` или `blueprint.tiles` соответствующей стороны. Для `wires` концы задаются координатами, именем и номером разъёма. Порядок концов и перенумерация сущностей не важны.
4. `--near X Y R` выбирает квадрат с центром X,Y и радиусом R по обеим осям. Без `--changes` выдаются полные данные объектов и тайлов с обеих сторон, включая неизменённые. `--name` фильтрует по точному имени прототипа. В выборках по умолчанию 30 записей. Для продолжения используйте `--skip` со значением `nextSkip`. Лимит страницы — 200 записей.
5. Метаданные книги, подписи всего чертежа и привязка к сетке не участвуют в сравнении. Различия в конфигурации объектов могут отражать способ сериализации. Пропускную способность и фактический выпуск проверяйте отдельно.

## Архив

- [Исходное техническое задание](archive/original-design.md) — первоначальные термины, механика и план поэтапной разработки.
- [Ранние версии](archive/early-development.md) — аудит, топливо, измерения и переход к фоновому поиску.
- [История проверок](archive/checks.md) — прежние метрики, игровые замеры и границы их применимости.
