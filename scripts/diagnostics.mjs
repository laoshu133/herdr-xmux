import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const data = join(process.env.HERDR_APP_HOME || join(homedir(), ".config/herdr-app"), "data");
const rows = [];
for (const mod of await readdir(data)) {
  if (!mod.startsWith("xmux-")) continue;
  const dir = join(data, mod);
  for (const file of await readdir(dir)) {
    if (!/^store(?:-[\w-]+)?\.json$/.test(file)) continue;
    try {
      const store = JSON.parse(await readFile(join(dir, file), "utf8"));
      const entries = JSON.parse(store["xmux.diagnostics.v1"] ?? "[]");
      for (const entry of entries) {
        if (typeof entry?.at === "string") rows.push({ ...entry, mod });
      }
    } catch {
      console.error(`Cannot read diagnostics from ${mod}/${file}`);
    }
  }
}
for (const row of rows.sort((a, b) => a.at.localeCompare(b.at))) console.log(JSON.stringify(row));
