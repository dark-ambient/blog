import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const source = join(root, "kto-dzwoni")
const dest = join(root, "public", "kto-dzwoni")

const required = [
  "index.html",
  "styles.css",
  "app.js",
  "lookup.js",
  "numbering.js",
  "sw.js",
  "manifest.webmanifest",
  "uke-dno.json",
  "uke-numeracja.json",
  "icons/icon-192.png",
  "icons/icon-512.png",
]

if (!existsSync(join(root, "public"))) {
  throw new Error("public/ is missing; run `npx quartz build` first")
}

for (const relative of required) {
  const path = join(source, relative)
  if (!existsSync(path)) {
    throw new Error(`missing PWA file: kto-dzwoni/${relative}`)
  }
}

rmSync(dest, { recursive: true, force: true })
mkdirSync(dest, { recursive: true })
cpSync(source, dest, { recursive: true })

for (const relative of required) {
  if (!existsSync(join(dest, relative))) {
    throw new Error(`publish failed: public/kto-dzwoni/${relative}`)
  }
}

console.log(`Published Kto dzwoni PWA to ${dest}`)
