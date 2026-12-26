import { lookupNumbering, numberingFinding } from "./numbering.js";

const ALLOWED = /^[+0-9 ().\-/]+$/;
const MOBILE = new Set(["45", "50", "51", "53", "57", "60", "66", "69", "72", "73", "78", "79", "88"]);

export function normalizePhone(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return { ok: false, error: "empty" };
  if (!ALLOWED.test(trimmed)) return { ok: false, error: "invalidCharacters" };

  let digits = trimmed.replace(/\D/g, "");
  if (!digits) return { ok: false, error: "empty" };

  if (trimmed.startsWith("+") && !digits.startsWith("48")) {
    return { ok: false, error: "notPolish" };
  }

  if (digits.startsWith("0048")) digits = digits.slice(4);
  else if (digits.startsWith("48") && digits.length === 11) digits = digits.slice(2);
  else if (digits.startsWith("0") && digits.length === 10) digits = digits.slice(1);

  if (digits.length !== 9) {
    if (digits.length > 9 && (digits.startsWith("48") || digits.startsWith("00"))) {
      return { ok: false, error: "notPolish" };
    }
    return { ok: false, error: "wrongLength" };
  }

  return {
    ok: true,
    national: digits,
    e164: `+48${digits}`,
    display: formatDisplay(digits),
  };
}

export function formatDisplay(national) {
  const digits = String(national).replace(/\D/g, "");
  if (digits.length !== 9) return national;
  if (digits.startsWith("800") || digits.startsWith("801") || MOBILE.has(digits.slice(0, 2))) {
    return `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`;
  }
  return `${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5, 7)} ${digits.slice(7)}`;
}

export function parseUkeJson(payload) {
  const data = typeof payload === "string" ? JSON.parse(payload) : payload;
  const rows = Array.isArray(data) ? data : data?.data || data?.records || data?.numbers || [];
  const entries = rows
    .map((row) => {
      if (typeof row === "string") return { phoneNumber: row, dateDeletion: "" };
      const phoneNumber = row.phone_number || row.phoneNumber || row.numer_telefonu || row.number;
      if (!phoneNumber) return null;
      return {
        phoneNumber: String(phoneNumber),
        dateAdded: row.date_added || row.dateAdded || "",
        dateDeletion: row.date_deletion || row.dateDeletion || "",
      };
    })
    .filter(Boolean);

  if (!entries.length) throw new Error("noNumbers");
  return { entries, source: data?.source || null };
}

export function parseUkeCsv(text) {
  const lines = String(text)
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) throw new Error("empty");

  const delimiter = lines[0].includes(";") ? ";" : ",";
  const header = lines[0].split(delimiter).map((part) => part.trim().toLowerCase());
  const looksLikeHeader = header.some((col) => col.includes("numer") || col.includes("phone") || col.includes("data"));
  const numberIndex = Math.max(
    0,
    header.findIndex((col) => col.includes("numer") || col.includes("phone") || col === "number")
  );
  const addedIndex = header.findIndex((col) => col.includes("dodania") || col.includes("added"));
  const deletionIndex = header.findIndex(
    (col) => col.includes("wykres") || col.includes("deletion") || col.includes("usun")
  );
  const dataLines = looksLikeHeader ? lines.slice(1) : lines;

  const entries = [];
  for (const line of dataLines) {
    const fields = line.split(delimiter).map((part) => part.trim());
    const phoneNumber = fields[numberIndex];
    if (!phoneNumber || !/\d/.test(phoneNumber)) continue;
    entries.push({
      phoneNumber,
      dateAdded: addedIndex >= 0 ? fields[addedIndex] || "" : "",
      dateDeletion: deletionIndex >= 0 ? fields[deletionIndex] || "" : "",
    });
  }
  if (!entries.length) throw new Error("invalidCSV");
  return { entries };
}

export function activeDnoNumbers(list) {
  const set = new Set();
  for (const entry of list?.entries || []) {
    if (String(entry.dateDeletion || "").trim()) continue;
    const parsed = normalizePhone(entry.phoneNumber);
    if (parsed.ok) set.add(parsed.national);
  }
  return set;
}

export function parseNumerTel(payload) {
  const data = typeof payload === "string" ? JSON.parse(payload) : payload;
  if (data?.error && !data.number) {
    const err = new Error(data.error);
    err.code = "apiError";
    throw err;
  }
  return {
    number: data.number || "",
    e164: data.e164 || null,
    operatorName: data.operator || null,
    spamLabel: data.spam_label || "brak_danych",
    totalOpinions: Number(data.total_opinions || 0),
    scoreAvg: data.score_avg ?? null,
    sightings30d: Number(data.sightings_30d || 0),
    isDno: Boolean(data.is_dno),
    dnoNote: data.dno_note || null,
    whitelist: data.whitelist || null,
    url: data.url || null,
    attribution: data.attribution || "dane: numertel.pl",
  };
}

