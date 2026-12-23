import type { Plugin, Connect } from "vite";
import { mkdir, writeFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

const baseFiles = ["builder.txt", "user.txt", "builder.json", "user.json", "blueprint-project.json", "plan.json", "comparison.json"];
const maxBytes = 128 * 1024 * 1024;

// Only the local builder may save a package. No client-supplied paths or file names.
export function comparisons(root: string): Plugin {
  const install = ({ middlewares }: { middlewares: Connect.Server }) => {
    middlewares.use("/blueprint-builder/comparisons", async (req, res) => {
      const reply = (code: number, body: object) => {
        res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify(body));
      };
      const host = req.headers.host ?? "";
      if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) || req.url !== "/")
        return reply(403, {});
      if (req.method === "GET") return reply(200, { storage: "output/comparisons" });
      if (req.method !== "POST" || req.headers.origin !== "http://" + host ||
          req.headers["content-type"] !== "application/json") return reply(403, {});
      let staging: string | undefined;
      try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > maxBytes) return reply(413, { error: "Сравнение превышает 128 МБ. Откройте visualizer.html с диска и выберите папку." });
          chunks.push(chunk);
        }
        const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!data || !baseFiles.every(key => typeof data[key] === "string" && data[key].length))
          return reply(400, { error: "Неполный комплект сравнения." });
        const manifest = JSON.parse(data["comparison.json"]);
        if (manifest?.format !== "factorio-comparison" ||
            !["builder.txt", "user.txt"].every(key => /^0[A-Za-z0-9+/]+=*$/.test(data[key].replace(/\s/g, ""))))
          return reply(400, { error: "Неверный формат сравнения." });
        const files = [...baseFiles];
        if (manifest.version === 2) {
          // An identical layout has a valid, empty difference file.
          if (typeof data["changes.jsonl"] !== "string" || manifest.diff?.file !== "changes.jsonl" ||
              Boolean(data["changes.jsonl"]) !== Boolean(manifest.diff.lines))
            return reply(400, { error: "Отсутствует список изменений." });
          files.push("changes.jsonl");
        } else if (manifest.version !== 1) return reply(400, { error: "Неизвестная версия сравнения." });
        const id = randomUUID();
        const recipe = String(manifest.view?.recipe || "factory").replace(/[^a-z0-9_-]/gi, "_").slice(0, 48);
        const name = new Date().toISOString().slice(0, 19).replace(/:/g, "-") + "Z_" + recipe + "_" + id.slice(0, 8);
        await mkdir(root, { recursive: true });
        const temp = join(root, ".pending-" + id);
        await mkdir(temp);
        staging = temp;
        for (const file of files) await writeFile(join(temp, file), data[file], { flag: "wx" });
        await rename(temp, join(root, name));
        staging = undefined;
        reply(201, { path: "output/comparisons/" + name });
      } catch (error) {
        if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {});
        if (error instanceof SyntaxError) return reply(400, { error: "Не удалось прочитать данные сравнения." });
        reply(500, { error: "Не удалось записать файлы сравнения. Проверьте доступ к папке output." });
      }
    });
  };
  return { name: "local-blueprint-comparisons", configureServer: install, configurePreviewServer: install };
}
