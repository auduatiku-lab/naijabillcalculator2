/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Self-contained Web Standard serverless handler for /api/isin (e.g. Vercel).
 * Zero cross-directory .ts imports so GitHub-connected deployments bundle reliably.
 */

const OPENFIGI_MAPPING_URL = 'https://api.openfigi.com/v3/mapping';
const OPENFIGI_FILTER_URL = 'https://api.openfigi.com/v3/filter';
const VALID_ISIN_REGEX = /^NG[OT][0-9A-Z]{8}\d$/;
const DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const OMO_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];

let latestOmoLetter = 'M';

interface OpenFigiRecord {
  ticker?: string;
}

interface OpenFigiMappingItem {
  data?: OpenFigiRecord[];
}

interface OpenFigiFilterResponse {
  data?: OpenFigiRecord[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isValidIsoDate(dateStr: string): boolean {
  const match = DATE_REGEX.exec(dateStr);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 2024 || year > 2035 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function computeIsinCheckDigit(base11: string): string {
  let digits = '';
  for (const ch of base11.toUpperCase()) {
    digits += ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
  }
  let total = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d = Math.floor(d / 10) + (d % 10);
    }
    total += d;
  }
  return String((10 - (total % 10)) % 10);
}

function buildNtbIsin(dateStr: string, tenorCode: '01' | '02' | '03'): string {
  const [y, m, d] = dateStr.split('-');
  const base11 = `NGT${tenorCode}${d}${m}${y.slice(2)}`;
  return `${base11}${computeIsinCheckDigit(base11)}`;
}

async function fetchOpenFigiJson<T>(url: string, payload: unknown): Promise<T | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Vega-NTB-OMO-Calculator/1.0',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });

    if (response.status === 429) {
      await sleep(2500 * (attempt + 1));
      continue;
    }
    if (!response.ok) return null;
    return (await response.json()) as T;
  }
  return null;
}

function getOrderedOmoLetters(): string[] {
  const startIdx = Math.max(0, ALPHABET.indexOf(latestOmoLetter));
  const ordered: string[] = [];
  for (let offset = 0; offset <= 7; offset++) {
    ordered.push(ALPHABET[(startIdx + offset) % ALPHABET.length]);
  }
  for (let offset = 1; offset <= 2; offset++) {
    const prev = ALPHABET[(startIdx - offset + ALPHABET.length) % ALPHABET.length];
    if (!ordered.includes(prev)) ordered.push(prev);
  }
  return ordered;
}

async function lookupLiveIsin(
  dateStr: string,
  type: 'NTB' | 'OMO'
): Promise<{ isin: string; ticker: string | null }> {
  if (type === 'NTB') {
    const candidates = (['03', '02', '01'] as const).map((code) => buildNtbIsin(dateStr, code));
    const mapped = await fetchOpenFigiJson<OpenFigiMappingItem[]>(
      OPENFIGI_MAPPING_URL,
      candidates.map((idValue) => ({ idType: 'ID_ISIN', idValue }))
    );
    if (!Array.isArray(mapped)) {
      throw new Error('Upstream ISIN lookup unavailable');
    }
    for (let i = 0; i < candidates.length; i++) {
      const hit = mapped[i]?.data?.[0];
      if (hit && VALID_ISIN_REGEX.test(candidates[i])) {
        return { isin: candidates[i], ticker: hit.ticker ?? null };
      }
    }
    return { isin: '', ticker: null };
  }

  const filtered = await fetchOpenFigiJson<OpenFigiFilterResponse>(OPENFIGI_FILTER_URL, {
    query: 'NGOMOB',
    marketSecDes: 'Govt',
    maturity: [dateStr, dateStr],
  });
  if (!filtered) {
    throw new Error('Upstream ISIN lookup unavailable');
  }
  if (!filtered.data || filtered.data.length === 0) {
    return { isin: '', ticker: null };
  }

  const [y, m, d] = dateStr.split('-');
  const ddmm = `${d}${m}${y.slice(2)}`;
  const letters = getOrderedOmoLetters();

  for (const letter of letters) {
    const batch = OMO_DIGITS.map((digit) => {
      const base11 = `NGO${digit}${letter}${ddmm}`;
      return `${base11}${computeIsinCheckDigit(base11)}`;
    });
    const mapped = await fetchOpenFigiJson<OpenFigiMappingItem[]>(
      OPENFIGI_MAPPING_URL,
      batch.map((idValue) => ({ idType: 'ID_ISIN', idValue }))
    );
    if (!Array.isArray(mapped)) continue;

    for (let i = 0; i < batch.length; i++) {
      const hit = mapped[i]?.data?.[0];
      if (hit && VALID_ISIN_REGEX.test(batch[i])) {
        const curIdx = ALPHABET.indexOf(latestOmoLetter);
        const foundIdx = ALPHABET.indexOf(letter);
        const forwardDelta = (foundIdx - curIdx + ALPHABET.length) % ALPHABET.length;
        if (forwardDelta > 0 && forwardDelta <= 8) {
          latestOmoLetter = letter;
        }
        return { isin: batch[i], ticker: hit.ticker ?? null };
      }
    }
    await sleep(350);
  }

  return { isin: '', ticker: null };
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const rawDate = (url.searchParams.get('date') ?? '').trim();
  const rawType = (url.searchParams.get('type') ?? '').trim().toUpperCase();

  if (!isValidIsoDate(rawDate) || (rawType !== 'NTB' && rawType !== 'OMO')) {
    return Response.json(
      { error: 'Invalid maturity date or bill type.' },
      { status: 400 }
    );
  }

  try {
    const result = await lookupLiveIsin(rawDate, rawType);
    const cacheHeader = result.isin
      ? 'public, s-maxage=86400, stale-while-revalidate=604800'
      : 'public, s-maxage=300';

    return Response.json(
      {
        date: rawDate,
        type: rawType,
        isin: result.isin,
        ticker: result.ticker,
      },
      {
        status: 200,
        headers: { 'Cache-Control': cacheHeader },
      }
    );
  } catch {
    return Response.json(
      { error: 'Unable to verify ISIN at this time.' },
      { status: 502 }
    );
  }
}
