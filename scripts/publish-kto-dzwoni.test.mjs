import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"
import {
  normalizePhone,
  parseUkeJson,
  activeDnoNumbers,
  evaluateVerdict,
} from "../kto-dzwoni/lookup.js"
import { parseNumberingSnapshot } from "../kto-dzwoni/numbering.js"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const source = join(root, "kto-dzwoni")
const published = join(root, "public", "kto-dzwoni")

test("blog homepage source stays the welcome page", () => {
  const homepage = readFileSync(join(root, "content", "index.md"), "utf8")
  assert.match(homepage, /title: welcome page/)
  assert.doesNotMatch(homepage, /Kto dzwoni/)
})

test("PWA source keeps lookup UI, sources, and disclaimer", () => {
  const html = readFileSync(join(source, "index.html"), "utf8")
  assert.match(html, /<h1>Kto dzwoni<\/h1>/)
  assert.match(html, /id="phone"/)
  assert.match(html, /id="check-btn"/)
  assert.match(html, /Skąd dane/)
  assert.match(html, /numeracja.uke.gov.pl/)
  assert.match(html, /dane: numertel.pl/)
  assert.match(html, /To narzędzie nie odbiera połączeń/)
  assert.match(html, /href="\.\/styles\.css"/)
  assert.match(html, /src="\.\/app\.js"/)
})

test("bundled DNO lookup still flags a spoofed Polish number", () => {
  const bundled = JSON.parse(readFileSync(join(source, "uke-dno.json"), "utf8"))
  const number = normalizePhone("800 302 302")
  assert.equal(number.ok, true)
  const verdict = evaluateVerdict({
    number,
    dnoNumbers: activeDnoNumbers(parseUkeJson(bundled)),
    numerTel: null,
    numerTelFailed: true,
  })
  assert.equal(verdict.title, "Oszustwo")
  assert.equal(verdict.bucket, "scam")
})

test("bundled numbering plan flags 703 999 999 as premium rate", () => {
  const dno = JSON.parse(readFileSync(join(source, "uke-dno.json"), "utf8"))
  const plan = JSON.parse(readFileSync(join(source, "uke-numeracja.json"), "utf8"))
  const verdict = evaluateVerdict({
    number: normalizePhone("703 999 999"),
    dnoNumbers: activeDnoNumbers(parseUkeJson(dno)),
    numerTel: null,
    numerTelFailed: true,
    numbering: parseNumberingSnapshot(plan),
  })
  const finding = verdict.findings.find((f) => f.id === "uke_plan")
  assert.equal(verdict.title, "Podejrzany")
  assert.ok(verdict.sources.includes("Plan numeracji UKE"))
  assert.equal(finding.signal, "suspicious")
  assert.match(finding.summary, /podwyższonej opłacie/)
})

test("publish copies the PWA to site-root public/kto-dzwoni with index.html", () => {
  const build = spawnSync("npx", ["quartz", "build"], {
    cwd: root,
    encoding: "utf8",
  })
  assert.equal(build.status, 0, build.stderr || build.stdout)

  const publish = spawnSync("node", ["scripts/publish-kto-dzwoni.mjs"], {
    cwd: root,
    encoding: "utf8",
  })
  assert.equal(publish.status, 0, publish.stderr || publish.stdout)

  for (const file of ["index.html", "numbering.js", "uke-numeracja.json", "uke-dno.json"]) {
    assert.equal(existsSync(join(published, file)), true, file)
  }
  assert.equal(existsSync(join(root, "public", "index.html")), true)
  assert.equal(existsSync(join(root, "public", "static", "kto-dzwoni", "index.html")), false)

  const homepage = readFileSync(join(root, "public", "index.html"), "utf8")
  assert.match(homepage, /welcome page/)
  assert.doesNotMatch(homepage, /Kto dzwoni/)

  const app = readFileSync(join(published, "index.html"), "utf8")
  assert.match(app, /<h1>Kto dzwoni<\/h1>/)
  assert.match(app, /Wpisz albo wklej numer/)
})
