// Genera los PNG del flyer para las otras disciplinas y el de taquilla con Chrome o Edge sin ventana.
// Uso:  node flyer/exportar-flyer.mjs   (opcional: CHROME="C:\ruta\a\chrome.exe")
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const navegador = [
  process.env.CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
].filter(Boolean).find((c) => fs.existsSync(c));
if (!navegador) throw new Error("No encontré Chrome ni Edge. Indicá la ruta con la variable CHROME.");

const html = pathToFileURL(path.join(import.meta.dirname, "flyer-disciplinas.html")).href;
const formatos = [
  { nombre: "flyer-disciplinas-historia.png", query: "", alto: 1920 },
  { nombre: "flyer-disciplinas-post.png", query: "?formato=post", alto: 1350 },
  { nombre: "flyer-taquilla-historia.png", query: "?uso=taquilla", alto: 1920 },
  { nombre: "flyer-taquilla-post.png", query: "?formato=post&uso=taquilla", alto: 1350 },
];

for (const f of formatos) {
  const perfil = fs.mkdtempSync(path.join(os.tmpdir(), "flyer-"));
  const salida = path.join(import.meta.dirname, f.nombre);
  execFileSync(navegador, [
    "--headless=new", `--user-data-dir=${perfil}`, "--no-first-run", "--hide-scrollbars",
    `--window-size=1080,${f.alto}`, "--virtual-time-budget=8000", "--force-device-scale-factor=1",
    `--screenshot=${salida}`, html + f.query,
  ], { stdio: "ignore" });
  try { fs.rmSync(perfil, { recursive: true, force: true }); } catch {}
  console.log("Listo:", salida);
}
