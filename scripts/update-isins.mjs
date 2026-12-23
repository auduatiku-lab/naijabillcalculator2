#!/usr/bin/env node
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Automatically discovers and verifies newly issued CBN NTB and OMO ISINs
 * from OpenFIGI/Bloomberg and writes them to public/isins.json.
 * Designed to run automatically on a schedule via GitHub Actions.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT_PATH = path.resolve(__dirname, '../public/isins.json');

const OPENFIGI_MAPPING_URL = 'https://api.openfigi.com/v3/mapping';
const OPENFIGI_FILTER_URL = 'https://api.openfigi.com/v3/filter';
const VALID_ISIN_REGEX = /^NG[OT][0-9A-Z]{8}\d$/;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const OMO_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];

function computeIsinCheckDigit(base11) {
  let digits = '';
  for (const ch of base11.toUpperCase()) {
    if (ch >= 'A' && ch <= 'Z') {
      digits += String(ch.charCodeAt(0) - 55);
    } else {
      digits += ch;
    }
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

function buildNtbIsin(dateStr, tenorCode) {
  const [y, m, d] = dateStr.split('-');
  const base11 = `NGT${tenorCode}${d}${m}${y.slice(2)}`;
  return `${base11}${computeIsinCheckDigit(base11)}`;
}

const SEED_NTB_ISSUES = [
  ['2026-11-26', '01'],
  ['2026-12-03', '03'],
  ['2026-12-10', '03'],
  ['2026-12-17', '03'],
  ['2026-12-24', '01'],
  ['2027-01-07', '03'],
  ['2027-01-14', '02'],
  ['2027-01-21', '03'],
  ['2027-01-28', '02'],
  ['2027-02-04', '03'],
  ['2027-02-11', '02'],
  ['2027-02-18', '03'],
  ['2027-02-25', '02'],
  ['2027-03-04', '03'],
  ['2027-03-11', '03'],
  ['2027-03-18', '03'],
  ['2027-03-25', '03'],
  ['2027-04-08', '03'],
  ['2027-04-15', '02'],
  ['2027-04-22', '03'],
  ['2027-04-29', '02'],
  ['2027-05-06', '03'],
  ['2027-05-13', '02'],
  ['2027-05-20', '03'],
  ['2027-05-27', '02'],
  ['2027-06-03', '03'],
  ['2027-06-10', '02'],
  ['2027-06-17', '03'],
  ['2027-07-08', '03'],
  ['2027-07-15', '03'],
  ['2027-07-29', '03'],
  ['2027-08-12', '03'],
  ['2027-08-26', '03'],
  ['2027-09-02', '03'],
  ['2027-09-09', '03'],
  ['2027-09-23', '03'],
  ['2027-10-07', '03'],
  ['2027-10-14', '03'],
  ['2027-10-28', '03'],
  ['2027-11-04', '03'],
  ['2027-11-11', '03'],
  ['2027-11-25', '03'],
  ['2027-12-02', '03'],
  ['2027-12-09', '03'],
  ['2027-12-16', '03'],
];

const SEED_DATA = {
  latestOmoLetter: 'M',
  specialOmoDates: [
    '2027-01-07',
    '2027-01-14',
    '2027-01-21',
    '2027-01-28',
    '2027-04-26',
  ],
  ntb: Object.fromEntries(
    SEED_NTB_ISSUES.map(([dateStr, tenorCode]) => [dateStr, buildNtbIsin(dateStr, tenorCode)])
  ),
  omo: {
    '2026-11-17': 'NGO8H1711260',
    '2026-12-01': 'NGO1H0112267',
    '2026-12-08': 'NGO7H0812269',
    '2026-12-15': 'NGO3J1512269',
    '2026-12-22': 'NGO2J2212267',
    '2026-12-29': 'NGO4J2912268',
    '2027-01-05': 'NGO5J0501276',
    '2027-01-12': 'NGO5G1201278',
    '2027-01-19': 'NGO6G1901271',
    '2027-01-26': 'NGO6J2601270',
    '2027-02-02': 'NGO7J0202277',
    '2027-02-09': 'NGO8J0902270',
    '2027-02-16': 'NGO9J1602273',
    '2027-02-23': 'NGO1K2302274',
    '2027-03-02': 'NGO6K0203275',
    '2027-03-09': 'NGO8K0903276',
    '2027-03-16': 'NGO1L1603274',
    '2027-03-23': 'NGO2K2303270',
    '2027-03-30': 'NGO3K3003273',
    '2027-04-06': 'NGO7K0604272',
    '2027-04-13': 'NGO5L1304270',
    '2027-04-20': 'NGO9K2004279',
    '2027-05-04': 'NGO2L0405273',
    '2027-05-18': 'NGO7L1805272',
    '2027-05-25': 'NGO9L2505273',
    '2027-06-22': 'NGO4K2206271',
    '2027-07-20': 'NGO1I2007273',
    '2027-08-03': 'NGO3L0308277',
    '2027-09-07': 'NGO1M0709278',
    '2027-10-05': 'NGO6L0510271',
    '2027-10-19': 'NGO8L1910278',
    '2027-11-02': 'NGO4L0211271',
  },
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchOpenFigi(url, payload) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Vega-NTB-OMO-Calculator/1.0',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 429) {
      await sleep(12000 * (attempt + 1));
      continue;
    }
    if (!res.ok) {
      throw new Error(`OpenFIGI HTTP ${res.status}`);
    }
    return await res.json();
  }
  throw new Error('OpenFIGI rate limited');
}

