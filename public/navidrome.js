let allTracksCache = null;

function extractReplayGain(song) {
  const rg = song?.replayGain;
  if (!rg || typeof rg !== 'object') return null;
  const trackGain = typeof rg.trackGain === 'number' && isFinite(rg.trackGain) ? rg.trackGain : null;
  const albumGain = typeof rg.albumGain === 'number' && isFinite(rg.albumGain) ? rg.albumGain : null;
  const trackPeak = typeof rg.trackPeak === 'number' && isFinite(rg.trackPeak) ? rg.trackPeak : null;
  const albumPeak = typeof rg.albumPeak === 'number' && isFinite(rg.albumPeak) ? rg.albumPeak : null;
  if (trackGain === null && albumGain === null && trackPeak === null && albumPeak === null) return null;
  return { trackGain, albumGain, trackPeak, albumPeak };
}

async function fetchWithAuth(endpoint, options = {}) {
  const token = localStorage.getItem('music_token') || '';
  const headers = {
    ...options.headers,
    'x-auth-token': token,
  };
  const res = await fetch(`/api/subsonic${endpoint}`, { ...options, headers });
  if (res.status === 401) {
    console.error('Subsonic proxy request unauthorized');
  }
  return res;
}

export async function getTracks(forceRefresh = false) {
  if (allTracksCache && !forceRefresh) {
    return allTracksCache;
  }
  const params = new URLSearchParams();
  params.set('query', '');
  params.set('songCount', '50000');
  if (forceRefresh) {
    params.set('refresh', 'true');
  }
  const token = localStorage.getItem('music_token') || '';
  const res = await fetchWithAuth(`/search3?${params}`);
  const data = await res.json();
  const songs = data['subsonic-response']?.searchResult3?.song || [];
  allTracksCache = songs.map(song => {
    return {
      id: song.id,
      title: song.title || '',
      artist: song.artist || '',
      album: song.album,
      duration: song.duration,
      suffix: song.suffix || 'flac',
      starred: !!song.starred,
      genre: song.genre || '',
      coverUrl: getCoverUrl(song.coverArt),
      replayGain: extractReplayGain(song),
    };
  });
  return allTracksCache;
}

export async function getPlaylists() {
  const res = await fetchWithAuth('/getPlaylists');
  const data = await res.json();
  const playlists = data['subsonic-response']?.playlists?.playlist || [];
  const playlistArray = Array.isArray(playlists) ? playlists : [playlists];
  const token = localStorage.getItem('music_token') || '';
  return playlistArray.filter(Boolean).map(pl => {
    const fallback = pl.coverArt ? getCoverUrl(pl.coverArt) : '';
    return {
      id: pl.id,
      name: pl.name,
      tracks: Array.from({ length: pl.songCount || 0 }),
      image: `/api/playlists/image?id=${pl.id}&fallback=${encodeURIComponent(fallback)}&token=${token}`
    };
  });
}

export async function getPlaylist(id) {
  const res = await fetchWithAuth(`/getPlaylist?id=${id}`);
  const data = await res.json();
  const pl = data['subsonic-response']?.playlist;
  if (!pl) return null;
  const entries = pl.entry || [];
  const entryArray = Array.isArray(entries) ? entries : [entries];
  const token = localStorage.getItem('music_token') || '';
  const fallback = pl.coverArt ? getCoverUrl(pl.coverArt) : '';
  return {
    id: pl.id,
    name: pl.name,
    image: `/api/playlists/image?id=${pl.id}&fallback=${encodeURIComponent(fallback)}&token=${token}`,
    tracks: entryArray.filter(Boolean).map(song => {
      return {
        trackId: song.id,
        title: song.title || '',
        artist: song.artist || '',
        album: song.album,
        suffix: song.suffix || 'flac',
        replayGain: extractReplayGain(song)
      };
    })
  };
}

export async function createPlaylist(name) {
  const res = await fetchWithAuth(`/createPlaylist?name=${encodeURIComponent(name)}`);
  const data = await res.json();
  const pl = data['subsonic-response']?.playlist;
  if (!pl) return null;
  const token = localStorage.getItem('music_token') || '';
  return {
    id: pl.id,
    name: pl.name,
    image: `/api/playlists/image?id=${pl.id}&token=${token}`,
    tracks: []
  };
}

export async function deletePlaylist(id) {
  await fetchWithAuth(`/deletePlaylist?id=${id}`);
  try {
    const token = localStorage.getItem('music_token') || '';
    const headers = token ? { 'x-auth-token': token } : {};
    await fetch(`/api/playlists/image?id=${id}`, {
      method: 'DELETE',
      headers
    });
  } catch (_) { }
}

async function checkSubsonicResponse(res) {
  if (!res || !res.ok) return false;
  try {
    const data = await res.clone().json();
    if (data['subsonic-response']?.status === 'failed') {
      console.error('Subsonic error:', data['subsonic-response']?.error?.message);
      return false;
    }
  } catch (_) { }
  return true;
}

export async function addTrackToPlaylist(playlistId, trackId) {
  const res = await fetchWithAuth(`/updatePlaylist?playlistId=${playlistId}&songIdToAdd=${trackId}`);
  if (!(await checkSubsonicResponse(res))) return null;
  return await getPlaylist(playlistId);
}

export async function removeTrackFromPlaylist(playlistId, trackId) {
  const pl = await getPlaylist(playlistId);
  if (!pl) return null;
  const trackIndex = pl.tracks.findIndex(pt => pt.trackId === trackId);
  if (trackIndex === -1) return pl;
  const res = await fetchWithAuth(`/updatePlaylist?playlistId=${playlistId}&songIndexToRemove=${trackIndex}`);
  if (!(await checkSubsonicResponse(res))) return null;
  return await getPlaylist(playlistId);
}

