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
  'whatsapp web',
  'join group chat'
]);

// Terima full link WhatsApp termasuk parameter seperti ?s=cl&p=a&iam=2 tanpa memotongnya
const WA_FULL_LINK_REGEX = /^https:\/\/chat\.whatsapp\.com\/[^\s]+$/i;
const DEFAULT_IMG_REGEX = /(static\.whatsapp\.net|rsrc\.php|whatsapp\.com\/img|fbcdn\.net\/rsrc|whatsapp_logo|wa_og)/i;
const RATE_LIMIT_HTML_REGEX = /(too many requests|rate.?limit|temporarily blocked|try again later|access denied)/i;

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

function stripTags(str) {
  return decodeEntities(String(str || '').replace(/<[^>]*>/g, ' '));
}

function getMeta(html, prop) {
  const target = prop.toLowerCase();
  const metaRe = /<meta\b[^>]*>/gi;
  let tagMatch;
  while ((tagMatch = metaRe.exec(html)) !== null) {
    const tag = tagMatch[0];
    const propMatch = tag.match(/\b(?:property|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!propMatch) continue;
    const foundProp = (propMatch[1] ?? propMatch[2] ?? propMatch[3] ?? '').trim().toLowerCase();
    if (foundProp !== target) continue;

    const contentMatch = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (contentMatch) {
      const val = contentMatch[1] ?? contentMatch[2] ?? contentMatch[3] ?? '';
      const decoded = decodeEntities(val);
      if (decoded) return decoded;
    }
  }
  return '';
}

function getFallbackTitle(html) {
  const tw = getMeta(html, 'twitter:title');
  if (tw && !INVALID_TITLES.has(tw.toLowerCase())) return tw;

  // Cadangan jika og:title kosong tapi nama grup ada di elemen heading halaman undangan WA
  const headingPatterns = [
    /<h3[^>]*class=(?:"[^"]*(?:_9vd5|_9scr)[^"]*"|'[^']*(?:_9vd5|_9scr)[^']*')[^>]*>([\s\S]*?)<\/h3>/i,
    /<h2[^>]*class=(?:"[^"]*(?:_9vd5|_9scr)[^"]*"|'[^']*(?:_9vd5|_9scr)[^']*')[^>]*>([\s\S]*?)<\/h2>/i
  ];
  for (const re of headingPatterns) {
    const m = html.match(re);
    if (m && m[1]) {
      const text = stripTags(m[1]);
      if (text && !INVALID_TITLES.has(text.toLowerCase())) return text;
    }
  }
  return '';
}

function getFallbackImage(html) {
  const tw = getMeta(html, 'twitter:image');
  if (tw && /^https?:\/\//i.test(tw) && !DEFAULT_IMG_REGEX.test(tw)) return tw;

  const imgRe = /<img\b[^>]*>/gi;
  let m;
  while ((m = imgRe.exec(html)) !== null) {
    const tag = m[0];
    const srcMatch = tag.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (!srcMatch) continue;
    const src = decodeEntities(srcMatch[1] ?? srcMatch[2] ?? '');
    if (!src || !/^https?:\/\//i.test(src) || DEFAULT_IMG_REGEX.test(src)) continue;

    const isGroupAvatarClass = /\bclass\s*=\s*(?:"[^"]*_9vx6[^"]*"|'[^']*_9vx6[^']*')/i.test(tag);
    const isWaAvatarHost = /pps\.whatsapp\.net/i.test(src);
    if (isGroupAvatarClass || isWaAvatarHost) {
      return src;
    }
  }
  return '';
}

function extractBaseInviteUrl(fullUrl) {
  const m = fullUrl.match(/^https:\/\/chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]+)/i);
  return m ? `https://chat.whatsapp.com/${m[1]}` : '';
}

async function inspectUrl(rawUrl, idx = 0) {
  const fullUrl = String(rawUrl || '')
    .trim()
    .replace(/^https:\/\//i, 'https://');

  if (!WA_FULL_LINK_REGEX.test(fullUrl)) {
    return {
      url: fullUrl,
      ok: false,
      hasTitle: false,
      hasPic: false,
      title: '',
      image: '',
      reason: 'Format URL bukan grup WhatsApp'
    };
  }

  const baseUrl = extractBaseInviteUrl(fullUrl);
  if (!baseUrl) {
    return {
      url: fullUrl,
      ok: false,
      hasTitle: false,
      hasPic: false,
      title: '',
      image: '',
      reason: 'Kode undangan tidak valid'
    };
  }

  // Cek tepat 1x (tanpa cek ulang 2x) dengan timeout 9 detik agar halaman preview WA selesai dimuat
  const ua = USER_AGENTS[idx % USER_AGENTS.length];
  try {
    const res = await fetch(baseUrl, {
      headers: {
        'User-Agent': ua,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
        'Sec-Fetch-Dest': 'document',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'none',
        'Upgrade-Insecure-Requests': '1'
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(9000)
    });

    if (res.status === 429 || res.status === 403) {
      return {
        url: fullUrl,
        ok: false,
        hasTitle: false,
        hasPic: false,
        title: '',
        image: '',
        reason: `HTTP ${res.status} (limit sementara)`
      };
    }

    if (!res.ok) {
      return {
        url: fullUrl,
        ok: false,
        hasTitle: false,
        hasPic: false,
        title: '',
        image: '',
        reason: `HTTP ${res.status}`
      };
    }

    const html = await res.text();
    if (!html || html.length < 500 || RATE_LIMIT_HTML_REGEX.test(html)) {
      return {
        url: fullUrl,
        ok: false,
        hasTitle: false,
        hasPic: false,
        title: '',
        image: '',
        reason: 'Respon halaman preview kosong / dibatasi'
      };
    }

    const ogTitle = getMeta(html, 'og:title');
    const title = ogTitle && !INVALID_TITLES.has(ogTitle.toLowerCase()) ? ogTitle : getFallbackTitle(html);

    const ogImage = getMeta(html, 'og:image');
    const validOgImage = ogImage && /^https?:\/\//i.test(ogImage) && !DEFAULT_IMG_REGEX.test(ogImage) ? ogImage : '';
    const image = validOgImage || getFallbackImage(html);

    const hasTitle = Boolean(title) && !INVALID_TITLES.has(title.toLowerCase());
    const hasPic = Boolean(image) && /^https?:\/\//i.test(image) && !DEFAULT_IMG_REGEX.test(image);

    return {
      url: fullUrl,
      ok: true,
      hasTitle,
      hasPic,
      title: hasTitle ? title : '',
      image: hasPic ? image : '',
      reason: !hasTitle ? 'Undangan tidak aktif / dicabut' : !hasPic ? 'Aktif tanpa foto profil' : 'Aktif'
    };
  } catch {
    return {
      url: fullUrl,
      ok: false,
      hasTitle: false,
      hasPic: false,
      title: '',
      image: '',
      reason: 'Timeout / gagal memuat preview'
    };
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    // Proses strictly 1 URL per request agar fokus menunggu preview selesai dimuat
    const urls = Array.isArray(body.urls) ? body.urls.slice(0, 1) : [];

    if (!urls.length) {
      return res.status(400).json({ error: 'Daftar URL kosong' });
    }

    const idx = Number.isFinite(Number(body.index)) ? Number(body.index) : 0;
    const item = await inspectUrl(urls[0], idx);
    return res.status(200).json({ results: [item] });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Internal Server Error' });
  }
}