export function invalidVerdict(error) {
  const details = {
    empty: "Wpisz polski numer telefonu, na przykład 500 100 200.",
    notPolish: "Aplikacja sprawdza wyłącznie polskie numery (+48).",
    wrongLength: "Polski numer ma 9 cyfr. Możesz wpisać go z prefiksem +48.",
    invalidCharacters: "Numer zawiera niedozwolone znaki. Użyj cyfr, spacji albo +48.",
  };
  return {
    kind: "invalid",
    bucket: "invalid",
    title: "Niepoprawny numer",
    detail: details[error] || details.invalidCharacters,
    sources: [],
    findings: [],
    conflict: false,
    isScamSignal: false,
  };
}

export const SOURCE_NAMES = {
  dno: "Wykaz DNO UKE",
  numerTel: "NumerTel.pl",
  whitelist: "NumerTel.pl — Biała Lista infolinii",
};

const NUMERTEL_LABELS = {
  niebezpieczny: ["danger", "Publiczne opinie wskazują na oszustwo albo agresywny spam."],
  podejrzany: ["suspicious", "Są zgłoszenia, że ten numer bywa używany do naciągania."],
  zgloszony: ["suspicious", "Pojawiły się pierwsze zgłoszenia. Traktuj rozmowę ostrożnie."],
  raczej_bezpieczny: ["safe", null],
  brak_danych: ["neutral", null],
};

export function dnoFinding(number, dnoNumbers) {
  const base = { id: "uke_dno", name: SOURCE_NAMES.dno, detail: null };
  if (!dnoNumbers) {
    return { ...base, matched: false, signal: "unavailable", summary: "Nie udało się wczytać wykazu." };
  }
  if (dnoNumbers.has(number.national)) {
    return {
      ...base,
      matched: true,
      signal: "scam",
      summary: "Numer tylko do odbierania połączeń. Połączenie przychodzące to podszycie.",
    };
  }
  return { ...base, matched: false, signal: "neutral", summary: "Brak w wykazie." };
}

export function numerTelFindings(numerTel, numerTelFailed = false) {
  const base = { id: "numertel", name: SOURCE_NAMES.numerTel };
  if (!numerTel) {
    if (!numerTelFailed) return [];
    return [{ ...base, matched: false, signal: "unavailable", summary: "Nie udało się pobrać danych (sieć albo limit).", detail: null }];
  }

  const findings = [];
  const counts = [];
  if (numerTel.totalOpinions > 0) counts.push(`opinii: ${numerTel.totalOpinions}`);
  if (numerTel.sightings30d > 0) counts.push(`wzmianek z 30 dni: ${numerTel.sightings30d}`);
  const countText = counts.length ? ` · ${counts.join(", ")}` : "";

  if (numerTel.isDno || numerTel.spamLabel === "dno_spoofing") {
    findings.push({ ...base, matched: true, signal: "scam", summary: "Oznaczony jako numer z wykazu DNO.", detail: null });
  } else {
    const [signal, explanation] = NUMERTEL_LABELS[numerTel.spamLabel] || NUMERTEL_LABELS.brak_danych;
    const label = numerTel.spamLabel === "raczej_bezpieczny" ? "raczej bezpieczny" : numerTel.spamLabel;
    findings.push({
      ...base,
      matched: signal !== "neutral",
      signal,
      summary: signal === "neutral" ? "Brak opinii o tym numerze." : `Etykieta: ${label}${countText}.`,
      detail: explanation ? [explanation, ...opinionCounts(numerTel)].join(" ") : null,
      label: numerTel.spamLabel,
    });
  }

  if (numerTel.whitelist?.institution) {
    const label = numerTel.whitelist.label ? ` (${numerTel.whitelist.label})` : "";
    findings.push({
      id: "numertel_whitelist",
      name: SOURCE_NAMES.whitelist,
      matched: true,
      signal: "safe",
      summary: `Oficjalna infolinia: ${numerTel.whitelist.institution}${label}.`,
      detail: null,
    });
  }
  return findings;
}

/** Full lookup: builds one finding per source, then merges them conservatively. */
export function evaluateVerdict({ number, dnoNumbers, numerTel, numerTelFailed = false, numbering = null }) {
  const findings = [dnoFinding(number, dnoNumbers)];
  if (numbering) {
    findings.push(numberingFinding(lookupNumbering(numbering, number.national), numbering.fetchedAt));
  }
  findings.push(...numerTelFindings(numerTel, numerTelFailed));
  return mergeFindings(findings, { numerTel });
}

/**
 * Conservative merge: DNO always wins; a reassuring verdict needs a safe signal and no risk
 * signal; when sources disagree the more cautious middle verdict is used and `conflict` is set.
 */