export async function renamePlaylist(id, newName) {
  const res = await fetchWithAuth(`/updatePlaylist?playlistId=${id}&name=${encodeURIComponent(newName)}`);
  if (!(await checkSubsonicResponse(res))) return null;
  return await getPlaylist(id);
}

export function getStreamUrl(id) {
  if (!id) return '';
  if (typeof id === 'string') {
    if (id.startsWith('http://') || id.startsWith('https://')) return id;
    if (id.startsWith('deezer:')) return '';
  }
  const token = localStorage.getItem('music_token') || '';
  const bitrate = localStorage.getItem('jam_bitrate') || 'original';
  let path = `/api/subsonic/stream?id=${id}&token=${token}`;
  // Only numeric bitrates transcode. 'original' streams the source file.
  if (/^\d+$/.test(bitrate)) {
    path += `&maxBitRate=${bitrate}&format=mp3`;
  } else {
    path += `&raw=true`;
  }
  return new URL(path, window.location.origin).href;
}

export function getCoverUrl(id) {
  if (!id) return '';
  const token = localStorage.getItem('music_token') || '';
  const path = `/api/subsonic/getCoverArt?id=${id}&token=${token}`;
  return new URL(path, window.location.origin).href;
}

export async function starTrack(id, isStarred) {
  const endpoint = isStarred ? 'star' : 'unstar';
  const res = await fetchWithAuth(`/${endpoint}?id=${id}`);
  const ok = await checkSubsonicResponse(res);
  if (ok && allTracksCache) {
    const track = allTracksCache.find(t => t.id === id);
    if (track) {
      track.starred = isStarred;
    }
  }
  return ok;
}

export async function getFavorites() {
  const res = await fetchWithAuth('/getStarred2');
  const data = await res.json();
  const songs = data['subsonic-response']?.starred2?.song || [];
  const songArray = Array.isArray(songs) ? songs : [songs];
  return songArray.filter(Boolean).map(song => ({
    id: song.id,
    title: song.title || '',
    artist: song.artist || '',
    album: song.album,
    duration: song.duration,
    suffix: song.suffix || 'flac',
    starred: true,
    genre: song.genre || '',
    coverUrl: getCoverUrl(song.coverArt),
    replayGain: extractReplayGain(song),
  }));
}

export async function getRecentlyPlayed() {
  let recentIds = [];
  try {
    recentIds = JSON.parse(localStorage.getItem('jam_recently_played') || '[]');
  } catch (_) { }

  if (!recentIds.length) {
    return [];
  }

  try {
    const tracksList = await getTracks();
    const tracksMap = new Map(tracksList.map(t => [t.id, t]));
    return recentIds.map(id => tracksMap.get(id)).filter(Boolean);
  } catch (e) {
    console.error("Failed to load tracks for recently played", e);
    return [];
  }
}

async function getAlbumTracks(albumId) {
  const res = await fetchWithAuth(`/getAlbum?id=${albumId}`);
  const data = await res.json();
  const songs = data['subsonic-response']?.album?.song || [];
  const songArray = Array.isArray(songs) ? songs : [songs];
  return songArray.filter(Boolean).map(song => ({
    id: song.id,
    title: song.title || '',
    artist: song.artist || '',
    album: song.album,
    duration: song.duration,
    suffix: song.suffix || 'flac',
    starred: !!song.starred,
    genre: song.genre || '',
    coverUrl: getCoverUrl(song.coverArt),
    replayGain: extractReplayGain(song),
  }));
}

let _recentlyAddedCache = null;
let _recentlyAddedCacheTime = 0;
let _recentlyAddedInFlight = null;

export async function getRecentlyAdded(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && _recentlyAddedCache && (now - _recentlyAddedCacheTime) < 60000) {
    return _recentlyAddedCache;
  }
  if (!forceRefresh && _recentlyAddedInFlight) {
    return _recentlyAddedInFlight;
  }

  _recentlyAddedInFlight = (async () => {
    const LIMIT = 50;
    const BATCH_SIZE = 6;
    const res = await fetchWithAuth('/getAlbumList2?type=newest&size=25');
    const data = await res.json();
    const albums = data['subsonic-response']?.albumList2?.album || [];
    const albumArray = (Array.isArray(albums) ? albums : [albums]).filter(a => a && a.id);

    const allTracks = [];
    for (let i = 0; i < albumArray.length && allTracks.length < LIMIT; i += BATCH_SIZE) {
      const batch = albumArray.slice(i, i + BATCH_SIZE);
      const results = await Promise.all(
        batch.map(album => getAlbumTracks(album.id).catch(() => []))
      );
      for (const tracks of results) {
        for (const t of tracks) {
          allTracks.push(t);
          if (allTracks.length >= LIMIT) break;
        }
        if (allTracks.length >= LIMIT) break;
      }
    }

    _recentlyAddedCache = allTracks;
    _recentlyAddedCacheTime = Date.now();
    return allTracks;
  })();

  try {
    return await _recentlyAddedInFlight;
  } finally {
    _recentlyAddedInFlight = null;
  }
}

export async function getRandomDiscovery() {
  const res = await fetchWithAuth('/getRandomSongs?size=50');
  const data = await res.json();
  const songs = data['subsonic-response']?.randomSongs?.song || [];
  const songArray = Array.isArray(songs) ? songs : [songs];
  return songArray.filter(Boolean).map(song => ({
    id: song.id,
    title: song.title || '',
    artist: song.artist || '',
    album: song.album,
    duration: song.duration,
    suffix: song.suffix || 'flac',
    starred: !!song.starred,
    genre: song.genre || '',
    coverUrl: getCoverUrl(song.coverArt),
    replayGain: extractReplayGain(song),
  }));
}