const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const {coreFiles}=require("../scripts/build-core");

module.exports=function createBuilderTestContext() {
  const context=vm.createContext({Blob,Response,CompressionStream,DecompressionStream,btoa,atob});
  for (const file of coreFiles)
    vm.runInContext(fs.readFileSync(path.join(__dirname,file),"utf8"),context,{filename:file});
  return context;
};
