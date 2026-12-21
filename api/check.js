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

const WA_LINK_REGEX = /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]{15,35}$/;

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
  const url = String(rawUrl || '')
    .trim()
    .replace(/^https?:\/\//i, 'https://')
    .split(/[?#]/)[0];

  if (!WA_LINK_REGEX.test(url)) {
    return { url, ok: false, hasTitle: false, hasPic: false, title: '', image: '' };
  }

  try {
    const res = await fetch(url, {
      headers: HEADERS,
      redirect: 'follow',
      signal: AbortSignal.timeout(8000)
    });

    if (!res.ok) {
      return { url, ok: false, hasTitle: false, hasPic: false, title: '', image: '' };
    }

    const html = await res.text();
    const title = getMeta(html, 'og:title');
    const image = getMeta(html, 'og:image');

    const hasTitle = !INVALID_TITLES.has(title.toLowerCase());
    const hasPic = Boolean(image) && image.includes('pps.whatsapp.net');

    return {
      url,
      ok: true,
      hasTitle,
      hasPic,
      title,
      image: hasPic ? image : ''
    };
  } catch {
    return { url, ok: false, hasTitle: false, hasPic: false, title: '', image: '' };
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
