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
    isScamSignal: false,
  };
}

export function evaluateVerdict({ number, dnoNumbers, numerTel, numerTelFailed = false }) {
  const onLocalDno = Boolean(dnoNumbers?.has(number.national));
  const onRemoteDno = Boolean(numerTel?.isDno || numerTel?.spamLabel === "dno_spoofing");

  if (onLocalDno || onRemoteDno) {
    const sources = ["Wykaz DNO UKE"];
    if (numerTel) sources.push("NumerTel.pl");
    let detail =
      "Ten numer jest w wykazie DNO UKE: służy wyłącznie do odbierania połączeń. " +
      "Jeśli ktoś dzwoni z niego do Ciebie, to podszycie (spoofing). " +
      "Bank, urząd ani infolinia nie oddzwaniają z numeru, na który sam dzwonisz.";
    if (numerTel?.whitelist?.institution) {
      detail += ` NumerTel podaje, że to infolinia: ${numerTel.whitelist.institution}. Nadal nie powinna inicjować połączeń.`;
    }
    return {
      kind: "spoofing",
      bucket: "scam",
      title: "Oszustwo",
      detail,
      sources,
      isScamSignal: true,
    };
  }

  if (numerTel) {
    if (numerTel.spamLabel === "niebezpieczny") {
      return opinionVerdict("dangerous", "scam", "Oszustwo", numerTel, "Publiczne opinie wskazują na oszustwo albo agresywny spam.");
    }
    if (numerTel.spamLabel === "podejrzany") {
      return opinionVerdict("suspicious", "suspicious", "Podejrzany", numerTel, "Są zgłoszenia, że ten numer bywa używany do naciągania.");
    }
    if (numerTel.spamLabel === "zgloszony") {
      return opinionVerdict("reported", "suspicious", "Podejrzany", numerTel, "Pojawiły się pierwsze zgłoszenia. Traktuj rozmowę ostrożnie.");
    }
    if (numerTel.spamLabel === "raczej_bezpieczny") {
      return {
        kind: "likelySafe",
        bucket: "likely_legitimate",
        title: "Raczej wiarygodny",
        detail:
          "Publiczne źródła nie wskazują na oszustwo. Numer nie jest w wykazie DNO. To nie jest gwarancja — nie podawaj kodów, haseł ani danych karty.",
        sources: ["NumerTel.pl", "Wykaz DNO UKE"],
        isScamSignal: false,
      };
    }
  }

  const sources = ["Wykaz DNO UKE"];
  if (numerTel || numerTelFailed) sources.push("NumerTel.pl");
  let extra = "Brak dodatkowych opinii.";
  if (numerTel?.spamLabel === "brak_danych") extra = "NumerTel nie ma opinii o tym numerze.";
  if (numerTelFailed) extra = "Nie udało się pobrać opinii z NumerTel. Wynik opiera się na wykazie DNO.";
  let detail =
    extra +
    " Brak numeru w wykazie DNO nie oznacza, że połączenie jest bezpieczne. " +
    "Prawdziwy bank ani policja nie proszą o przelew na „konto techniczne”, kody SMS ani instalację aplikacji.";
  if (numerTel?.operatorName) detail = `Operator według numeracji: ${numerTel.operatorName}. ${detail}`;

  return {
    kind: "unknown",
    bucket: "unknown",
    title: "Nieznany",
    detail,
    sources,
    isScamSignal: false,
  };
}

function opinionVerdict(kind, bucket, title, report, fallback) {
  const parts = [fallback];
  if (report.totalOpinions > 0) parts.push(`Liczba opinii: ${report.totalOpinions}.`);
  if (report.sightings30d > 0) parts.push(`Wzmianki z 30 dni: ${report.sightings30d}.`);
  parts.push("Rozłącz się i oddzwoń na numer ze strony banku albo urzędu.");
  return {
    kind,
    bucket,
    title,
    detail: parts.join(" "),
    sources: ["NumerTel.pl"],
    isScamSignal: true,
  };
}

export const PUBLIC = {
  ukePage: "https://numeracja.uke.gov.pl/pl/orvc_tables",
  numerTel: "https://numertel.pl",
  numerTelCheck: (national) => `https://numertel.pl/api/v1/check/${national}`,
};
