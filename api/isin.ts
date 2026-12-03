/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { isValidIsoDate, resolveIsin } from '../src/isinDiscovery.ts';

/**
 * Serverless API handler for deployments on platforms like Vercel (Web Standard API).
 * Automatically handles GET /api/isin?date=YYYY-MM-DD&type=NTB|OMO when deployed from GitHub.
 */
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
    const result = await resolveIsin(rawDate, rawType);
    const cacheHeader = result.isin
      ? 'public, s-maxage=86400, stale-while-revalidate=604800'
      : 'public, s-maxage=3600';

    return Response.json(
      {
        date: rawDate,
        type: rawType,
        isin: result.isin,
        ticker: result.ticker ?? null,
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
