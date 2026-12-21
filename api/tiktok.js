const TIKWM_BASE = 'https://www.tikwm.com/api';

function extractLinksFromText(text) {
  const waLinks = new Set();
  const allLinks = new Set();
  if (!text) return { waLinks: [], allLinks: [] };

  // Tangkap link WA normal maupun yang diberi spasi (contoh: chat . whatsapp . com / KODE)
  const waRe = /(?:https?\s*:\s*\/\s*\/\s*)?(?:www\s*\.\s*)?chat\s*\.\s*whatsapp\s*\.\s*com\s*\/\s*(?:invite\s*\/\s*)?([A-Za-z0-9]{15,35})/gi;
  let m;
  while ((m = waRe.exec(text)) !== null) {
    const clean = `https://chat.whatsapp.com/${m[1]}`;
    waLinks.add(clean);
    allLinks.add(clean);
  }

  // Tangkap semua link https:// atau http:// lainnya
  const urlRe = /https?:\/\/[^\s"'<>()]+/gi;
  while ((m = urlRe.exec(text)) !== null) {
    const clean = m[0].replace(/[.,!?;:)\]]+$/, '');
    if (!/chat\.whatsapp\.com/i.test(clean)) {
      allLinks.add(clean);
    }
  }

  return {
    waLinks: Array.from(waLinks),
    allLinks: Array.from(allLinks)
  };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const url = String(body.url || '').trim();
    const action = body.action === 'info' ? 'info' : 'comments';
    const cursor = Number(body.cursor || 0);

    if (!url || !/tiktok\.com/i.test(url)) {
      return res.status(400).json({ error: 'Masukkan link video TikTok yang valid.' });
    }

    const endpoint =
      action === 'info'
        ? `${TIKWM_BASE}/?url=${encodeURIComponent(url)}`
        : `${TIKWM_BASE}/comment/list?url=${encodeURIComponent(url)}&count=50&cursor=${cursor}`;

    const resp = await fetch(endpoint, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(9000)
    });

    const json = await resp.json();

    if (!resp.ok || json.code !== 0 || !json.data) {
      return res.status(502).json({
        error: json.msg || 'Gagal mengambil data TikTok (coba lagi beberapa detik).'
      });
    }

    if (action === 'info') {
      const caption = json.data.title || '';
      const extracted = extractLinksFromText(caption);
      return res.status(200).json({
        caption,
        waLinks: extracted.waLinks,
        allLinks: extracted.allLinks
      });
    }

    const comments = Array.isArray(json.data.comments) ? json.data.comments : [];
    const combinedText = comments.map(c => c.text || '').join('\n');
    const extracted = extractLinksFromText(combinedText);

    return res.status(200).json({
      commentCount: comments.length,
      waLinks: extracted.waLinks,
      allLinks: extracted.allLinks,
      nextCursor: json.data.cursor || 0,
      hasMore: Boolean(json.data.hasMore) && comments.length > 0
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Terjadi kesalahan server.' });
  }
}
