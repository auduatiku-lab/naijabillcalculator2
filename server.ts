/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import { isValidIsoDate, resolveIsin } from './src/isinDiscovery.ts';

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;

  app.disable('x-powered-by');

  app.get('/api/isin', async (req: Request, res: Response) => {
    const rawDate = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const rawType = typeof req.query.type === 'string' ? req.query.type.trim().toUpperCase() : '';

    if (!isValidIsoDate(rawDate) || (rawType !== 'NTB' && rawType !== 'OMO')) {
      res.status(400).json({ error: 'Invalid maturity date or bill type.' });
      return;
    }

    try {
      const result = await resolveIsin(rawDate, rawType);
      res.json({
        date: rawDate,
        type: rawType,
        isin: result.isin,
        ticker: result.ticker ?? null,
      });
    } catch {
      res.status(502).json({ error: 'Unable to verify ISIN at this time.' });
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
