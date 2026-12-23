"use strict";

// file:// не позволяет прочитать atlas.json через fetch. В индекс входят
// только имена файлов и позиции значков, сами листы остаются в планировщике.
const fs=require("node:fs"),path=require("node:path");

function buildIconIndex() {
  const source=path.resolve(__dirname,"../../planner/app/public/atlas/atlas.json");
  const {cols,sheets,map}=JSON.parse(fs.readFileSync(source,"utf8"));
  const icons=Object.fromEntries(Object.entries(map).filter(([name])=>/^(item|fluid|recipe)\//.test(name)));
  return "// Сгенерировано командой node scripts/build-icon-index.js\n"+
    "const recipeAtlas="+JSON.stringify({cols,sheets,map:icons})+";\n";
}

if (require.main===module)
  fs.writeFileSync(path.resolve(__dirname,"../js/ui/recipeIcons.generated.js"),buildIconIndex());

module.exports={buildIconIndex};
