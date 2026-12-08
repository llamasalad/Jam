function jsonResponse(body, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('Content-Type', 'application/json');
  return new Response(JSON.stringify(body), { ...init, headers });
}

const DEEZER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  'Accept': 'application/json'
};

function normalizeText(str) {
  return (str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchDeezerJson(url) {
  try {
    const res = await fetch(url, { headers: DEEZER_HEADERS });
    if (!res.ok) {
      let bodySnippet = '';
      try { bodySnippet = (await res.text()).slice(0, 200); } catch (_) { }
      return { ok: false, status: res.status, detail: bodySnippet };
    }
    const data = await res.json();
    if (data && data.error) {
      return { ok: false, status: 502, detail: data.error.message || 'deezer_error' };
    }
    return { ok: true, data };
  } catch (err) {
    return { ok: false, status: 502, detail: err && err.message };
  }
}

function pickBestAlbum(candidates, albumName, artistName) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const targetAlbum = normalizeText(albumName);
  const targetArtist = normalizeText(artistName);

  let best = null;
  let bestScore = -1;

  for (const item of candidates) {
    const candAlbum = normalizeText(item.title);
    const candArtist = normalizeText(item.artist?.name);
    let score = 0;

    if (candAlbum === targetAlbum) score += 10;
    else if (candAlbum.includes(targetAlbum) || targetAlbum.includes(candAlbum)) score += 5;

    if (targetArtist) {
      if (candArtist === targetArtist) score += 8;
      else if (candArtist.includes(targetArtist) || targetArtist.includes(candArtist)) score += 4;
    }

    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  return best || candidates[0];
}

async function lookupDeezerAlbum(album, artist) {
  const cleanAlbum = (album || '').trim();
  const cleanArtist = (artist || '').trim();
  const hasArtist = !!cleanArtist && cleanArtist.toLowerCase() !== 'unknown artist';

  if (!cleanAlbum) return { success: true, album: null };

  const queries = [];
  if (hasArtist) {
    queries.push(`artist:"${cleanArtist.replace(/"/g, '')}" album:"${cleanAlbum.replace(/"/g, '')}"`);
    queries.push(`${cleanAlbum} ${cleanArtist}`);
  }
  queries.push(cleanAlbum);

  let matched = null;
  let lastError = null;

  for (const q of queries) {
    const searchUrl = `https://api.deezer.com/search/album?q=${encodeURIComponent(q)}&limit=10`;
    const searchRes = await fetchDeezerJson(searchUrl);
    if (!searchRes.ok) {
      lastError = searchRes;
      continue;
    }
    const items = searchRes.data?.data || [];
    if (items.length > 0) {
      matched = pickBestAlbum(items, cleanAlbum, hasArtist ? cleanArtist : '');
      if (matched) break;
    }
  }

  if (!matched) {
    if (lastError) {
      return { success: false, errorStatus: lastError.status, errorDetail: lastError.detail };
    }
    return { success: true, album: null };
  }

  const detailRes = await fetchDeezerJson(`https://api.deezer.com/album/${matched.id}`);
  if (!detailRes.ok) {
    return { success: false, errorStatus: detailRes.status, errorDetail: detailRes.detail };
  }

  const detail = detailRes.data || {};
  const rawDate = typeof detail.release_date === 'string' ? detail.release_date.trim() : '';
  const releaseDate = rawDate && !rawDate.startsWith('0000') ? rawDate : null;

  return {
    success: true,
    album: {
      id: detail.id || matched.id,
      title: detail.title || matched.title || cleanAlbum,
      artist: detail.artist?.name || matched.artist?.name || cleanArtist || null,
      releaseDate
    }
  };
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  const album = (url.searchParams.get('album') || '').trim();
  const artist = (url.searchParams.get('artist') || '').trim();

  if (!album) {
    return jsonResponse({ error: 'album required' }, { status: 400 });
  }

  const hasKV = !!env.LYRICS_PICKS;
  const cacheKey = `album_info:${artist.toLowerCase()}::${album.toLowerCase()}`;

  if (hasKV) {
    try {
      const cachedStr = await env.LYRICS_PICKS.get(cacheKey);
      if (cachedStr) {
        const cached = JSON.parse(cachedStr);
        return jsonResponse(cached, {
          headers: {
            'Cache-Control': cached.releaseDate
              ? 'public, max-age=31536000, immutable'
              : 'public, max-age=3600'
          }
        });
      }
    } catch (err) {
      console.warn('KV read failed for', cacheKey, err);
    }
  }

  const result = await lookupDeezerAlbum(album, artist);
  if (!result.success) {
    return jsonResponse(
      {
        error: 'Album resolution failed',
        upstreamStatus: result.errorStatus,
        upstreamDetail: result.errorDetail
      },
      { status: 502, headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
    );
  }

  const body = result.album || { id: null, title: album, artist: artist || null, releaseDate: null };

  if (hasKV) {
    try {
      await env.LYRICS_PICKS.put(cacheKey, JSON.stringify(body));
    } catch (err) {
      console.warn('KV write failed for', cacheKey, err);
    }
  }

  return jsonResponse(body, {
    headers: {
      'Cache-Control': body.releaseDate
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=3600'
    }
  });
}
