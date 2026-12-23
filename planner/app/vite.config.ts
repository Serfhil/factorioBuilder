import { defineConfig, type Plugin } from "vite";
import { comparisons } from "./comparisons";
import react from "@vitejs/plugin-react";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Листы атласа иконок с хешем в имени: браузер кеширует их навсегда, без перепроверки. */
const immutableAtlas = (): Plugin => ({
  name: "immutable-atlas",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url && /^\/atlas\/icons-.*\.webp/.test(req.url)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      next();
    });
  },
});

const localData = (): Plugin => ({
  name: "local-factorio-data",
  transformIndexHtml() {
    const has = (file: string) => existsSync(fileURLToPath(new URL(file, import.meta.url)));
    const status = !has("../data/data-raw-dump.json") ? "missing" :
      !has("public/model.json") ? "import" : "ready";
    return [{ tag: "meta", attrs: { name: "factorio-data", content: status } }];
  },
});

const builderRoute = "/blueprint-builder";
const builderDir = resolve(
  fileURLToPath(new URL(".", import.meta.url)),
  process.env.BLUEPRINT_BUILDER_DIR ?? "../../blueprint_builder",
);
const builderAssets = new Map([
  ["/visualizer.css", "text/css; charset=utf-8"],
  ["/visualizer.html", "text/html; charset=utf-8"],
  ["/js/builderCore.generated.js", "text/javascript; charset=utf-8"],
  ["/js/ui/searchClient.js", "text/javascript; charset=utf-8"],
  ["/js/ui/comparisonAnalysis.js", "text/javascript; charset=utf-8"],
  ["/js/ui/comparison.js", "text/javascript; charset=utf-8"],
  ["/js/ui/projectFile.js", "text/javascript; charset=utf-8"],
  ["/js/ui/transportView.js", "text/javascript; charset=utf-8"],
  ["/js/ui/sceneView.js", "text/javascript; charset=utf-8"],
  ["/js/ui/settings.js", "text/javascript; charset=utf-8"],
  ["/js/ui/recipeIcons.generated.js", "text/javascript; charset=utf-8"],
  ["/js/ui/visualizer.js", "text/javascript; charset=utf-8"],
]);

const emptyIcons = 'const recipeAtlas = {cols: 1, sheets: [], map: {}};';
const noIcons = (path: string) => path === "/js/ui/recipeIcons.generated.js" &&
  !existsSync(resolve(builderDir, "." + path));

const blueprintBuilder = (): Plugin => ({
  name: "blueprint-builder",
  configureServer(server) {
    server.middlewares.use(builderRoute, (req, res, next) => {
      const path = req.url?.split("?", 1)[0] ?? "";
      const mime = builderAssets.get(path);
      if (!mime) return next();
      if (noIcons(path)) {
        res.setHeader("Content-Type", mime);
        return res.end(emptyIcons);
      }
      void readFile(resolve(builderDir, "." + path)).then((contents) => {
        res.setHeader("Content-Type", mime);
        res.end(contents);
      }, () => {
        res.statusCode = 404;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end("Файл конструктора чертежей не найден. Проверьте расположение Blueprint Builder.");
      });
    });
  },
  generateBundle() {
    const paths = [...builderAssets.keys()];
    for (const path of paths) {
      this.emitFile({
        type: "asset",
        fileName: builderRoute.slice(1) + path,
        source: noIcons(path) ? emptyIcons : readFileSync(resolve(builderDir, "." + path)),
      });
    }
  },
});

export default defineConfig({
  plugins: [react(), localData(), immutableAtlas(), blueprintBuilder(),
    comparisons(fileURLToPath(new URL("../../output/comparisons/", import.meta.url)))],
  server: { port: 5173, open: false },
  test: { environment: "node", testTimeout: 20000 },
} as never);
