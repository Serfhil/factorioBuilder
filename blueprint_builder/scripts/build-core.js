"use strict";

const fs=require("node:fs"),path=require("node:path");
const root=path.join(__dirname,"..","js");
const coreFiles=[
  "core/layout/geometry.js",
  "core/layout/connectivity.js",
  "core/plan/productionFlows.js",
  "core/search/metrics.js",
  "core/search/scenarioPolicy.js",
  "core/plan/parser.js",
  "core/plan/widgetCatalog.js",
  "core/validation/validator.js",
  "core/logistics/factoryLogistics.js",
  "core/plan/inserterMeasurements.js",
  "core/layout/pipeRuns.js",
  "core/layout/rowBuilder.js",
  "core/layout/recipeBlock.js",
  "core/layout/rowAlignment.js",
  "core/layout/throughBelts.js",
  "core/layout/beaconPlacer.js",
  "core/layout/packer.js",
  "core/logistics/factorySupply.js",
  "core/search/factoryOptimizer.js",
  "core/logistics/router.js",
  "core/logistics/remoteJunctions.js",
  "core/logistics/localLogistics.js",
  "core/layout/powerPlacer.js",
  "core/search/compactness.js",
  "core/search/layoutKey.js",
  "core/layout/sharedBeltScenario.js",
  "core/layout/directTransfer.js",
  "core/layout/productScenarios.js",
  "core/search/factoryScenarios.js",
  "core/eda/networkPlanner.js",
  "core/eda/edaChannels.js",
  "core/eda/cellSynthesis.js",
  "core/eda/edaMultiRow.js",
  "core/eda/edaCycleRow.js",
  "core/eda/edaHighRate.js",
  "core/eda/edaRouting.js",
  "core/eda/globalRouting.js",
  "core/eda/edaTerminals.js",
  "core/layout/doubleMix.js",
  "core/layout/compactBlock.js",
  "core/eda/edaSearch.js",
  "core/search/scenarioSearch.js",
  "core/validation/exportCheck.js",
  "core/validation/exporter.js"
];

function buildCoreSource() {
  const sources=coreFiles.map(file=>{
    const source=fs.readFileSync(path.join(root,file),"utf8").replace(/\r\n/g,"\n")
      .replace(/^\uFEFF/,"").replace(/^"use strict";\n+/,"").trimEnd();
    return "// "+file+"\n"+source;
  });
  return [
    "// Сгенерировано командой node scripts/build-core.js.",
    "function createBuilderCore() {",
    '  "use strict";',
    "",
    sources.join("\n\n"),
    "",
    "  return {",
    "    indexTiles, routeKey, routeDirs, isFluidTrack, hasSurfaceConnection,",
    "    edaCycleRows, edaHighRateRows, edaMultiRows, compactRecipeBlock,",
    "    defaultPriorities, customPriorities, productRows, scenarioProfiles, scenarioPolicy, scenarioEnabled, synthesizeCellRows, verifyExportScene, validateFinalScene,",
    "    analyzeLogistics, routeShape, RowGeometryConflict, alignedPortColumnVariants, blockBounds, buildOrientedBlock,",
    "    buildOrientedColumn, canAlignSolidPorts, compareScenarioMetrics, createScenarioSearch, factorioString,",
    "    factoryScenarios, layoutContinuations, layoutKey, pairedBeaconBlock, parsePlan, planFactoryNetwork,",
    "    readWidgetCatalog, recipeBlockVariants, scenarioRowPlan, rotateRecipeBlock, scenarioMetrics,",
    "    sharedBeltRowVariants, singleColumnVariants, widgetSideColumnVariants",
    "  };",
    "}",
    ""
  ].join("\n");
}

if (require.main===module) {
  const target=path.join(root,"builderCore.generated.js");
  const source=buildCoreSource();
  if (process.argv.includes("--check")) {
    if (!fs.existsSync(target) || fs.readFileSync(target,"utf8")!==source) {
      console.error("Обновите builderCore.generated.js командой node scripts/build-core.js.");
      process.exitCode=1;
    }
  } else {
    fs.writeFileSync(target,source);
  }
}

module.exports={buildCoreSource,coreFiles};
