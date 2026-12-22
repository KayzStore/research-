const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
];

const INVALID_TITLES = new Set([
  '',
  'whatsapp group invite',
  'undangan grup whatsapp',
  'undangan chat grup whatsapp',
  'share on whatsapp',
  'bagikan di whatsapp',
  'whatsapp',
  'log in or sign up',
  'whatsapp web'
]);

// Terima full link WhatsApp termasuk parameter seperti ?s=cl&p=a&iam=2 tanpa memotongnya
const WA_FULL_LINK_REGEX = /^https:\/\/chat\.whatsapp\.com\/[^\s]+$/i;
const DEFAULT_IMG_REGEX = /(static\.whatsapp\.net|rsrc\.php|whatsapp\.com\/img|fbcdn\.net\/rsrc|whatsapp_logo|wa_og)/i;
const RATE_LIMIT_HTML_REGEX = /(too many requests|rate.?limit|temporarily blocked|try again later|access denied)/i;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function decodeEntities(str) {
  return String(str || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function getMeta(html, prop) {
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']*)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${prop}["']`, 'i')
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m && m[1]) return decodeEntities(m[1]);
  }
  return '';
}

function getFallbackTitle(html) {
  // Cadangan jika og:title kosong tapi nama grup ada di elemen heading halaman undangan WA
  const h3 = html.match(/<h3[^>]*class=["'][^"']*_9vd5[^"']*["'][^>]*>([^<]+)<\/h3>/i);
  if (h3 && h3[1]) return decodeEntities(h3[1]);
  return getMeta(html, 'twitter:title');
}

function getFallbackImage(html) {
  const tw = getMeta(html, 'twitter:image');
  if (tw) return tw;
  const img = html.match(/<img[^>]*class=["'][^"']*_9vx6[^"']*["'][^>]+src=["']([^"']+)["']/i);
  if (img && img[1]) return decodeEntities(img[1]);
  return '';
}

function extractBaseInviteUrl(fullUrl) {
  const m = fullUrl.match(/^https:\/\/chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9]+)/i);
  return m ? `https://chat.whatsapp.com/${m[1]}` : fullUrl;
}

async function fetchOnce(targetUrl, uaIndex = 0) {
  const ua = USER_AGENTS[uaIndex % USER_AGENTS.length];
  const res = await fetch(targetUrl, {
    headers: {
      'User-Agent': ua,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9,id;q=0.8',
      'Cache-Control': 'no-cache',
      Pragma: 'no-cache'
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(4500)
  });

  if (res.status === 429 || res.status === 403 || res.status >= 500) {
    return { retryable: true, reason: `HTTP ${res.status} (limit sementara)` };
  }

  if (!res.ok) {
    return { retryable: false, ok: false, hasTitle: false, hasPic: false, title: '', image: '', reason: `HTTP ${res.status}` };
  }

  const html = await res.text();
  if (!html || html.length < 800 || RATE_LIMIT_HTML_REGEX.test(html)) {
    return { retryable: true, reason: 'Respon kosong / limit sementara' };
  }

  const title = getMeta(html, 'og:title') || getFallbackTitle(html);
  const image = getMeta(html, 'og:image') || getFallbackImage(html);

  const hasTitle = Boolean(title) && !INVALID_TITLES.has(title.toLowerCase());
  const hasPic = Boolean(image) && /^https?:\/\//i.test(image) && !DEFAULT_IMG_REGEX.test(image);

  return {
    retryable: false,
    ok: true,
    hasTitle,
    hasPic,
    title: hasTitle ? title : '',
    image: hasPic ? image : '',
    reason: !hasTitle ? 'Undangan tidak aktif / dicabut' : !hasPic ? 'Aktif tanpa foto profil' : 'Aktif'
  };
}

async function inspectUrl(rawUrl, idx = 0) {
  const fullUrl = String(rawUrl || '')
    .trim()
    .replace(/^https:\/\//i, 'https://');

  if (!WA_FULL_LINK_REGEX.test(fullUrl)) {
    return {
      url: fullUrl,
      ok: false,
      retryable: false,
      hasTitle: false,
      hasPic: false,
      title: '',
      image: '',
      reason: 'Format URL bukan grup WhatsApp'
    };
  }

  const baseUrl = extractBaseInviteUrl(fullUrl);
  let lastResult = null;

  // Maksimal 2 percobaan per link:
  // Percobaan 1: cek fullUrl
  // Percobaan 2 (jika timeout/limit/gagal baca): jeda 650ms lalu cek lewat baseUrl bersih (hasil tetap kembalikan fullUrl)
  for (let attempt = 0; attempt < 2; attempt++) {
    const target = attempt === 0 ? fullUrl : baseUrl;
    try {
      const r = await fetchOnce(target, idx + attempt);
      lastResult = r;

      // Jika sudah jelas aktif dengan profil, langsung selesai
      if (!r.retryable && r.ok && r.hasTitle && r.hasPic) {
        return { url: fullUrl, ...r };
      }

      // Jika percobaan 1 gagal karena limit/timeout, atau tidak terbaca padahal URL punya query param, coba ulang sekali
      const shouldRetry =
        attempt === 0 &&
        (r.retryable || (!r.hasTitle && baseUrl !== fullUrl) || (r.hasTitle && !r.hasPic));

      if (shouldRetry) {
        await sleep(650);
        continue;
      }

      return { url: fullUrl, ...r };
    } catch {
      lastResult = {
        retryable: true,
        ok: false,
        hasTitle: false,
        hasPic: false,
        title: '',
        image: '',
        reason: 'Timeout / koneksi terputus'
      };
      if (attempt === 0) {
        await sleep(650);
      }
    }
  }

  return {
    url: fullUrl,
    ok: Boolean(lastResult?.ok),
    retryable: Boolean(lastResult?.retryable),
    hasTitle: Boolean(lastResult?.hasTitle),
    hasPic: Boolean(lastResult?.hasPic),
    title: lastResult?.title || '',
    image: lastResult?.image || '',
    reason: lastResult?.reason || 'Gagal memeriksa link'
  };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    // Batasi maksimal 3 URL per request agar tidak buru-buru dan aman dari timeout Vercel
    const urls = Array.isArray(body.urls) ? body.urls.slice(0, 3) : [];

    if (!urls.length) {
      return res.status(400).json({ error: 'Daftar URL kosong' });
    }

    // Cek berurutan (1 per 1) dengan jeda halus agar WhatsApp tidak memblokir request paralel
    const results = [];
    for (let i = 0; i < urls.length; i++) {
      const item = await inspectUrl(urls[i], i);
      results.push(item);
      if (i + 1 < urls.length) {
        await sleep(350);
      }
    }

    return res.status(200).json({ results });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Internal Server Error' });
  }
}