export function mergeFindings(findings, { numerTel = null } = {}) {
  const sources = [...new Set(findings.map((f) => f.name))];
  const bySignal = (...signals) => findings.filter((f) => signals.includes(f.signal));
  const safe = bySignal("safe");
  const danger = bySignal("danger");
  const risky = bySignal("danger", "suspicious");
  const caution = bySignal("caution");
  const result = (kind, title, detail, extra = {}) => ({
    kind,
    bucket: BUCKETS[kind],
    title,
    detail,
    sources,
    findings,
    conflict: false,
    isScamSignal: kind === "spoofing" || kind === "dangerous" || kind === "suspicious" || kind === "reported",
    ...extra,
  });

  if (bySignal("scam").length) {
    let detail =
      "Ten numer jest w wykazie DNO UKE: służy wyłącznie do odbierania połączeń. " +
      "Jeśli ktoś dzwoni z niego do Ciebie, to podszycie (spoofing). " +
      "Bank, urząd ani infolinia nie oddzwaniają z numeru, na który sam dzwonisz.";
    if (numerTel?.whitelist?.institution) {
      detail += ` NumerTel podaje, że to infolinia: ${numerTel.whitelist.institution}. Nadal nie powinna inicjować połączeń.`;
    }
    return result("spoofing", "Oszustwo", detail);
  }

  const advice = "Rozłącz się i oddzwoń na numer ze strony banku albo urzędu.";

  if (danger.length && !safe.length) {
    return result("dangerous", "Oszustwo", [...risky.map((f) => f.detail), advice].join(" "));
  }

  if (risky.length) {
    const conflict = safe.length > 0;
    const onlyFirstReports = risky.every((f) => f.id === "numertel" && f.label === "zgloszony");
    const parts = risky.map((f) => f.detail);
    if (conflict) parts.push(conflictNote(safe, risky));
    parts.push(advice);
    return result(onlyFirstReports ? "reported" : "suspicious", "Podejrzany", parts.join(" "), { conflict });
  }

  if (safe.length && !caution.length) {
    const whitelist = safe.find((f) => f.id === "numertel_whitelist");
    const parts = [];
    if (whitelist) parts.push(`${whitelist.summary} Oszuści często podszywają się pod takie numery.`);
    parts.push(
      "Publiczne źródła nie wskazują na oszustwo. Numer nie jest w wykazie DNO. To nie jest gwarancja — nie podawaj kodów, haseł ani danych karty."
    );
    return result("likelySafe", "Raczej wiarygodny", parts.join(" "));
  }

  const conflict = safe.length > 0 && caution.length > 0;
  const available = findings.filter((f) => f.signal !== "unavailable" && f.id !== "numertel").map((f) => f.name);
  let extra = "Brak dodatkowych opinii.";
  if (numerTel?.spamLabel === "brak_danych") extra = "NumerTel nie ma opinii o tym numerze.";
  if (bySignal("unavailable").some((f) => f.id === "numertel")) {
    extra = `Nie udało się pobrać opinii z NumerTel. Wynik opiera się na: ${available.join(", ")}.`;
  }
  const parts = [...caution.map((f) => f.detail)];
  if (conflict) parts.push(conflictNote(safe, caution));
  parts.push(
    extra,
    "Brak numeru w wykazie DNO nie oznacza, że połączenie jest bezpieczne. " +
      "Prawdziwy bank ani policja nie proszą o przelew na „konto techniczne”, kody SMS ani instalację aplikacji."
  );
  let detail = parts.join(" ");
  if (numerTel?.operatorName) detail = `Operator według numeracji: ${numerTel.operatorName}. ${detail}`;
  return result("unknown", "Nieznany", detail, { conflict });
}

const BUCKETS = {
  spoofing: "scam",
  dangerous: "scam",
  suspicious: "suspicious",
  reported: "suspicious",
  likelySafe: "likely_legitimate",
  unknown: "unknown",
};

function conflictNote(safe, risky) {
  const names = (list) => [...new Set(list.map((f) => f.name))].join(", ");
  return `Źródła się różnią: ${names(safe)} nie widzi zagrożenia, a ${names(risky)} tak. Wybieramy ostrożniejszą ocenę.`;
}

function opinionCounts(report) {
  const parts = [];
  if (report.totalOpinions > 0) parts.push(`Liczba opinii: ${report.totalOpinions}.`);
  if (report.sightings30d > 0) parts.push(`Wzmianki z 30 dni: ${report.sightings30d}.`);
  return parts;
}

export const PUBLIC = {
  ukePage: "https://numeracja.uke.gov.pl/pl/orvc_tables",
  ukeNumbering: "https://numeracja.uke.gov.pl/pl",
  numerTel: "https://numertel.pl",
  numerTelCheck: (national) => `https://numertel.pl/api/v1/check/${national}`,
};
