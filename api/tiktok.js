const TIKWM_BASE = 'https://www.tikwm.com/api';

function extractLinksFromText(text) {
  const waLinks = new Set();
  const allLinks = new Set();
  if (!text) return { waLinks: [], allLinks: [] };

  // Ambil full link persis dari awal https:// sampai ketemu spasi/baris baru
  const httpsRe = /https:\/\/[^\s]+/gi;
  let m;
  while ((m = httpsRe.exec(text)) !== null) {
    const fullUrl = m[0].replace(/^https:\/\//i, 'https://');
    allLinks.add(fullUrl);
    if (
      fullUrl.toLowerCase().startsWith('https://chat.whatsapp.com/') &&
      fullUrl.length > 'https://chat.whatsapp.com/'.length
    ) {
      waLinks.add(fullUrl);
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
    const action = body.action === 'info' ? 'info' : body.action === 'replies' ? 'replies' : 'comments';
    const cursor = Number(body.cursor || 0);

    if (action === 'replies') {
      const videoId = String(body.videoId || '').trim();
      const commentId = String(body.commentId || '').trim();

      if (!commentId || (!videoId && !url)) {
        return res.status(400).json({ error: 'Parameter videoId/url dan commentId wajib diisi.' });
      }

      const params = new URLSearchParams({
        comment_id: commentId,
        count: '50',
        cursor: String(cursor)
      });
      if (videoId) {
        params.set('video_id', videoId);
      } else {
        params.set('url', url);
      }

      const resp = await fetch(`${TIKWM_BASE}/comment/reply?${params.toString()}`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'application/json'
        },
        signal: AbortSignal.timeout(9000)
      });

      const json = await resp.json();
      if (!resp.ok || json.code !== 0 || !json.data) {
        return res.status(502).json({
          error: json.msg || 'Gagal mengambil balasan komentar dari TikWM.'
        });
      }

      const replies = Array.isArray(json.data.comments) ? json.data.comments : [];
      const combinedText = replies.map(c => c.text || '').join('\n');
      const extracted = extractLinksFromText(combinedText);

      return res.status(200).json({
        replyCount: replies.length,
        waLinks: extracted.waLinks,
        allLinks: extracted.allLinks,
        nextCursor: json.data.cursor || 0,
        hasMore: Boolean(json.data.hasMore) && replies.length > 0
      });
    }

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
        videoId: String(json.data.id || ''),
        caption,
        waLinks: extracted.waLinks,
        allLinks: extracted.allLinks
      });
    }

    const comments = Array.isArray(json.data.comments) ? json.data.comments : [];
    const texts = [];
    const replyTargets = [];

    for (const c of comments) {
      if (c && c.text) texts.push(c.text);

      // Cek jika API menyertakan preview balasan langsung di dalam objek komentar
      if (Array.isArray(c?.reply_comment)) {
        for (const rc of c.reply_comment) {
          if (rc && rc.text) texts.push(rc.text);
        }
      }

      const replyTotal = Number(c?.reply_total ?? c?.reply_comment_total ?? 0);
      const commentId = String(c?.id || c?.cid || '').trim();
      const videoId = String(c?.video_id || '').trim();
      if (replyTotal > 0 && commentId) {
        replyTargets.push({ commentId, videoId, replyTotal });
      }
    }

    const extracted = extractLinksFromText(texts.join('\n'));

    return res.status(200).json({
      commentCount: comments.length,
      waLinks: extracted.waLinks,
      allLinks: extracted.allLinks,
      replyTargets,
      nextCursor: json.data.cursor || 0,
      hasMore: Boolean(json.data.hasMore) && comments.length > 0
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Terjadi kesalahan server.' });
  }
}
