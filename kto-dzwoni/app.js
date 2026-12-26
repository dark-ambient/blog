import {
  normalizePhone,
  parseUkeJson,
  activeDnoNumbers,
  parseNumerTel,
  evaluateVerdict,
  invalidVerdict,
  PUBLIC,
} from "./lookup.js";
import { parseNumberingSnapshot } from "./numbering.js";

const statusEl = document.getElementById("dno-status");
const form = document.getElementById("lookup-form");
const input = document.getElementById("phone");
const resultEl = document.getElementById("result");
const pasteBtn = document.getElementById("paste-btn");
const checkBtn = document.getElementById("check-btn");

let dnoNumbers = null;
let numbering = null;

async function loadJson(path) {
  const response = await fetch(path, { cache: "no-cache" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function loadBundledData() {
  const [dno, plan] = await Promise.allSettled([loadJson("./uke-dno.json"), loadJson("./uke-numeracja.json")]);
  const lines = [];
  if (dno.status === "fulfilled") {
    dnoNumbers = activeDnoNumbers(parseUkeJson(dno.value));
    lines.push(`Wykaz DNO: ${dnoNumbers.size} aktywnych numerów`);
  } else {
    lines.push("Nie udało się wczytać wykazu DNO");
  }
  if (plan.status === "fulfilled") {
    numbering = parseNumberingSnapshot(plan.value);
    lines.push(`plan numeracji UKE z ${numbering.fetchedAt}`);
  } else {
    lines.push("brak planu numeracji UKE");
  }
  statusEl.textContent = `${lines.join(" · ")} (kopie w aplikacji, działają offline)`;
}

async function refreshNumerTel(number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(PUBLIC.numerTelCheck(number.national), { signal: controller.signal });
    if (response.status === 429) {
      const err = new Error("limit 20 zapytań dziennie bez klucza API");
      throw err;
    }
    const payload = await response.json();
    return parseNumerTel(payload);
  } finally {
    clearTimeout(timer);
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const BADGES = {
  scam: "Oszustwo",
  danger: "Ryzyko",
  suspicious: "Ostrzeżenie",
  caution: "Uwaga",
  safe: "Pozytywne",
  unavailable: "Niedostępne",
};

function badgeFor(finding) {
  if (finding.signal === "neutral") return finding.matched ? "Info" : "Brak trafienia";
  return BADGES[finding.signal] || "Info";
}

function renderFindings(findings) {
  if (!findings?.length) return "";
  const items = findings
    .map((finding) => {
      const dated = finding.fetchedAt ? ` (kopia z ${finding.fetchedAt})` : "";
      return `
      <li class="finding ${escapeHtml(finding.signal)}${finding.matched ? " matched" : ""}">
        <span class="badge">${escapeHtml(badgeFor(finding))}</span>
        <span><strong>${escapeHtml(finding.name)}</strong>${escapeHtml(dated)}<br />${escapeHtml(finding.summary)}</span>
      </li>`;
    })
    .join("");
  return `<h3>Co znalazły źródła</h3><ul class="findings">${items}</ul>`;
}

function renderVerdict(number, verdict, extra) {
  resultEl.hidden = false;
  resultEl.className = `card result ${verdict.bucket}`;
  const heading = number ? `${number.display} · ${number.e164}` : "";
  const conflict = verdict.conflict ? "Źródła nie są zgodne — pokazujemy ostrożniejszą ocenę." : "";
  resultEl.innerHTML = `
    <p class="meta">${escapeHtml(heading)}</p>
    <h2>${escapeHtml(verdict.title)}</h2>
    <p>${escapeHtml(verdict.detail)}</p>
    ${conflict ? `<p class="meta conflict">${escapeHtml(conflict)}</p>` : ""}
    ${renderFindings(verdict.findings)}
    ${extra ? `<p class="meta">${escapeHtml(extra)}</p>` : ""}
  `;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const parsed = normalizePhone(input.value);
  if (!parsed.ok) {
    renderVerdict(null, invalidVerdict(parsed.error));
    return;
  }

  checkBtn.disabled = true;
  checkBtn.textContent = "Sprawdzam…";
  let numerTel = null;
  let numerTelFailed = false;
  let extra = "";
  try {
    numerTel = await refreshNumerTel(parsed);
  } catch (error) {
    numerTelFailed = true;
    extra = `NumerTel: ${error.message || "brak sieci"}`;
  }

  const verdict = evaluateVerdict({
    number: parsed,
    dnoNumbers,
    numerTel,
    numerTelFailed,
    numbering,
  });
  renderVerdict(parsed, verdict, extra);
  checkBtn.disabled = false;
  checkBtn.textContent = "Sprawdź";
});

pasteBtn.addEventListener("click", async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) input.value = text;
  } catch {
    input.focus();
  }
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

loadBundledData().catch(() => {
  statusEl.textContent = "Nie udało się wczytać lokalnych danych";
});
