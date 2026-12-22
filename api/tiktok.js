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

function parseCommentBatch(comments, fallbackVideoId = '') {
  const texts = [];
  const replyTargets = [];
  const commentIds = [];

  for (const c of comments) {
    if (!c) continue;
    const cid = String(c.id || c.cid || '').trim();
    if (cid) commentIds.push(cid);

    if (c.text) texts.push(c.text);

    // Cek jika API menyertakan preview balasan langsung di dalam objek komentar
    if (Array.isArray(c.reply_comment)) {
      for (const rc of c.reply_comment) {
        if (rc && rc.text) texts.push(rc.text);
      }
    }

    const replyTotal = Number(c.reply_total ?? c.reply_comment_total ?? 0);
    const vid = String(c.video_id || c.aweme_id || fallbackVideoId || '').trim();
    if (replyTotal > 0 && cid) {
      replyTargets.push({ commentId: cid, videoId: vid, replyTotal });
    }
  }

  const extracted = extractLinksFromText(texts.join('\n'));
  return {
    commentCount: comments.length,
    commentIds,
    waLinks: extracted.waLinks,
    allLinks: extracted.allLinks,
    replyTargets
  };
}

// Fallback langsung ke web API TikTok jika TikWM berhenti/limit di tengah jalan
async function fetchTikTokDirectComments(videoId, cursor) {
  if (!videoId || !/^\d+$/.test(videoId)) return null;
  try {
    const endpoint = `https://www.tiktok.com/api/comment/list/?aid=1988&aweme_id=${encodeURIComponent(videoId)}&count=50&cursor=${cursor}`;
    const resp = await fetch(endpoint, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Referer: 'https://www.tiktok.com/',
        Accept: 'application/json, text/plain, */*'
      },
      signal: AbortSignal.timeout(7000)
    });
    if (!resp.ok) return null;
    const text = await resp.text();
    if (!text || !text.trim().startsWith('{')) return null;
    const json = JSON.parse(text);
    const comments = Array.isArray(json.comments) ? json.comments : [];
    if (!comments.length) return null;
    return {
      comments,
      nextCursor: Number(json.cursor ?? cursor + comments.length),
      hasMore: Boolean(json.has_more ?? json.hasMore),
      total: Number(json.total || 0),
      source: 'direct'
    };
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const url = String(body.url || '').trim();
    const videoId = String(body.videoId || '').trim();
    const action = body.action === 'info' ? 'info' : body.action === 'replies' ? 'replies' : 'comments';
    const cursor = Number(body.cursor || 0);

    if (action === 'replies') {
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
      const replyIds = replies.map(c => String(c?.id || c?.cid || '').trim()).filter(Boolean);
      const combinedText = replies.map(c => c?.text || '').join('\n');
      const extracted = extractLinksFromText(combinedText);

      return res.status(200).json({
        replyCount: replies.length,
        replyIds,
        waLinks: extracted.waLinks,
        allLinks: extracted.allLinks,
        nextCursor: Number(json.data.cursor ?? 0),
        hasMore: Boolean(json.data.hasMore ?? json.data.has_more) && replies.length > 0
      });
    }

    if (action === 'info') {
      if (!url || !/tiktok\.com/i.test(url)) {
        return res.status(400).json({ error: 'Masukkan link video TikTok yang valid.' });
      }

      const resp = await fetch(`${TIKWM_BASE}/?url=${encodeURIComponent(url)}`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'application/json'
        },
        signal: AbortSignal.timeout(9000)
      });

      const json = await resp.json();
      if (!resp.ok || json.code !== 0 || !json.data) {
        return res.status(502).json({
          error: json.msg || 'Gagal mengambil info video TikTok.'
        });
      }

      const caption = json.data.title || '';
      const extracted = extractLinksFromText(caption);
      return res.status(200).json({
        videoId: String(json.data.id || ''),
        commentTotal: Number(json.data.comment_count || 0),
        caption,
        waLinks: extracted.waLinks,
        allLinks: extracted.allLinks
      });
    }

    // action === 'comments'
    const targetParam = body.useVideoId && videoId ? videoId : url || videoId;
    if (!targetParam) {
      return res.status(400).json({ error: 'Masukkan link video TikTok yang valid.' });
    }

    const endpoint = `${TIKWM_BASE}/comment/list?url=${encodeURIComponent(targetParam)}&count=50&cursor=${cursor}`;
    const resp = await fetch(endpoint, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(9000)
    });

    const json = await resp.json();
    const tikwmOk = resp.ok && json.code === 0 && json.data;
    const tikwmComments = tikwmOk && Array.isArray(json.data.comments) ? json.data.comments : [];

    // Jika TikWM kosong/gagal pada halaman lanjutan, coba fallback langsung ke TikTok web API
    if ((!tikwmOk || tikwmComments.length === 0) && videoId) {
      const direct = await fetchTikTokDirectComments(videoId, cursor);
      if (direct && direct.comments.length > 0) {
        const parsed = parseCommentBatch(direct.comments, videoId);
        return res.status(200).json({
          ...parsed,
          total: direct.total,
          nextCursor: direct.nextCursor,
          hasMore: direct.hasMore,
          source: 'direct'
        });
      }
    }

    if (!tikwmOk) {
      return res.status(502).json({
        error: json.msg || 'Gagal mengambil data TikTok (coba lagi beberapa detik).'
      });
    }

    const parsed = parseCommentBatch(tikwmComments, videoId);
    const rawHasMore = Boolean(json.data.hasMore ?? json.data.has_more);
    const rawCursor = Number(json.data.cursor ?? 0);

    return res.status(200).json({
      ...parsed,
      total: Number(json.data.total || 0),
      nextCursor: rawCursor,
      hasMore: rawHasMore,
      source: 'tikwm'
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Terjadi kesalahan server.' });
  }
}
