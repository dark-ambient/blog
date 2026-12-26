// UKE numbering plan (plan numeracji): who holds a number range and what kind of range it is.
// Source tables: https://numeracja.uke.gov.pl/pl — PLMN, PSTN, VoIP, M2M and NDIN (service numbers).
// UKE sends no CORS headers, so browsers use the dated snapshot in uke-numeracja.json.

export const UKE_TABLES = {
  mobile: "plmn",
  fixed: "pstn",
  voip: "voip",
  m2m: "m2m",
  service: "ndin",
};

export const UKE_NUMBERING_BASE = "https://numeracja.uke.gov.pl/pl";

export const ukeTableUrl = (table) => `${UKE_NUMBERING_BASE}/${table}_tables.json?start=0&length=20000`;

const SERVICE_LABELS = {
  PRM: "numer o podwyższonej opłacie (premium rate)",
  PPC: "płatne głosowanie, konkurs albo mikropłatność (pay-per-call)",
  VOT: "teległosowanie (televoting)",
  FPH: "bezpłatna infolinia (800)",
  SPL: "infolinia z podziałem opłaty (801)",
  UTR: "usługa specjalna (np. tekstofon)",
  UAN: "numer uniwersalny firmy",
  VPN: "wirtualna sieć firmowa",
  VCC: "karta telefoniczna (połączenie kredytowane)",
};

const PREMIUM_CODES = new Set(["PRM", "PPC", "VOT"]);

const CATEGORY_LABELS = {
  mobile: "Komórkowy",
  fixed: "Stacjonarny",
  voip: "VoIP (39)",
  m2m: "M2M (komunikacja maszynowa)",
  service: "Usługowy",
};

/** Expands UKE scope notation: "450(3,5-9)" → 4503, 4505, 4506, 4507, 4508, 4509. */
export function expandScope(scope) {
  const match = /^(\d+)(?:\(([\d,\-]+)\))?$/.exec(String(scope ?? "").replace(/\s+/g, ""));
  if (!match) throw new Error(`invalidScope: ${scope}`);
  const [, base, list] = match;
  if (!list) return [base];
  const prefixes = [];
  for (const part of list.split(",")) {
    const range = /^(\d)-(\d)$/.exec(part);
    if (range) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (from > to) throw new Error(`invalidScope: ${scope}`);
      for (let digit = from; digit <= to; digit += 1) prefixes.push(`${base}${digit}`);
    } else if (/^\d$/.test(part)) {
      prefixes.push(`${base}${part}`);
    } else {
      throw new Error(`invalidScope: ${scope}`);
    }
  }
  return prefixes;
}

export function serviceCode(serviceTypeName) {
  const name = String(serviceTypeName ?? "").trim().toUpperCase();
  if (!name) return null;
  if (name.startsWith("PAY-PER-CALL")) return "PPC";
  const code = name.split(/[\s/]/)[0];
  return code || null;
}

export function isReserve(providerName) {
  return /^rezerwa/i.test(String(providerName ?? "").trim());
}

/** Parses one raw UKE DataTables response (e.g. plmn_tables.json) into range rows. */
export function parseUkeNumberingTable(payload, category) {
  if (!UKE_TABLES[category]) throw new Error(`unknownCategory: ${category}`);
  const data = typeof payload === "string" ? JSON.parse(payload) : payload;
  const rows = Array.isArray(data) ? data : data?.data;
  if (!Array.isArray(rows)) throw new Error("invalidJSON");
  const ranges = [];
  for (const row of rows) {
    const scope = row?.scope ?? row?.number;
    const provider = String(row?.provider_name ?? "").trim();
    if (!scope || !provider) continue;
    expandScope(scope);
    ranges.push({
      scope: String(scope),
      provider,
      service: category === "service" ? serviceCode(row.service_type_name) : null,
      zoneAb: row.zone_ab ? String(row.zone_ab) : null,
      zoneName: row.zone_name ? String(row.zone_name) : null,
    });
  }
  if (!ranges.length) throw new Error("noRanges");
  return ranges;
}

/** Builds the compact bundled snapshot from parsed tables ({ mobile: rows, fixed: rows, ... }). */
export function buildNumberingSnapshot(tables, fetchedAt) {
  const providers = [];
  const providerIndex = new Map();
  const zones = {};
  const ranges = {};
  for (const category of Object.keys(UKE_TABLES)) {
    const rows = tables[category];
    if (!rows) continue;
    ranges[category] = rows.map((row) => {
      if (!providerIndex.has(row.provider)) {
        providerIndex.set(row.provider, providers.length);
        providers.push(row.provider);
      }
      if (row.zoneAb && row.zoneName) zones[row.zoneAb] = row.zoneName;
      const entry = [row.scope, providerIndex.get(row.provider)];
      if (category === "service") entry.push(row.service || "");
      return entry;
    });
  }
  return {
    source_page: UKE_NUMBERING_BASE,
    tables: Object.fromEntries(Object.entries(UKE_TABLES).map(([cat, table]) => [cat, `${UKE_NUMBERING_BASE}/${table}_tables`])),
    fetched_at: fetchedAt,
    note: "Kopia tabel planu numeracji UKE. Przydział zakresu nie uwzględnia przeniesienia numeru do innej sieci.",
    providers,
    zones,
    ranges,
  };
}

