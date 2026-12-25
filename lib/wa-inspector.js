const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Linux; Android 14; SM-S928B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 Edg/129.0.0.0'
];

const INVALID_TITLES = new Set([
  '',
  'whatsapp group invite',
  'undangan grup whatsapp',
  'undangan chat grup whatsapp',
  'undangan obrolan grup',
  'share on whatsapp',
  'bagikan di whatsapp',
  'whatsapp',
  'log in or sign up',
  'whatsapp web',
  'join group chat',
  'bergabung ke chat'
]);

const INVALID_TITLE_PATTERNS = /(belum menginstal|don'?t have whatsapp|looks like you|download whatsapp|unduh whatsapp|get whatsapp|install whatsapp|sepertinya anda|whatsapp group invite|undangan grup whatsapp|undangan obrolan grup)/i;

// Terima full link WhatsApp termasuk parameter seperti ?s=cl&p=a&iam=2 tanpa memotongnya
const WA_FULL_LINK_REGEX = /^https:\/\/chat\.whatsapp\.com\/[^\s]+$/i;
const DEFAULT_IMG_REGEX = /(static\.whatsapp\.net|rsrc\.php|whatsapp\.com\/img|fbcdn\.net\/rsrc|whatsapp_logo|wa_og)/i;
const RATE_LIMIT_HTML_REGEX = /(too many requests|rate.?limit|temporarily blocked|try again later|access denied|you'?re temporarily blocked)/i;

function safeFromCodePoint(num) {
  try {
    return Number.isFinite(num) && num >= 0 && num <= 0x10ffff ? String.fromCodePoint(num) : '';
  } catch {
    return '';
  }
}

function decodeEntities(str) {
  return String(str || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeFromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getMetaTag(html, prop) {
  const target = prop.toLowerCase();
  const metaRe = /<meta\b[^>]*>/gi;
  let tagMatch;
  let foundEmpty = false;

  while ((tagMatch = metaRe.exec(html)) !== null) {
    const tag = tagMatch[0];
    const propMatch = tag.match(/\b(?:property|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!propMatch) continue;
    const foundProp = (propMatch[1] ?? propMatch[2] ?? propMatch[3] ?? '').trim().toLowerCase();
    if (foundProp !== target) continue;

    const contentMatch = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (contentMatch) {
      const rawVal = contentMatch[1] ?? contentMatch[2] ?? contentMatch[3] ?? '';
      const decoded = decodeEntities(rawVal);
      if (decoded) {
        return { exists: true, value: decoded };
      }
      foundEmpty = true;
    } else {
      foundEmpty = true;
    }
  }

  return { exists: foundEmpty, value: '' };
}

function getRealProfileImage(html) {
  const ogImg = getMetaTag(html, 'og:image');
  if (ogImg.value && /^https?:\/\//i.test(ogImg.value) && !DEFAULT_IMG_REGEX.test(ogImg.value)) {
    return ogImg.value;
  }

  const twImg = getMetaTag(html, 'twitter:image');
  if (twImg.value && /^https?:\/\//i.test(twImg.value) && !DEFAULT_IMG_REGEX.test(twImg.value)) {
    return twImg.value;
  }

  const ppsMatch = html.match(/https:\/\/pps\.whatsapp\.net\/[^\s"'<>]+/i);
  if (ppsMatch && ppsMatch[0]) {
    const cleaned = decodeEntities(ppsMatch[0]);
    if (!DEFAULT_IMG_REGEX.test(cleaned)) return cleaned;
  }

  return '';
}

function isValidGroupTitle(title) {
  const clean = String(title || '').trim();
  if (!clean) return false;
  if (INVALID_TITLES.has(clean.toLowerCase())) return false;
  if (INVALID_TITLE_PATTERNS.test(clean)) return false;
  return true;
}

function extractBaseInviteUrl(fullUrl) {
  const m = fullUrl.match(/^https:\/\/chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]+)/i);
  return m ? `https://chat.whatsapp.com/${m[1]}` : '';
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return 0;
  const sec = Number(headerVal);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(Math.max(Math.round(sec * 1000), 15000), 180000);
  }
  const dt = Date.parse(headerVal);
  if (Number.isFinite(dt)) {
    const diff = dt - Date.now();
    if (diff > 0) return Math.min(Math.max(diff, 15000), 180000);
  }
  return 0;
}

async function fetchWithTimeout(url, options, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function inspectUrl(rawUrl, idx = 0, attempt = 0) {
  const fullUrl = String(rawUrl || '')
    .trim()
    .replace(/^https:\/\//i, 'https://');

  if (!WA_FULL_LINK_REGEX.test(fullUrl)) {
    return {
      url: fullUrl,
      verified: true,
      ok: true,
      hasTitle: false,
      hasPic: false,
      title: 'Undangan Grup WhatsApp',
      description: 'Undangan obrolan grup',
      image: '',
      statusCode: 0
    };
  }

  const baseUrl = extractBaseInviteUrl(fullUrl);
  if (!baseUrl) {
    return {
      url: fullUrl,
      verified: true,
      ok: true,
      hasTitle: false,
      hasPic: false,
      title: 'Undangan Grup WhatsApp',
      description: 'Undangan obrolan grup',
      image: '',
      statusCode: 0
    };
  }

  const ua = USER_AGENTS[(idx + attempt) % USER_AGENTS.length];
  const headers = {
    'User-Agent': ua,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Upgrade-Insecure-Requests': '1'
  };

  try {
    const res = await fetchWithTimeout(baseUrl, { headers, redirect: 'follow' }, 8000);

    if (res.status === 429 || res.status === 403 || res.status >= 500) {
      return {
        url: fullUrl,
        verified: false,
        rateLimited: res.status === 429 || res.status === 403,
        retryAfterMs: parseRetryAfterMs(res.headers.get('retry-after')),
        statusCode: res.status,
        error: `HTTP ${res.status}`
      };
    }

    if (res.status === 404 || res.status === 410) {
      return {
        url: fullUrl,
        verified: true,
        ok: true,
        hasTitle: false,
        hasPic: false,
        title: 'Undangan Grup WhatsApp',
        description: 'Undangan obrolan grup',
        image: '',
        statusCode: res.status
      };
    }

    if (!res.ok) {
      return {
        url: fullUrl,
        verified: false,
        rateLimited: false,
        retryAfterMs: 0,
        statusCode: res.status,
        error: `HTTP ${res.status}`
      };
    }

    const html = await res.text();
    if (!html || html.length < 300 || RATE_LIMIT_HTML_REGEX.test(html)) {
      return {
        url: fullUrl,
        verified: false,
        rateLimited: true,
        retryAfterMs: 0,
        statusCode: res.status,
        error: 'Limit sementara WA'
      };
    }

    const ogTitle = getMetaTag(html, 'og:title');
    const twTitle = getMetaTag(html, 'twitter:title');
    const ogDesc = getMetaTag(html, 'og:description');
    const ogImg = getMetaTag(html, 'og:image');

    const looksLikeWhatsApp = ogTitle.exists || twTitle.exists || ogImg.exists || /whatsapp/i.test(html);
    if (!looksLikeWhatsApp) {
      return {
        url: fullUrl,
        verified: false,
        rateLimited: true,
        retryAfterMs: 0,
        statusCode: res.status,
        error: 'Halaman bukan preview WA'
      };
    }

    const rawTitle = ogTitle.value || twTitle.value || '';
    const hasTitle = isValidGroupTitle(rawTitle);
    const image = getRealProfileImage(html);
    const hasPic = Boolean(image);

    const rawDesc = ogDesc.value || '';
    const description = rawDesc && !/whatsapp group invite/i.test(rawDesc) ? rawDesc : 'Undangan obrolan grup';

    return {
      url: fullUrl,
      verified: true,
      ok: true,
      hasTitle,
      hasPic,
      title: hasTitle ? rawTitle : 'Undangan Grup WhatsApp',
      description,
      image: hasPic ? image : '',
      statusCode: res.status
    };
  } catch {
    return {
      url: fullUrl,
      verified: false,
      rateLimited: false,
      retryAfterMs: 0,
      statusCode: 0,
      error: 'Timeout / koneksi terputus'
    };
  }
}

export async function handleEdgeRequest(req, sourceName = 'edge') {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'content-type': 'application/json; charset=utf-8' }
    });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const urls = Array.isArray(body.urls) ? body.urls.slice(0, 1) : [];

    if (!urls.length) {
      return new Response(JSON.stringify({ error: 'Daftar URL kosong' }), {
        status: 400,
        headers: { 'content-type': 'application/json; charset=utf-8' }
      });
    }

    const idx = Number.isFinite(Number(body.index)) ? Number(body.index) : 0;
    const attempt = Number.isFinite(Number(body.attempt)) ? Number(body.attempt) : 0;
    const item = await inspectUrl(urls[0], idx, attempt);
    return new Response(JSON.stringify({ results: [item], source: sourceName }), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: (err && err.message) || 'Internal Server Error' }), {
      status: 500,
      headers: { 'content-type': 'application/json; charset=utf-8' }
    });
  }
}
