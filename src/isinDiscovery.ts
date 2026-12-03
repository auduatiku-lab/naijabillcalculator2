/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { buildNtbIsin, computeIsinCheckDigit, getBillIsin } from './isinRegistry.ts';

const OPENFIGI_MAPPING_URL = 'https://api.openfigi.com/v3/mapping';
const OPENFIGI_FILTER_URL = 'https://api.openfigi.com/v3/filter';
const VALID_ISIN_REGEX = /^NG[OT][0-9A-Z]{8}\d$/;
const DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const NEGATIVE_CACHE_TTL_MS = 60 * 60 * 1000;
const MIN_OPENFIGI_GAP_MS = 350;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const OMO_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];

export interface IsinLookupResult {
  isin: string;
  ticker?: string;
  checkedAt: number;
}

interface OpenFigiRecord {
  ticker?: string;
  name?: string;
}

interface OpenFigiMappingResponseItem {
  data?: OpenFigiRecord[];
}

interface OpenFigiFilterResponse {
  data?: OpenFigiRecord[];
}

const isinCache = new Map<string, IsinLookupResult>();
const inFlightLookups = new Map<string, Promise<IsinLookupResult>>();

let latestDiscoveredOmoLetter = 'L';
let openFigiQueue: Promise<unknown> = Promise.resolve();
let lastOpenFigiCallAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function enqueueOpenFigi<T>(task: () => Promise<T>): Promise<T> {
  const run = openFigiQueue.then(async () => {
    const elapsed = Date.now() - lastOpenFigiCallAt;
    if (elapsed < MIN_OPENFIGI_GAP_MS) {
      await sleep(MIN_OPENFIGI_GAP_MS - elapsed);
    }
    lastOpenFigiCallAt = Date.now();
    return task();
  });
  openFigiQueue = run.catch(() => undefined);
  return run;
}

export function isValidIsoDate(dateStr: string): boolean {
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

async function fetchOpenFigiJson<T>(url: string, payload: unknown): Promise<T | null> {
  return enqueueOpenFigi(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Vega-NTB-OMO-Calculator/1.0',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(12000),
      });

      if (response.status === 429) {
        await sleep(3000 * (attempt + 1));
        continue;
      }
      if (!response.ok) {
        return null;
      }
      return (await response.json()) as T;
    }
    return null;
  });
}

function getOrderedOmoLetters(): string[] {
  const startIdx = Math.max(0, ALPHABET.indexOf(latestDiscoveredOmoLetter));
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

async function discoverNtbIsin(dateStr: string): Promise<IsinLookupResult> {
  const candidates: Array<{ tenorCode: '03' | '02' | '01'; isin: string }> = [
    { tenorCode: '03', isin: buildNtbIsin(dateStr, '03') },
    { tenorCode: '02', isin: buildNtbIsin(dateStr, '02') },
    { tenorCode: '01', isin: buildNtbIsin(dateStr, '01') },
  ];

  const mapped = await fetchOpenFigiJson<OpenFigiMappingResponseItem[]>(
    OPENFIGI_MAPPING_URL,
    candidates.map((c) => ({ idType: 'ID_ISIN', idValue: c.isin }))
  );

  if (!Array.isArray(mapped)) {
    throw new Error('Upstream ISIN lookup unavailable');
  }

  for (let i = 0; i < candidates.length; i++) {
    const hit = mapped[i]?.data?.[0];
    if (hit && VALID_ISIN_REGEX.test(candidates[i].isin)) {
      return {
        isin: candidates[i].isin,
        ticker: hit.ticker,
        checkedAt: Date.now(),
      };
    }
  }

  return { isin: '', checkedAt: Date.now() };
}

async function discoverOmoIsin(dateStr: string): Promise<IsinLookupResult> {
  const filtered = await fetchOpenFigiJson<OpenFigiFilterResponse>(OPENFIGI_FILTER_URL, {
    query: 'NGOMOB',
    marketSecDes: 'Govt',
    maturity: [dateStr, dateStr],
  });

  if (!filtered) {
    throw new Error('Upstream ISIN lookup unavailable');
  }

  if (!filtered.data || filtered.data.length === 0) {
    return { isin: '', checkedAt: Date.now() };
  }

  const [y, m, d] = dateStr.split('-');
  const ddmm = `${d}${m}${y.slice(2)}`;
  const letters = getOrderedOmoLetters();
  let hadUpstreamFailure = false;

  for (const letter of letters) {
    const batch = OMO_DIGITS.map((digit) => {
      const base11 = `NGO${digit}${letter}${ddmm}`;
      return `${base11}${computeIsinCheckDigit(base11)}`;
    });

    const mapped = await fetchOpenFigiJson<OpenFigiMappingResponseItem[]>(
      OPENFIGI_MAPPING_URL,
      batch.map((idValue) => ({ idType: 'ID_ISIN', idValue }))
    );

    if (!Array.isArray(mapped)) {
      hadUpstreamFailure = true;
      continue;
    }

    for (let i = 0; i < batch.length; i++) {
      const hit = mapped[i]?.data?.[0];
      if (hit && VALID_ISIN_REGEX.test(batch[i])) {
        const currentIdx = ALPHABET.indexOf(latestDiscoveredOmoLetter);
        const foundIdx = ALPHABET.indexOf(letter);
        const forwardDelta = (foundIdx - currentIdx + ALPHABET.length) % ALPHABET.length;
        if (forwardDelta > 0 && forwardDelta <= 8) {
          latestDiscoveredOmoLetter = letter;
        }
        return {
          isin: batch[i],
          ticker: hit.ticker,
          checkedAt: Date.now(),
        };
      }
    }
  }

  if (hadUpstreamFailure) {
    throw new Error('Upstream ISIN lookup incomplete');
  }

  return { isin: '', checkedAt: Date.now() };
}

export async function resolveIsin(dateStr: string, type: 'NTB' | 'OMO'): Promise<IsinLookupResult> {
  const staticIsin = getBillIsin(dateStr, type);
  if (staticIsin) {
    return { isin: staticIsin, checkedAt: Date.now() };
  }

  const cacheKey = `${type}:${dateStr}`;
  const cached = isinCache.get(cacheKey);
  if (cached) {
    if (cached.isin || Date.now() - cached.checkedAt < NEGATIVE_CACHE_TTL_MS) {
      return cached;
    }
  }

  const existing = inFlightLookups.get(cacheKey);
  if (existing) {
    return existing;
  }

  const lookupPromise = (type === 'NTB' ? discoverNtbIsin(dateStr) : discoverOmoIsin(dateStr))
    .then((entry) => {
      isinCache.set(cacheKey, entry);
      return entry;
    })
    .finally(() => {
      inFlightLookups.delete(cacheKey);
    });

  inFlightLookups.set(cacheKey, lookupPromise);
  return lookupPromise;
}
