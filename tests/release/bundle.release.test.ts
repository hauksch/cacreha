import { gzipSync } from "node:zlib";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const DIST = path.resolve(import.meta.dirname, "../../packages/web/dist");

describe("release: web bundle hygiene", () => {
  it("dist exists with assets", () => {
    expect(existsSync(DIST), "packages/web/dist fehlt — npm run build ausführen").toBe(true);
  });

  it("bundle has no sourcemaps, no console/debugger output, no inline scripts", () => {
    const assets = path.join(DIST, "assets");
    const jsFiles = readdirSync(assets).filter((f) => f.endsWith(".js"));
    expect(jsFiles.length).toBeGreaterThan(0);
    expect(readdirSync(assets).some((f) => f.endsWith(".map"))).toBe(false);

    for (const file of jsFiles) {
      const content = readFileSync(path.join(assets, file), "utf8");
      expect(content.match(/console\.(log|debug)\(/g), `${file}: console-Aufrufe`).toBeNull();
      expect(content.includes("debugger"), `${file}: debugger`).toBe(false);
    }

    const index = readFileSync(path.join(DIST, "index.html"), "utf8");
    // Scripts only via src attribute (CSP script-src 'self' kompatibel).
    for (const m of index.matchAll(/<script([^>]*)>/g)) {
      expect(m[1]).toMatch(/\bsrc=/);
    }
  });

  it("bundle stays within the size budget", () => {
    const assets = path.join(DIST, "assets");
    const js = readdirSync(assets)
      .filter((f) => f.endsWith(".js"))
      .map((f) => readFileSync(path.join(assets, f)));
    const rawKb = js.reduce((sum, b) => sum + b.length, 0) / 1024;
    const gzipKb = js.reduce((sum, b) => sum + gzipSync(b).length, 0) / 1024;
    // Aktuell ~440 kB raw / ~135 kB gzip. Budget bewusst knapp über Ist-Werten;
    // bewusste Anpassung bei echten Feature-Bedarfen.
    expect(rawKb, "raw bundle size").toBeLessThan(700);
    expect(gzipKb, "gzipped bundle size").toBeLessThan(220);
  });
});
