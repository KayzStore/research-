const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9'
};

const INVALID_TITLES = new Set([
  '',
  'whatsapp group invite',
  'undangan grup whatsapp',
  'share on whatsapp'
]);

// Terima full link WhatsApp termasuk parameter seperti ?s=cl&p=a&iam=2 tanpa memotongnya
const WA_FULL_LINK_REGEX = /^https:\/\/chat\.whatsapp\.com\/[^\s]+$/i;

function decodeEntities(str) {
  return str
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function getMeta(html, prop) {
  const r1 = new RegExp(`<meta[^>]+property=["']${prop}["'][^>]+content=["']([^"']*)["']`, 'i');
  const r2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+property=["']${prop}["']`, 'i');
  const match = html.match(r1) || html.match(r2);
  return match ? decodeEntities(match[1].trim()) : '';
}

async function inspectUrl(rawUrl) {
  const fullUrl = String(rawUrl || '')
    .trim()
    .replace(/^https:\/\//i, 'https://');

  if (!WA_FULL_LINK_REGEX.test(fullUrl)) {
    return { url: fullUrl, ok: false, hasTitle: false, hasPic: false, title: '', image: '' };
  }

  try {
    const res = await fetch(fullUrl, {
      headers: HEADERS,
      redirect: 'follow',
      signal: AbortSignal.timeout(8000)
    });

    if (!res.ok) {
      return { url: fullUrl, ok: false, hasTitle: false, hasPic: false, title: '', image: '' };
    }

    const html = await res.text();
    const title = getMeta(html, 'og:title');
    const image = getMeta(html, 'og:image');

    const hasTitle = !INVALID_TITLES.has(title.toLowerCase());
    const hasPic = Boolean(image) && image.includes('pps.whatsapp.net');

    return {
      url: fullUrl,
      ok: true,
      hasTitle,
      hasPic,
      title,
      image: hasPic ? image : ''
    };
  } catch {
    return { url: fullUrl, ok: false, hasTitle: false, hasPic: false, title: '', image: '' };
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const urls = Array.isArray(body.urls) ? body.urls.slice(0, 10) : [];

    if (!urls.length) {
      return res.status(400).json({ error: 'Daftar URL kosong' });
    }

    const results = await Promise.all(urls.map(inspectUrl));
    return res.status(200).json({ results });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Internal Server Error' });
  }
}
