// Factorio 2.1.25, сборка 88022. Space Exploration 0.7.64 и активные моды из локального профиля.
// Каждый опыт проведён через --test-scenario на отдельной поверхности, с отдельной лентой длиной 37 клеток.
// После разгона 1000 тиков измерены три последовательных окна по 12000 тиков.
// Размер пачки — наблюдавшийся максимум в руке. targetPickupCount — цель движка с учётом лимита.
// baseline — базовая вместимость без исследований и ручного лимита. 0 в overrideStackSize означает отсутствие лимита.
// Скорость передачи в предметах/с равна items * 60 / ticks.
const inserterMeasurements = [
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"both","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"both","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"near","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"near","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":false,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":750,"ticks":36000,"itemsPerWindow":[250,250,250],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":false,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":750,"ticks":36000,"itemsPerWindow":[250,250,250],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"both","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"both","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"near","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"near","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":706,"ticks":36000,"itemsPerWindow":[235,235,236],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":false,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":750,"ticks":36000,"itemsPerWindow":[250,250,250],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
  {"arm":"long-handed-inserter","belt":"se-space-transport-belt","input":false,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":750,"ticks":36000,"itemsPerWindow":[250,250,250],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.02,"extensionSpeed":0.05,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"both","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"both","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"near","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"near","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1565,"ticks":36000,"itemsPerWindow":[522,522,521],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1565,"ticks":36000,"itemsPerWindow":[522,522,521],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":false,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1500,"ticks":36000,"itemsPerWindow":[500,500,500],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":false,"side":"west","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1500,"ticks":36000,"itemsPerWindow":[500,500,500],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"both","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"both","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"near","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"near","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1687,"ticks":36000,"itemsPerWindow":[562,563,562],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1565,"ticks":36000,"itemsPerWindow":[522,522,521],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":true,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1565,"ticks":36000,"itemsPerWindow":[522,522,521],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные плиты с прямой северной ленты в сборочный автомат 3 с рецептом железной шестерни. Выбранные полосы непрерывно пополнялись у входа, входной инвентарь освобождался каждый тик."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":false,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":0,"baseline":true,"targetPickupCount":1,"beltSpeed":0.09375,"items":1500,"ticks":36000,"itemsPerWindow":[500,500,500],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
  {"arm":"bulk-inserter","belt":"se-space-transport-belt","input":false,"side":"east","supplyLanes":"far","handSize":1,"overrideStackSize":1,"baseline":false,"targetPickupCount":1,"beltSpeed":0.09375,"items":1500,"ticks":36000,"itemsPerWindow":[500,500,500],"factorioVersion":"2.1.25","spaceExplorationVersion":"0.7.64","rotationSpeed":0.04,"extensionSpeed":0.1,"notes":"Железные шестерни из выходного инвентаря сборочного автомата 3 на дальнюю полосу прямой северной ленты. Выходной инвентарь пополнялся, предметы считались на дальнем конце ленты."},
];

// Для железных плит на повёрнутом конце скоростной ленты пакетная рука
// передала в худшем окне 2149 плит на уровне 5 и 2860 на уровне 7.
// Три окна по 200 секунд на каждой стороне, Factorio 2.1.25 / SE 0.7.64.
// Профиль archive/legacy/tools/inserter_rates.json для предметов на прямой ленте.
// Строка уровня содержит минимумы входа и выхода за окно, затем размеры пачки.
// Для входа берём худший результат среди подачи на ближней, дальней и обеих полосах.
const inserterResearchProfile = {
  "version": "2.1.25",
  "belts": {
    "express-transport-belt": 0.09375,
    "se-space-transport-belt": 0.09375
  },
  "arms": {
    "inserter": {
      "rotationSpeed": 0.014000000000000002,
      "extensionSpeed": 0.035,
      "pickup": [0, -1],
      "drop": [0, 1.2],
      "rates": {
        "express-transport-belt": [
          [52, 51, 1, 1],
          [52, 51, 1, 1],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [135, 150, 3, 3]
        ],
        "se-space-transport-belt": [
          [52, 51, 1, 1],
          [52, 51, 1, 1],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [104, 100, 2, 2],
          [135, 150, 3, 3]
        ]
      }
    },
    "fast-inserter": {
      "rotationSpeed": 0.04,
      "extensionSpeed": 0.1,
      "pickup": [0, -1],
      "drop": [0, 1.2],
      "rates": {
        "express-transport-belt": [
          [156, 150, 1, 1],
          [156, 150, 1, 1],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [399, 414, 3, 3]
        ],
        "se-space-transport-belt": [
          [156, 150, 1, 1],
          [156, 150, 1, 1],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [300, 288, 2, 2],
          [399, 414, 3, 3]
        ]
      }
    },
    "long-handed-inserter": {
      "rotationSpeed": 0.02,
      "extensionSpeed": 0.05,
      "pickup": [0, -2],
      "drop": [0, 2.2],
      "rates": {
        "express-transport-belt": [
          [70, 75, 1, 1],
          [70, 75, 1, 1],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [201, 216, 3, 3]
        ],
        "se-space-transport-belt": [
          [70, 75, 1, 1],
          [70, 75, 1, 1],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [140, 146, 2, 2],
          [201, 216, 3, 3]
        ]
      }
    },
    "bulk-inserter": {
      "rotationSpeed": 0.04,
      "extensionSpeed": 0.1,
      "pickup": [0, -1],
      "drop": [0, 1.2],
      "rates": {
        "express-transport-belt": [
          [156, 150, 1, 1],
          [300, 288, 2, 2],
          [399, 414, 3, 3],
          [552, 496, 4, 4],
          [580, 561, 5, 5],
          [784, 680, 7, 7],
          [855, 769, 9, 9],
          [990, 825, 11, 11]
        ],
        "se-space-transport-belt": [
          [156, 150, 1, 1],
          [300, 288, 2, 2],
          [399, 414, 3, 3],
          [552, 496, 4, 4],
          [580, 561, 5, 5],
          [784, 680, 7, 7],
          [855, 769, 9, 9],
          [990, 825, 11, 11]
        ]
      }
    }
  },
  "window": 60
};