/** Parses the compact snapshot into a prefix index. */
export function parseNumberingSnapshot(payload) {
  const data = typeof payload === "string" ? JSON.parse(payload) : payload;
  if (!data || !Array.isArray(data.providers) || typeof data.ranges !== "object") {
    throw new Error("invalidSnapshot");
  }
  const index = new Map();
  let count = 0;
  for (const [category, rows] of Object.entries(data.ranges)) {
    if (!UKE_TABLES[category] || !Array.isArray(rows)) continue;
    for (const [scope, providerId, service] of rows) {
      const provider = data.providers[providerId];
      if (provider === undefined) throw new Error("invalidSnapshot");
      for (const prefix of expandScope(scope)) {
        index.set(prefix, { category, provider, service: service || null, prefix });
        count += 1;
      }
    }
  }
  if (!count) throw new Error("noRanges");
  return { index, serviceBlocks: serviceBlocks(index), zones: data.zones || {}, fetchedAt: data.fetched_at || null };
}

// UKE lists only allocated or reserved 6-digit service blocks. A 3-digit block (e.g. 703) whose
// listed rows all share one service type keeps that type for unlisted numbers too.
function serviceBlocks(index) {
  const seen = new Map();
  for (const entry of index.values()) {
    if (entry.category !== "service" || !entry.service) continue;
    const block = entry.prefix.slice(0, 3);
    const codes = seen.get(block) || new Set();
    codes.add(entry.service);
    seen.set(block, codes);
  }
  const blocks = new Map();
  for (const [block, codes] of seen) {
    if (codes.size === 1) blocks.set(block, [...codes][0]);
  }
  return blocks;
}

/** Longest-prefix match of a 9-digit national number. */
export function lookupNumbering(plan, national) {
  if (!plan) return null;
  const digits = String(national ?? "");
  for (let length = digits.length; length >= 1; length -= 1) {
    const hit = plan.index.get(digits.slice(0, length));
    if (hit) {
      const zone = hit.category === "fixed" ? plan.zones[digits.slice(0, 2)] || null : null;
      return { ...hit, zone };
    }
  }
  const block = digits.slice(0, 3);
  const service = plan.serviceBlocks?.get(block);
  if (service) return { category: "service", provider: null, service, prefix: block, zone: null };
  return null;
}

export const NUMBERING_SOURCE = "Plan numeracji UKE";

const sentence = (text) => (text.endsWith(".") ? text : `${text}.`);

/** Turns a numbering lookup into a source finding for the verdict merge. */
export function numberingFinding(match, fetchedAt) {
  const base = { id: "uke_plan", name: NUMBERING_SOURCE, fetchedAt: fetchedAt || null };
  if (!match) {
    return {
      ...base,
      matched: false,
      signal: "neutral",
      summary: "Zakresu nie ma w publicznych tabelach UKE (np. sieci resortowe 26 i 47).",
      detail: null,
    };
  }

  const kind = CATEGORY_LABELS[match.category];
  if (isReserve(match.provider)) {
    return {
      ...base,
      matched: true,
      signal: "suspicious",
      summary: `${kind}, zakres nieprzydzielony (${match.provider}).`,
      detail:
        "Według planu numeracji UKE ten zakres nie jest przydzielony żadnemu operatorowi. " +
        "Połączenie z takiego numeru najpewniej ma sfałszowany numer.",
    };
  }

  if (match.category === "service") {
    const label = SERVICE_LABELS[match.service] || "numer usługowy";
    const holder = match.provider ? ` · ${match.provider}` : ` (blok ${match.prefix}, numer spoza tabeli przydziałów)`;
    if (PREMIUM_CODES.has(match.service)) {
      return {
        ...base,
        matched: true,
        signal: "suspicious",
        summary: sentence(`${kind}: ${label}${holder}`),
        detail:
          `To ${label}. Nie oddzwaniaj: połączenie zwrotne może być drogie. ` +
          "Firmy i urzędy nie dzwonią do klientów z numerów o podwyższonej opłacie.",
      };
    }
    return {
      ...base,
      matched: true,
      signal: "neutral",
      summary: sentence(`${kind}: ${label}${holder}`),
      detail: null,
    };
  }

  if (match.category === "m2m") {
    return {
      ...base,
      matched: true,
      signal: "caution",
      summary: sentence(`${kind} · ${match.provider}`),
      detail: "Zakres przeznaczony dla urządzeń (liczniki, czujniki). Połączenie głosowe z takiego numeru jest nietypowe.",
    };
  }

  const zone = match.zone ? `, strefa ${match.zone}` : "";
  return {
    ...base,
    matched: true,
    signal: "neutral",
    summary: `${kind}${zone} · przydział: ${match.provider} (numer mógł zostać przeniesiony).`,
    detail: null,
  };
}