function parseTickerDate(ticker) {
  const m = String(ticker || '').match(/\b(\d{2})\/(\d{2})\/(\d{2})\b/);
  if (!m) return null;
  const [, mm, dd, yy] = m;
  return `20${yy}-${mm}-${dd}`;
}

function getOrderedLetters(latestLetter) {
  const startIdx = Math.max(0, ALPHABET.indexOf(latestLetter));
  const ordered = [];
  for (let offset = 0; offset <= 7; offset++) {
    ordered.push(ALPHABET[(startIdx + offset) % ALPHABET.length]);
  }
  for (let offset = 1; offset <= 2; offset++) {
    const prev = ALPHABET[(startIdx - offset + ALPHABET.length) % ALPHABET.length];
    if (!ordered.includes(prev)) ordered.push(prev);
  }
  return ordered;
}

function sortRecord(obj) {
  return Object.fromEntries(
    Object.entries(obj).sort(([a], [b]) => a.localeCompare(b))
  );
}

async function main() {
  let current = {
    latestOmoLetter: SEED_DATA.latestOmoLetter,
    specialOmoDates: new Set(SEED_DATA.specialOmoDates),
    ntb: { ...SEED_DATA.ntb },
    omo: { ...SEED_DATA.omo },
  };

  try {
    const raw = await fs.readFile(OUTPUT_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      current.latestOmoLetter =
        typeof parsed.latestOmoLetter === 'string' && /^[A-Z]$/.test(parsed.latestOmoLetter)
          ? parsed.latestOmoLetter
          : current.latestOmoLetter;
      if (Array.isArray(parsed.specialOmoDates)) {
        for (const d of parsed.specialOmoDates) {
          if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
            current.specialOmoDates.add(d);
          }
        }
      }
      current.ntb = { ...current.ntb, ...(parsed.ntb || {}) };
      current.omo = { ...current.omo, ...(parsed.omo || {}) };
    }
  } catch {
    // First run; use SEED_DATA
  }

  const today = new Date();
  const startDate = today.toISOString().slice(0, 10);
  const endObj = new Date(today);
  endObj.setFullYear(endObj.getFullYear() + 2);
  const endDate = endObj.toISOString().slice(0, 10);

  let addedCount = 0;

  // 1. Discover any new NTB maturities
  const ntbFilter = await fetchOpenFigi(OPENFIGI_FILTER_URL, {
    query: 'NIGTB',
    marketSecDes: 'Govt',
    maturity: [startDate, endDate],
  });
  await sleep(600);

  const ntbDates = [...new Set((ntbFilter.data || []).map((x) => parseTickerDate(x.ticker)).filter(Boolean))].sort();
  for (const dateStr of ntbDates) {
    if (current.ntb[dateStr]) continue;
    const candidates = ['03', '02', '01'].map((code) => buildNtbIsin(dateStr, code));
    const mapped = await fetchOpenFigi(
      OPENFIGI_MAPPING_URL,
      candidates.map((idValue) => ({ idType: 'ID_ISIN', idValue }))
    );
    await sleep(600);

    for (let i = 0; i < candidates.length; i++) {
      if (mapped[i]?.data?.length && VALID_ISIN_REGEX.test(candidates[i])) {
        current.ntb[dateStr] = candidates[i];
        addedCount++;
        console.log(`Discovered NTB ${dateStr}: ${candidates[i]}`);
        break;
      }
    }
  }

  // 2. Discover any new OMO maturities (Tuesday maturities + any newly issued dates)
  const omoFilter = await fetchOpenFigi(OPENFIGI_FILTER_URL, {
    query: 'NGOMOB',
    marketSecDes: 'Govt',
    maturity: [startDate, endDate],
  });
  await sleep(600);

  const omoDates = [...new Set((omoFilter.data || []).map((x) => parseTickerDate(x.ticker)).filter(Boolean))].sort();
  for (const dateStr of omoDates) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dayOfWeek = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    if (dayOfWeek !== 2) {
      current.specialOmoDates.add(dateStr);
    }
    if (current.omo[dateStr]) continue;
    // Skip legacy early-2026 non-Tuesday OMOs (maturing Jan-Apr 2027) so we don't burn rate limit on old series
    if (dayOfWeek !== 2 && dateStr < '2027-05-01') continue;

    const ddmm = `${String(d).padStart(2, '0')}${String(m).padStart(2, '0')}${String(y).slice(2)}`;
    const letters = getOrderedLetters(current.latestOmoLetter);
    let found = null;

    for (const letter of letters) {
      const batch = OMO_DIGITS.map((digit) => {
        const base11 = `NGO${digit}${letter}${ddmm}`;
        return `${base11}${computeIsinCheckDigit(base11)}`;
      });
      const mapped = await fetchOpenFigi(
        OPENFIGI_MAPPING_URL,
        batch.map((idValue) => ({ idType: 'ID_ISIN', idValue }))
      );
      await sleep(2600);

      for (let i = 0; i < batch.length; i++) {
        if (mapped[i]?.data?.length && VALID_ISIN_REGEX.test(batch[i])) {
          found = { isin: batch[i], letter };
          break;
        }
      }
      if (found) break;
    }

    if (found) {
      current.omo[dateStr] = found.isin;
      const curIdx = ALPHABET.indexOf(current.latestOmoLetter);
      const newIdx = ALPHABET.indexOf(found.letter);
      const forwardDelta = (newIdx - curIdx + ALPHABET.length) % ALPHABET.length;
      if (forwardDelta > 0 && forwardDelta <= 8) {
        current.latestOmoLetter = found.letter;
      }
      addedCount++;
      console.log(`Discovered OMO ${dateStr}: ${found.isin}`);
    }
  }

  const sortedSpecialOmoDates = [...current.specialOmoDates].sort();
  const nextPayload = {
    updatedAt: new Date().toISOString(),
    latestOmoLetter: current.latestOmoLetter,
    specialOmoDates: sortedSpecialOmoDates,
    ntb: sortRecord(current.ntb),
    omo: sortRecord(current.omo),
  };

  let existingWithoutTimestamp = '';
  try {
    const prev = JSON.parse(await fs.readFile(OUTPUT_PATH, 'utf8'));
    existingWithoutTimestamp = JSON.stringify({
      latestOmoLetter: prev.latestOmoLetter,
      specialOmoDates: prev.specialOmoDates || [],
      ntb: prev.ntb,
      omo: prev.omo,
    });
  } catch {
    // File does not exist yet
  }

  const nextWithoutTimestamp = JSON.stringify({
    latestOmoLetter: nextPayload.latestOmoLetter,
    specialOmoDates: nextPayload.specialOmoDates,
    ntb: nextPayload.ntb,
    omo: nextPayload.omo,
  });

  if (existingWithoutTimestamp !== nextWithoutTimestamp) {
    await fs.writeFile(OUTPUT_PATH, JSON.stringify(nextPayload, null, 2) + '\n', 'utf8');
    console.log(`Updated public/isins.json (${addedCount} new ISIN(s) added).`);
  } else {
    console.log('No new ISINs found; public/isins.json is up to date.');
  }
}

main().catch((err) => {
  console.error('Failed to update ISINs:', err);
  process.exit(1);
});
