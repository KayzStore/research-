import { inspectUrl } from '../lib/wa-inspector.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const urls = Array.isArray(body.urls) ? body.urls.slice(0, 1) : [];

    if (!urls.length) {
      return res.status(400).json({ error: 'Daftar URL kosong' });
    }

    const idx = Number.isFinite(Number(body.index)) ? Number(body.index) : 0;
    const attempt = Number.isFinite(Number(body.attempt)) ? Number(body.attempt) : 0;
    const item = await inspectUrl(urls[0], idx, attempt);
    return res.status(200).json({ results: [item], source: 'node' });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Internal Server Error' });
  }
}
