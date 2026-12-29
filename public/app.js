import * as Navidrome from './navidrome.js';

let resizeObserver = null;
let searchListener = null;
let authKeydownListener = null;
let globalClickListener = null;
let _coverObserver = null;
let _artistImgObserver = null;

function cleanup() {
    if (searchListener && searchEl) {
        searchEl.removeEventListener('input', searchListener);
        searchListener = null;
    }
    if (authKeydownListener && authInput) {
        authInput.removeEventListener('keydown', authKeydownListener);
        authKeydownListener = null;
    }
    if (globalClickListener) {
        document.removeEventListener('click', globalClickListener);
        globalClickListener = null;
    }
    if (suggestedCardsInterval) {
        clearInterval(suggestedCardsInterval);
        suggestedCardsInterval = null;
    }
}

const mobileQuery = window.matchMedia('(max-width:768px)');
const isMobile = () => mobileQuery.matches;
const coarseQuery = window.matchMedia('(pointer: coarse)');

function debounce(fn, ms) {
    let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms) };
}

function triggerHaptic(type) {
    const Haptics = window.Capacitor?.Plugins?.Haptics;
    if (!Haptics) return;
    try {
        switch (type) {
            case 'IMPACT_LIGHT':
                Haptics.impact({ style: 'LIGHT' });
                break;
            case 'IMPACT_MEDIUM':
                Haptics.impact({ style: 'MEDIUM' });
                break;
            case 'IMPACT_HEAVY':
                Haptics.impact({ style: 'HEAVY' });
                break;
            case 'SELECTION_START':
                Haptics.selectionStart();
                break;
            case 'SELECTION_CHANGED':
                Haptics.selectionChanged();
                break;
            case 'SELECTION_END':
                Haptics.selectionEnd();
                break;
            case 'SUCCESS':
                Haptics.notification({ type: 'SUCCESS' });
                break;
            case 'WARNING':
                Haptics.notification({ type: 'WARNING' });
                break;
            case 'ERROR':
                Haptics.notification({ type: 'ERROR' });
                break;
        }
    } catch (e) {
        console.error('[Haptics] Failed to trigger:', e);
    }
}

const TOKEN_KEY = 'music_token';
let token = localStorage.getItem(TOKEN_KEY) || '';
setTokenCookie(token);
let tracks = [], trackMap = new Map(), libraryTrackIds = new Set(), filtered = [], detailViewTracks = [], queue = [], qIdx = -1, sortMode = 'title';
function isTrackInLibrary(t) { return !!(t && t.id && libraryTrackIds.has(String(t.id))); }
let shuffle = localStorage.getItem('music_shuffle') === 'true', seeking = false, muted = false;
let repeatMode = localStorage.getItem('music_repeat') || 'off';
const SAVED_VOL = parseInt(localStorage.getItem('music_vol') || '80');
let lastVol = SAVED_VOL;
let playlists = [], currentPlaylist = null, ctxTrack = null, pendingPlaylistTrack = null;
let queueOpen = false, lyricsTrackId = null, lyricsOpen = false;
let isSelecting = false;
let toggleMode = true;
let lastSavedSec = -1;
let lyricUpdateTimers = { cur: null, next: null };
let playerExpanded = false;
let desktopExpandedLyricsOpen = false;
let suggestedCardsInterval = null;

let canvasMap = { tracks: {}, albums: {} };

function getCanvasMapKey(artist, name) {
    function clean(s) {
        if (!s) return '';
        s = s.toLowerCase().trim();
        s = s.replace(/\$/g, 's');
        return s.replace(/\s+/g, ' ');
    }
    return `${clean(artist)} - ${clean(name)}`;
}

function getCanvasForTrack(t) {
    if (!t) return null;
    const artist = t.artist || '';
    const title = t.title || '';
    const album = t.album || '';

    const trackKey = getCanvasMapKey(artist, title);
    const albumKey = getCanvasMapKey(artist, album);

    let path = null;
    if (canvasMap.tracks && canvasMap.tracks[trackKey]) {
        path = `/api/canvas?key=${encodeURIComponent(canvasMap.tracks[trackKey])}`;
    } else if (canvasMap.albums && canvasMap.albums[albumKey]) {
        path = `/api/canvas?key=${encodeURIComponent(canvasMap.albums[albumKey])}`;
    }

    if (path) {
        if (token) {
            path += `&token=${encodeURIComponent(token)}`;
        }
        return new URL(path, window.location.origin).href;
    }
    return null;
}

async function loadCanvasMap() {
    try {
        const response = await fetch('/api/canvas-map', { headers: hget() });
        if (response.ok) {
            canvasMap = await response.json();
            console.log('[Canvas] Loaded canvas map:', canvasMap);
        }
    } catch (e) {
        console.error('[Canvas] Failed to load canvas map', e);
    }
}

function setTokenCookie(t) {
    if (t) document.cookie = `music_token=${encodeURIComponent(t)}; path=/; max-age=31536000; SameSite=Lax; Secure`;
}

const _saveQueueStateLocal = debounce(() => {
    localStorage.setItem('music_queue', JSON.stringify(queue.map(x => x.id)));
    localStorage.setItem('music_qidx', qIdx);
    if (audio?.src) schedulePreloadNext();
}, 300);

function saveQueueState() {
    _saveQueueStateLocal();
    if (typeof jamParty !== 'undefined' && jamParty.isConnected() && !jamParty.isApplyingRemote) {
        jamParty.scheduleQueueBroadcast('queue_update');
    }
}

function tagTrackForParty(t) {
    if (!t) return t;
    if (typeof jamParty !== 'undefined' && jamParty.isConnected() && !jamParty.isApplyingRemote) {
        return { ...t, addedBy: jamParty.displayName };
    }
    return t;
}

function tagTracksForParty(list) {
    if (!Array.isArray(list)) return [];
    if (typeof jamParty !== 'undefined' && jamParty.isConnected() && !jamParty.isApplyingRemote) {
        const by = jamParty.displayName;
        return list.map(t => t ? { ...t, addedBy: by } : t);
    }
    return [...list];
}

function renderArtistAlbumSub(parentEl, t, viewType) {
    if (!parentEl) return;
    parentEl.innerHTML = '';

    const artist = t.artist;
    const album = viewType === 'suggested' ? null : t.album;

    if (!artist && !album) {
        parentEl.textContent = '—';
        return;
    }

    const isTouchScreen = coarseQuery.matches;
    const isInteractionDisabled = isTouchScreen && (viewType !== 'player' && viewType !== 'expanded-player');

    let targetEl = parentEl;
    if (viewType === 'player' && parentEl.id === 'player-artist') {
        const marqueeInner = document.createElement('span');
        marqueeInner.className = 'marquee-inner';
        parentEl.appendChild(marqueeInner);
        targetEl = marqueeInner;
    }

    if (artist) {
        const artistSpan = document.createElement('span');
        artistSpan.className = 'interactive-artist';
        artistSpan.textContent = artist;
        if (!isInteractionDisabled) {
            artistSpan.classList.add('interactable');
            artistSpan.onclick = (e) => {
                e.stopPropagation();
                saveScroll();
                if (typeof closeExpandedPlayer === 'function') closeExpandedPlayer();
                closeCtxMenu();
                openArtistDetail(artist);
            };
        }
        targetEl.appendChild(artistSpan);
    }

    if (artist && album) {
        const dotSpan = document.createElement('span');
        dotSpan.className = 'interactive-separator';
        dotSpan.textContent = ' \u00B7 ';
        targetEl.appendChild(dotSpan);
    }

    if (album) {
        const albumSpan = document.createElement('span');
        albumSpan.className = 'interactive-album';
        albumSpan.textContent = album;
        if (!isInteractionDisabled) {
            albumSpan.classList.add('interactable');
            albumSpan.onclick = (e) => {
                e.stopPropagation();
                saveScroll();
                if (typeof closeExpandedPlayer === 'function') closeExpandedPlayer();
                closeCtxMenu();
                openAlbumDetail(album);
            };
        }
        targetEl.appendChild(albumSpan);
    }

    if (viewType === 'queue' && typeof jamParty !== 'undefined' && jamParty.isConnected() && t.addedBy) {
        const bySpan = document.createElement('span');
        bySpan.className = 'queue-added-by';
        bySpan.textContent = `\u00B7 ${t.addedBy}`;
        targetEl.appendChild(bySpan);
    }
}

function updatePlayerMetadata(t) {
    const plTitle = document.getElementById('player-title');
    const plArtist = document.getElementById('player-artist');
    const mobTitle = document.querySelector('#player-meta-mobile .title');
    const mobArtist = document.querySelector('#player-meta-mobile .artist');
    const vTitle = document.getElementById('vert-title');
    const vArtist = document.getElementById('vert-artist');
    const fullTitle = t.title || 'Unknown';
    if (plTitle) {
        plTitle.innerHTML = '';
        const inner = document.createElement('span');
        inner.className = 'marquee-inner';
        inner.textContent = fullTitle;
        plTitle.appendChild(inner);
        setTimeout(() => adjustMarquee(plTitle), 50);
        setTimeout(() => adjustMarquee(plTitle), 400);
    }
    if (vTitle) {
        vTitle.innerHTML = '';
        const vInner = document.createElement('span');
        vInner.className = 'marquee-inner';
        vInner.textContent = fullTitle;
        vTitle.appendChild(vInner);
        if (t.album) {
            vTitle.classList.add('interactable');
            vTitle.onclick = (e) => {
                e.stopPropagation();
                saveScroll();
                if (typeof closeExpandedPlayer === 'function') closeExpandedPlayer();
                closeCtxMenu();
                openAlbumDetail(t.album);
            };
        } else {
            vTitle.classList.remove('interactable');
            vTitle.onclick = null;
            vTitle.title = fullTitle;
        }
        setTimeout(() => adjustMarquee(vTitle), 50);
        setTimeout(() => adjustMarquee(vTitle), 400);
    }
    if (mobTitle) mobTitle.textContent = fullTitle;
    renderArtistAlbumSub(plArtist, t, 'player');
    if (vArtist) {
        vArtist.innerHTML = '';
        const vArtInner = document.createElement('span');
        vArtInner.className = 'marquee-inner';
        if (t.artist) {
            const artistSpan = document.createElement('span');
            artistSpan.className = 'interactive-artist interactable';
            artistSpan.textContent = t.artist;
            artistSpan.onclick = (e) => {
                e.stopPropagation();
                saveScroll();
                if (typeof closeExpandedPlayer === 'function') closeExpandedPlayer();
                closeCtxMenu();
                openArtistDetail(t.artist);
            };
            vArtInner.appendChild(artistSpan);
        } else {
            vArtInner.textContent = 'Unknown Artist';
        }
        vArtist.appendChild(vArtInner);
        setTimeout(() => adjustMarquee(vArtist), 50);
        setTimeout(() => adjustMarquee(vArtist), 400);
    }
    if (plArtist) {
        setTimeout(() => adjustMarquee(plArtist), 50);
        setTimeout(() => adjustMarquee(plArtist), 400);
    }
    renderArtistAlbumSub(mobArtist, t, 'player');
}

function getWebLyricsStatusContainers() {
    return [
        document.getElementById('exp-desktop-lyrics-scroll'),
        document.getElementById('exp-lyrics-card-scroll'),
        document.getElementById('vert-lyrics-scroll')
    ].filter(Boolean);
}

function clearLyricsStatusOverlay() {
    getWebLyricsStatusContainers().forEach(container => {
        container.classList.remove('lyrics-has-status');
        const overlay = container.querySelector('.lyrics-status-overlay');
        if (overlay) overlay.remove();
    });
}

function showLyricsStatusOverlay(msg) {
    const text = (msg || '').trim();
    if (!text) {
        clearLyricsStatusOverlay();
        return;
    }
    getWebLyricsStatusContainers().forEach(container => {
        container.classList.add('lyrics-has-status');
        let overlay = container.querySelector('.lyrics-status-overlay');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.className = 'lyrics-status-overlay';
            container.appendChild(overlay);
        }
        overlay.textContent = text;
    });
}

function setLyricsMessage(msg, curMsg) {
    const scrollEl = document.getElementById('lyrics-scroll');
    const msgHtml = `<div style="height:100%;display:flex;align-items:center;justify-content:center;padding:24px 14px;text-align:center;color:var(--muted);font-size:12px">${msg}</div>`;
    if (scrollEl) scrollEl.innerHTML = msgHtml;
    if (curMsg === '\u2026') {
        clearLyricsStatusOverlay();
    } else {
        showLyricsStatusOverlay(msg);
    }
    if (curMsg !== undefined) {
        if (expLyricCur) {
            if (curMsg === '\u2026') {
                expLyricCur.innerHTML = '<span class="loading-ring"></span>';
            } else {
                expLyricCur.textContent = curMsg;
            }
        }
        if (expLyricNext) expLyricNext.textContent = '';
    }

    const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
    if (plugin && typeof plugin.updateLyrics === 'function') {
        let displayCur = curMsg;
        if (curMsg === '\u2026') displayCur = 'Loading lyrics...';
        else if (!curMsg) displayCur = msg;

        plugin.updateLyrics({ current: displayCur || '', next: '', all: [] });
    }
}

let _preloadKey = null;

class CapacitorAudioPlayerShim {
    constructor() {
        this._src = '';
        this._volume = 1.0;
        this._currentTime = 0;
        this._duration = 0;
        this._paused = true;
        this.listeners = {};
        this._metadata = null;
        this._lastSyncTime = 0;
        this._lastNativeTime = 0;
        this._tickInterval = null;

        const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
        if (plugin) {
            plugin.addListener('ready', (data) => {
                this._duration = data.duration;
                this.dispatchEvent('loadedmetadata');
                this.dispatchEvent('durationchange');
            });
            plugin.addListener('timeupdate', (data) => {
                this._currentTime = data.currentTime;
                this._lastNativeTime = data.currentTime;
                this._lastSyncTime = performance.now();
                this.dispatchEvent('timeupdate');
            });
            plugin.addListener('ended', () => {
                this._paused = true;
                this._currentTime = 0;
                this._lastNativeTime = 0;
                this._lastSyncTime = 0;
                this.stopJSProgressTicks();
                this.dispatchEvent('pause');
                this.dispatchEvent('ended');
            });
            plugin.addListener('play', () => {
                this._paused = false;
                this._lastSyncTime = performance.now();
                this._lastNativeTime = this._currentTime;
                this.dispatchEvent('play');
                this.dispatchEvent('playing');
                this.startJSProgressTicks();
            });
            plugin.addListener('pause', () => {
                this._currentTime = this.currentTime;
                this._paused = true;
                this.stopJSProgressTicks();
                this.dispatchEvent('pause');
            });
            plugin.addListener('seeked', (data) => {
                this._currentTime = data.currentTime;
                this._lastNativeTime = data.currentTime;
                this._lastSyncTime = performance.now();
                this.dispatchEvent('seeked');
            });
            plugin.addListener('nextTrack', () => {
                if (typeof nextTrack === 'function') {
                    nextTrack();
                }
            });
            plugin.addListener('previousTrack', () => {
                if (typeof prevTrack === 'function') {
                    prevTrack(true);
                }
            });
            plugin.addListener('trackAdvancedNatively', (data) => {
                this._currentTime = 0;
                this._lastNativeTime = 0;
                this._lastSyncTime = performance.now();
                if (data && typeof data.duration === 'number' && data.duration > 0) {
                    this._duration = data.duration;
                }
                this.dispatchEvent('trackAdvancedNatively');
            });
            plugin.addListener('error', (data) => {
                this._error = { message: (data && data.message) || 'Playback error' };
                this.dispatchEvent('error');
            });
        }
    }

    startJSProgressTicks() {
        this.stopJSProgressTicks();
        this._tickInterval = setInterval(() => {
            if (!this._paused) {
                this.dispatchEvent('timeupdate');
            }
        }, 100);
    }

    stopJSProgressTicks() {
        if (this._tickInterval) {
            clearInterval(this._tickInterval);
            this._tickInterval = null;
        }
    }

    setMetadata(meta) {
        this._metadata = meta;
    }

    syncSourceNatively(src, metadata) {
        this._src = src;
        this._metadata = metadata;
        this._currentTime = 0;
        this._lastNativeTime = 0;
        this._lastSyncTime = performance.now();
        this._duration = (metadata && metadata.duration > 0) ? metadata.duration : (this._duration || 0);
        if (this._duration > 0) {
            this.dispatchEvent('loadedmetadata');
            this.dispatchEvent('durationchange');
        }
    }

    get src() { return this._src; }
    set src(val) {
        const isRestore = !!this._isRestoreInit;
        this._isRestoreInit = false;
        _preloadKey = null;
        this._error = null;
        this._src = val;
        this._currentTime = 0;
        this._lastNativeTime = 0;
        this._lastSyncTime = 0;
        const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
        if (plugin) {
            plugin.initPlayer({
                url: val,
                title: this._metadata?.title || 'Unknown',
                artist: this._metadata?.artist || 'Unknown',
                album: this._metadata?.album || 'Unknown',
                coverUrl: this._metadata?.coverUrl || '',
                canvasUrl: getCanvasForTrack(this._metadata) || '',
                duration: this._metadata?.duration || 0,
                suffix: this._metadata?.suffix || 'flac',
                starred: !!this._metadata?.starred,
                isPreview: !!this._metadata?.isPreview,
                autoPlay: false,
                isRestore
            });
        }
    }

    load() {
    }

    play() {
        const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
        if (plugin) {
            return plugin.play();
        }
        return Promise.resolve();
    }

    pause() {
        const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
        if (plugin) {
            plugin.pause();
        }
    }

    get paused() { return this._paused; }

    get volume() { return this._volume; }
    set volume(val) {
        this._volume = val;
        const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
        if (plugin) {
            plugin.setVolume({ volume: val });
        }
    }

    get currentTime() {
        if (this._paused || this._lastSyncTime === 0) return this._currentTime;
        const now = performance.now();
        const elapsedSeconds = Math.min((now - this._lastSyncTime) / 1000, 1.5);
        const interpolated = this._lastNativeTime + elapsedSeconds;
        return this._duration > 0 ? Math.min(interpolated, this._duration) : interpolated;
    }
    set currentTime(val) {
        this._currentTime = val;
        this._lastNativeTime = val;
        this._lastSyncTime = performance.now();
        const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
        if (plugin) {
            plugin.seek({ to: val }).catch(() => { });
        }
    }

    get duration() { return this._duration; }

    get readyState() { return 4; }
    get error() { return this._error || null; }
    get preload() { return 'auto'; }
    set preload(val) { }

    addEventListener(event, callback, options) {
        if (!this.listeners[event]) this.listeners[event] = [];
        if (this.listeners[event].some(cb => cb === callback || cb._orig === callback)) return;
        if (options && options.once) {
            const wrapped = (...args) => {
                this.removeEventListener(event, wrapped);
                callback(...args);
            };
            wrapped._orig = callback;
            this.listeners[event].push(wrapped);
        } else {
            this.listeners[event].push(callback);
        }
    }

    removeEventListener(event, callback) {
        if (!this.listeners[event]) return;
        this.listeners[event] = this.listeners[event].filter(cb => cb !== callback && cb._orig !== callback);
    }

    dispatchEvent(event) {
        const list = this.listeners[event] ? this.listeners[event].slice() : null;
        if (list) {
            list.forEach(cb => {
                try { cb(); } catch (e) { console.error("Event error:", event, e); }
            });
        }
    }
}

class WebDualAudioShim {
    constructor(primaryEl) {
        this._elA = primaryEl || new Audio();
        this._elB = new Audio();
        this._elA.crossOrigin = 'anonymous';
        this._elB.crossOrigin = 'anonymous';
        this._elA.preload = 'auto';
        this._elB.preload = 'auto';
        this._active = this._elA;
        this._standby = this._elB;
        this._activeUrl = '';
        this._standbyUrl = '';
        this.listeners = {};
        const events = ['timeupdate', 'loadedmetadata', 'durationchange', 'play', 'playing', 'pause', 'waiting', 'canplay', 'ended', 'error', 'seeked'];
        events.forEach(ev => {
            this._elA.addEventListener(ev, (e) => {
                if (this._active === this._elA) this.dispatchEvent(ev, e);
            });
            this._elB.addEventListener(ev, (e) => {
                if (this._active === this._elB) this.dispatchEvent(ev, e);
            });
        });
    }

    getElements() {
        return [this._elA, this._elB];
    }

    preloadNextUrl(url) {
        if (!url) {
            this._standbyUrl = '';
            this._standby.removeAttribute('src');
            try { this._standby.load(); } catch (_) { }
            return;
        }
        if (this._standbyUrl === url) return;
        this._standbyUrl = url;
        this._standby.preload = 'auto';
        this._standby.src = url;
        this._standby.load();
    }

    get src() {
        return this._active.src || this._activeUrl || '';
    }

    set src(val) {
        _preloadKey = null;
        if (!val) {
            this._activeUrl = '';
            this._active.removeAttribute('src');
            return;
        }
        if (this._standbyUrl && (this._standbyUrl === val || this._standby.src === val)) {
            try { this._active.pause(); } catch (_) { }
            this._active.removeAttribute('src');
            try { this._active.load(); } catch (_) { }
            const prevActive = this._active;
            this._active = this._standby;
            this._standby = prevActive;
            this._activeUrl = val;
            this._standbyUrl = '';
            try { this._active.currentTime = 0; } catch (_) { }
            try { this._active.playbackRate = 1; } catch (_) { }
            if (this._active.readyState >= 1) {
                setTimeout(() => {
                    this.dispatchEvent('loadedmetadata');
                    this.dispatchEvent('durationchange');
                }, 0);
            }
            return;
        }
        this._activeUrl = val;
        try { this._active.playbackRate = 1; } catch (_) { }
        this._active.src = val;
    }

    load() {
        if (this._active.readyState >= 1) return;
        this._active.load();
    }

    play() {
        if (audioCtx && audioCtx.state === 'suspended') {
            audioCtx.resume().catch(() => { });
        }
        return this._active.play();
    }

    pause() {
        this._active.pause();
    }

    get paused() { return this._active.paused; }
    get seeking() { return this._active.seeking; }
    get seekable() { return this._active.seekable; }
    get currentTime() { return this._active.currentTime; }
    set currentTime(val) { this._active.currentTime = val; }
    get duration() { return this._active.duration; }
    get readyState() { return this._active.readyState; }
    get error() { return this._active.error; }
    get preload() { return this._active.preload; }
    set preload(val) {
        this._elA.preload = val;
        this._elB.preload = val;
    }
    get volume() { return this._active.volume; }
    set volume(val) {
        this._elA.volume = val;
        this._elB.volume = val;
    }
    get playbackRate() { return this._active.playbackRate; }
    set playbackRate(val) {
        const rate = (typeof val === 'number' && isFinite(val) && val > 0) ? val : 1;
        this._active.playbackRate = rate;
    }

    addEventListener(event, callback, options) {
        if (!this.listeners[event]) this.listeners[event] = [];
        if (this.listeners[event].some(cb => cb === callback || cb._orig === callback)) return;
        if (options && options.once) {
            const wrapped = (...args) => {
                this.removeEventListener(event, wrapped);
                callback(...args);
            };
            wrapped._orig = callback;
            this.listeners[event].push(wrapped);
        } else {
            this.listeners[event].push(callback);
        }
    }

    removeEventListener(event, callback) {
        if (!this.listeners[event]) return;
        this.listeners[event] = this.listeners[event].filter(cb => cb !== callback && cb._orig !== callback);
    }

    dispatchEvent(event, e) {
        const list = this.listeners[event] ? this.listeners[event].slice() : null;
        if (list) {
            list.forEach(cb => {
                try { cb(e); } catch (err) { console.error("Event error:", event, err); }
            });
        }
    }
}

let audio;
if (window.Capacitor && window.Capacitor.getPlatform() === 'ios') {
    audio = new CapacitorAudioPlayerShim();
    document.body.classList.add('ios-native-shell');
    window.webkit?.messageHandlers?.jamNativeReady?.postMessage(null);
} else {
    const rawAudio = document.getElementById('audio');
    audio = rawAudio ? new WebDualAudioShim(rawAudio) : null;
}
const player = document.getElementById('player');
const trackList = document.getElementById('track-list');
const loading = document.getElementById('loading');
const empty = document.getElementById('empty');
const searchEl = document.getElementById('search');
const sortBtn = document.getElementById('sort-btn');
const themeToggle = document.getElementById('theme-toggle');
const themeMenu = document.getElementById('theme-menu');
const settingsToggle = document.getElementById('settings-toggle');
const settingsMenu = document.getElementById('settings-menu');
const btnPlay = document.getElementById('btn-play');
const btnPrev = document.getElementById('btn-prev');
const btnNext = document.getElementById('btn-next');
const btnShuffle = document.getElementById('btn-shuffle');
const iconPlay = document.getElementById('icon-play');
const iconPause = document.getElementById('icon-pause');
const progress = document.getElementById('progress');
const timeCur = document.getElementById('time-cur');
const timeTot = document.getElementById('time-tot');
const volumeSlider = document.getElementById('volume');
const volumeIcon = document.getElementById('volume-icon');
const expVolumeSlider = document.getElementById('exp-volume');
const expVolumeIcon = document.getElementById('exp-volume-icon');
const authOverlay = document.getElementById('auth-overlay');
const authInput = document.getElementById('auth-input');
const authSubmit = document.getElementById('auth-submit');
const authError = document.getElementById('auth-error');
const ctxMenu = document.getElementById('ctx-menu');
const ctxPlaylists = document.getElementById('ctx-playlists');
const modalNew = document.getElementById('modal-new');
const modalNameInput = document.getElementById('modal-name-input');
const playlistsContainer = document.getElementById('playlists-container');
const playlistDetail = document.getElementById('playlist-detail');
const playlistsListView = document.getElementById('playlists-list-view');

const expPlayer = document.getElementById('expanded-player');
const expCollapse = document.getElementById('exp-collapse');
const expDesktopCollapse = document.getElementById('desktop-exp-collapse');
const expContent = document.getElementById('exp-content');
const expCover = document.getElementById('exp-cover');
const expCanvas = document.getElementById('exp-canvas');
const expCoverIcon = document.getElementById('exp-cover-icon');
const expCoverWrap = document.getElementById('exp-cover-wrap');
const expTitle = document.getElementById('exp-title');
const expArtist = document.getElementById('exp-artist');
const expLyricCur = document.getElementById('exp-lyric-current');
const expLyricNext = document.getElementById('exp-lyric-next');
const expLyricsWrap = document.getElementById('exp-lyrics-wrap');
const expSnippetToggle = document.getElementById('exp-snippet-toggle');
const expPlay = document.getElementById('exp-play');
const expPrev = document.getElementById('exp-prev');
const expNext = document.getElementById('exp-next');
const expShuffle = document.getElementById('exp-shuffle');
const expRepeat = document.getElementById('exp-repeat');
const expProgress = document.getElementById('exp-progress');
const expTimeCur = document.getElementById('exp-time-cur');
const expTimeTot = document.getElementById('exp-time-tot');
const expIconPlay = document.getElementById('exp-icon-play');
const expIconPause = document.getElementById('exp-icon-pause');
const expLyricsToggle = document.getElementById('exp-lyrics-toggle');
const expHeartBtn = document.getElementById('exp-heart-btn');
const expAdaptiveBtn = document.getElementById('exp-adaptive-btn');
const expDesktopLyricsPanel = document.getElementById('exp-desktop-lyrics-panel');
const expDesktopLyricsScroll = document.getElementById('exp-desktop-lyrics-scroll');
const expDesktopQueuePanel = document.getElementById('exp-desktop-queue-panel');
const expDesktopQueueList = document.getElementById('exp-desktop-queue-list');
const expDesktopClearQueueBtn = document.getElementById('exp-desktop-clear-queue-btn');
const menuBackdrop = document.getElementById('menu-backdrop');
const vertPlayer = document.getElementById('vertical-player');
const vertAmbientBg = document.getElementById('vert-ambient-bg');
const vertBtnMinimize = document.getElementById('vert-btn-minimize');
const vertBtnFullscreen = document.getElementById('vert-btn-fullscreen');
const vertTabs = document.querySelectorAll('.vert-tab-pill-btn');
const vertPanels = document.querySelectorAll('.vert-panel');
const vertPanelArtwork = document.getElementById('vert-panel-artwork');
const vertCover = document.getElementById('vert-cover');
const vertCanvas = document.getElementById('vert-canvas');
const vertCanvasToggle = document.getElementById('vert-canvas-toggle');
const vertAmLyrics = document.getElementById('vert-am-lyrics');
const vertLyricsScroll = document.getElementById('vert-lyrics-scroll');
const vertQueueList = document.getElementById('vert-queue-list');
const vertClearQueueBtn = document.getElementById('vert-clear-queue-btn');
const vertTitle = document.getElementById('vert-title');
const vertArtist = document.getElementById('vert-artist');
const vertStarBtn = document.getElementById('vert-star-btn');
const vertVolumeWrap = document.getElementById('vert-volume-wrap');
const vertVolumeBtn = document.getElementById('vert-volume-btn');
const vertVolumeBtnIcon = document.getElementById('vert-volume-btn-icon');
const vertVolumePopup = document.getElementById('vert-volume-popup');
const vertVolumeSlider = document.getElementById('vert-volume-slider');
const vertProgress = document.getElementById('vert-progress');
const vertTimeCur = document.getElementById('vert-time-cur');
const vertTimeTot = document.getElementById('vert-time-tot');
const vertRepeat = document.getElementById('vert-repeat');
const vertPrev = document.getElementById('vert-prev');
const vertPlay = document.getElementById('vert-play');
const vertIconPlay = document.getElementById('vert-icon-play');
const vertIconPause = document.getElementById('vert-icon-pause');
const vertNext = document.getElementById('vert-next');
const vertShuffle = document.getElementById('vert-shuffle');
const sidebarPlayerBtn = document.getElementById('sidebar-player-btn');

let desktopPlayerMode = localStorage.getItem('jam_desktop_player_mode') || 'vertical';

function updateDesktopPlayerVisibility() {
    if (isMobile()) {
        if (vertPlayer) vertPlayer.classList.add('hidden');
        if (qIdx >= 0 && player) {
            player.classList.remove('hidden');
            updatePlayerHeight();
        }
        return;
    }
    const hasActiveTrack = (qIdx >= 0 && queue && queue[qIdx]) || (audio && audio.src);
    if (!hasActiveTrack) {
        if (vertPlayer) vertPlayer.classList.add('hidden');
        if (player) player.classList.add('hidden');
        return;
    }
    if (desktopPlayerMode === 'vertical') {
        if (vertPlayer) vertPlayer.classList.remove('hidden');
        if (player) player.classList.add('hidden');
    } else {
        if (vertPlayer) vertPlayer.classList.add('hidden');
        if (player) {
            player.classList.remove('hidden');
            updatePlayerHeight();
        }
    }
}

let adaptiveMode = localStorage.getItem('adaptive_mode') === 'true';
let canvasDisabled = localStorage.getItem('canvas_disabled') === 'true';

const SMART_PLAYLISTS = [
    { id: 'smart:random', name: 'Daily Mix 1', image: '', tracks: [] },
    { id: 'smart:genre:upbeat', name: 'Daily Mix 2', image: '', tracks: [] },
    { id: 'smart:genre:chill', name: 'Daily Mix 3', image: '', tracks: [] },
    { id: 'smart:genre:flow', name: 'Daily Mix 4', image: '', tracks: [] },
    { id: 'smart:charts', name: 'Hits', image: '', tracks: [] },
    { id: 'smart:favorites', name: 'Favorites', image: '', tracks: [] },
    { id: 'smart:wishlist', name: 'Wishlist', image: '', tracks: [] },
    { id: 'smart:recent', name: 'Recently Played', image: '', tracks: [] },
    { id: 'smart:newest', name: 'Recently Added', image: '', tracks: [] }
];

function updateHeartUI(starredArg) {
    const trackObj = (typeof starredArg === 'object' && starredArg) ? starredArg : (queue && queue[qIdx] ? queue[qIdx] : null);
    const isInLibrary = isTrackInLibrary(trackObj);
    const isPreview = trackObj && !isInLibrary && (String(trackObj.id).startsWith('deezer:') || String(trackObj.id).startsWith('http') || !!trackObj.link || !!trackObj.streamUrl);

    if (isPreview) {
        let wishlist = [];
        try { wishlist = JSON.parse(localStorage.getItem('jam_wishlist_items') || '[]'); } catch (_) { }
        const isWishlisted = wishlist.some(x => String(x.id) === String(trackObj.id));

        if (expHeartBtn) {
            expHeartBtn.setAttribute('title', isWishlisted ? 'Remove from Wishlist' : 'Wishlist');
            expHeartBtn.innerHTML = `<svg width="1em" height="1em" viewBox="0 0 24 24" fill="${isWishlisted ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path></svg>`;
            expHeartBtn.classList.toggle('starred', isWishlisted);
        }
        if (vertStarBtn) {
            vertStarBtn.setAttribute('title', isWishlisted ? 'Remove from Wishlist' : 'Wishlist');
            vertStarBtn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="${isWishlisted ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path></svg>`;
            vertStarBtn.classList.toggle('starred', isWishlisted);
        }
    } else {
        const starred = typeof starredArg === 'boolean' ? starredArg : !!(trackObj && trackObj.starred);
        if (expHeartBtn) {
            expHeartBtn.setAttribute('title', 'Favorite');
            expHeartBtn.innerHTML = `<svg width="1em" height="1em" viewBox="0 0 24 24" fill="${starred ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5.825 21l1.625-7.025L2 9.25l7.2-.625L12 2l2.8 6.625l7.2.625l-5.45 4.725L18.175 21L12 17.275z" /></svg>`;
            expHeartBtn.classList.toggle('starred', starred);
        }
        if (vertStarBtn) {
            vertStarBtn.setAttribute('title', 'Favorite');
            vertStarBtn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="${starred ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5.825 21l1.625-7.025L2 9.25l7.2-.625L12 2l2.8 6.625l7.2.625l-5.45 4.725L18.175 21L12 17.275z" /></svg>`;
            vertStarBtn.classList.toggle('starred', starred);
        }
    }
}

function syncStarredStateNatively(starredArg, forceIsPreview) {
    if (window.Capacitor?.Plugins?.AudioPlayerPlugin) {
        const t = queue[qIdx];
        const isInLibrary = isTrackInLibrary(t);
        const isPreview = forceIsPreview !== undefined ? !!forceIsPreview : (t && !isInLibrary && (String(t.id).startsWith('deezer:') || String(t.id).startsWith('http') || !!t.link || !!t.streamUrl));
        const isStarredOrWishlisted = typeof starredArg === 'boolean' ? starredArg : (isPreview ? (function () {
            let wishlist = [];
            try { wishlist = JSON.parse(localStorage.getItem('jam_wishlist_items') || '[]'); } catch (_) { }
            return wishlist.some(x => String(x.id) === String(t?.id));
        })() : !!(t && t.starred));

        window.Capacitor.Plugins.AudioPlayerPlugin.setPlaybackState({
            shuffle: !!shuffle,
            repeatMode: repeatMode || 'off',
            starred: isStarredOrWishlisted,
            isPreview: !!isPreview,
            canvasDisabled: !!canvasDisabled
        });
    }
}

if (menuBackdrop) {
    menuBackdrop.onclick = () => {
        closeCtxMenu();
        hideThemeMenu();
        const qm = document.getElementById('quick-playlist-menu');
        if (qm) qm.remove();
    };
    menuBackdrop.addEventListener('touchstart', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeCtxMenu();
        hideThemeMenu();
        const qm = document.getElementById('quick-playlist-menu');
        if (qm) qm.remove();
    }, { passive: false });
}

const SWIPE_ICONS = {
    queue: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><path fill="currentColor" d="M4 6H2v16h16v-2H4zm18-4H6v16h16zm-3 9h-4v4h-2v-4H9V9h4V5h2v4h4z" /></svg>`,
    playlist: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M8 12h8"/><path d="M12 8v8"/></svg>`,
    trash: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`
};

function updatePlayerHeight() {
    if (player && !player.classList.contains('hidden')) {
        document.documentElement.style.setProperty('--player-h', player.offsetHeight + 'px');
    }
}
if (player && !resizeObserver) {
    resizeObserver = new ResizeObserver(updatePlayerHeight);
    resizeObserver.observe(player);
}

let audioCtx = null;
let gainNode = null;
let eqFilterNodes = [];
let replayGainNode = null;
let limiterNode = null;
let dspLimiterConnected = false;
let dspCurrentTrack = null;

const EQ_FREQUENCIES = [60, 150, 400, 1000, 2400, 15000];
const EQ_LABELS = ['60', '150', '400', '1K', '2.4K', '15K'];
const EQ_PRESETS = [
    { id: 'flat', name: 'Flat', gains: [0, 0, 0, 0, 0, 0] },
    { id: 'bass_boost', name: 'Bass Boost', gains: [6.0, 4.5, 1.5, 0.0, 0.0, 0.5] },
    { id: 'vocal', name: 'Vocal', gains: [-2.0, -1.0, 1.5, 4.0, 3.5, 1.0] },
    { id: 'electronic', name: 'Electronic', gains: [5.0, 3.5, -1.0, 0.5, 3.0, 4.5] },
    { id: 'acoustic', name: 'Acoustic', gains: [2.5, 1.5, 0.5, 1.0, 2.5, 3.0] },
    { id: 'rock', name: 'Rock', gains: [4.0, 2.0, -1.0, 1.0, 3.0, 4.0] },
    { id: 'late_night', name: 'Late Night', gains: [3.0, 1.5, 0.0, 1.0, -1.5, -3.0] },
    { id: 'treble_boost', name: 'Treble Boost', gains: [0.0, 0.0, 0.5, 1.5, 3.5, 5.5] }
];

let eqEnabled = localStorage.getItem('jam_eq_enabled') === 'true';
let volNormEnabled = localStorage.getItem('jam_vol_norm_enabled') === 'true';
let eqPresetId = localStorage.getItem('jam_eq_preset') || 'flat';
let eqBands = (() => {
    try {
        const parsed = JSON.parse(localStorage.getItem('jam_eq_bands') || 'null');
        if (Array.isArray(parsed) && parsed.length === EQ_FREQUENCIES.length) {
            return parsed.map(v => {
                const n = Number(v);
                return isFinite(n) ? Math.max(-12, Math.min(12, Math.round(n * 2) / 2)) : 0;
            });
        }
    } catch (_) { }
    return [0, 0, 0, 0, 0, 0];
})();

function saveAudioDSPSettings() {
    localStorage.setItem('jam_eq_enabled', eqEnabled ? 'true' : 'false');
    localStorage.setItem('jam_vol_norm_enabled', volNormEnabled ? 'true' : 'false');
    localStorage.setItem('jam_eq_preset', eqPresetId);
    localStorage.setItem('jam_eq_bands', JSON.stringify(eqBands));
}

function computeReplayGainLinear(track) {
    if (!volNormEnabled) return 1.0;
    const resolved = (track && track.replayGain) ? track : (track?.id ? trackMap.get(track.id) || track : null);
    const rg = resolved?.replayGain;
    let gainDb = -4.0;
    if (rg && typeof rg.trackGain === 'number' && isFinite(rg.trackGain)) {
        gainDb = rg.trackGain;
    } else if (rg && typeof rg.albumGain === 'number' && isFinite(rg.albumGain)) {
        gainDb = rg.albumGain;
    }
    let linear = Math.pow(10, gainDb / 20);
    const peak = (rg && typeof rg.trackPeak === 'number' && rg.trackPeak > 0)
        ? rg.trackPeak
        : (rg && typeof rg.albumPeak === 'number' && rg.albumPeak > 0 ? rg.albumPeak : null);
    if (peak && linear * peak > 0.98) {
        linear = 0.98 / peak;
    }
    return Math.max(0.1, Math.min(2.5, linear));
}

function syncAudioDSPGraph() {
    if (!audioCtx || !replayGainNode || !limiterNode || !gainNode) return;
    const shouldEngageLimiter = eqEnabled || volNormEnabled;
    if (shouldEngageLimiter === dspLimiterConnected) return;
    try { replayGainNode.disconnect(); } catch (_) { }
    try { limiterNode.disconnect(); } catch (_) { }
    if (shouldEngageLimiter) {
        replayGainNode.connect(limiterNode);
        limiterNode.connect(gainNode);
        dspLimiterConnected = true;
    } else {
        replayGainNode.connect(gainNode);
        dspLimiterConnected = false;
    }
}

function applyAudioDSP(trackOverride) {
    if (trackOverride !== undefined) {
        dspCurrentTrack = trackOverride;
    }
    const activeTrack = dspCurrentTrack || (queue && qIdx >= 0 ? queue[qIdx] : null);
    if (!audioCtx) return;
    const now = audioCtx.currentTime;
    if (eqFilterNodes.length === EQ_FREQUENCIES.length) {
        for (let i = 0; i < EQ_FREQUENCIES.length; i++) {
            const targetDb = eqEnabled ? (eqBands[i] || 0) : 0;
            eqFilterNodes[i].gain.setTargetAtTime(targetDb, now, 0.015);
        }
    }
    if (replayGainNode) {
        const targetLinear = computeReplayGainLinear(activeTrack);
        replayGainNode.gain.setTargetAtTime(targetLinear, now, 0.025);
    }
    syncAudioDSPGraph();
}

function applyVolume(vol) {
    if (gainNode) {
        gainNode.gain.value = vol;
        if (audio) { try { audio.volume = 1; } catch (e) { } }
    } else if (audio) {
        audio.volume = vol;
    }
}

function startAudioContextHeartbeat(ctx) {
    setInterval(() => {
        if (ctx.state === 'suspended') ctx.resume();
        const buf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(0);
    }, 25000);
}

function initAudioContext(audioEl) {
    if (window.Capacitor && window.Capacitor.getPlatform() === 'ios') return;
    if (audioCtx) return;
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    audioCtx = new AudioContext();
    gainNode = audioCtx.createGain();
    replayGainNode = audioCtx.createGain();
    limiterNode = audioCtx.createDynamicsCompressor();
    limiterNode.threshold.value = -1.0;
    limiterNode.knee.value = 2.0;
    limiterNode.ratio.value = 20.0;
    limiterNode.attack.value = 0.001;
    limiterNode.release.value = 0.05;

    eqFilterNodes = EQ_FREQUENCIES.map((freq, idx) => {
        const filter = audioCtx.createBiquadFilter();
        if (idx === 0) {
            filter.type = 'lowshelf';
        } else if (idx === EQ_FREQUENCIES.length - 1) {
            filter.type = 'highshelf';
        } else {
            filter.type = 'peaking';
            filter.Q.value = 1.0;
        }
        filter.frequency.value = freq;
        filter.gain.value = eqEnabled ? (eqBands[idx] || 0) : 0;
        return filter;
    });

    for (let i = 0; i < eqFilterNodes.length - 1; i++) {
        eqFilterNodes[i].connect(eqFilterNodes[i + 1]);
    }
    eqFilterNodes[eqFilterNodes.length - 1].connect(replayGainNode);

    const elements = typeof audioEl.getElements === 'function' ? audioEl.getElements() : [audioEl];
    const initialVol = audioEl.volume;
    elements.forEach(el => {
        const source = audioCtx.createMediaElementSource(el);
        source.connect(eqFilterNodes[0]);
        try { el.volume = 1; } catch (e) { }
    });

    dspLimiterConnected = false;
    replayGainNode.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    gainNode.gain.value = initialVol;
    applyAudioDSP();
    startAudioContextHeartbeat(audioCtx);
}

if (audio) applyVolume(Math.pow(SAVED_VOL / 100, 3));
if (audio) initAudioContext(audio);

function unlockAudioContextOnGesture() {
    if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => { });
    }
}
document.addEventListener('pointerdown', unlockAudioContextOnGesture, { passive: true });
document.addEventListener('keydown', unlockAudioContextOnGesture, { passive: true });

function fmt(s) { if (!s || isNaN(s)) return '-'; s = Math.round(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') }
function hdrs() { return token ? { 'x-auth-token': token, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' } }
function hget() { return token ? { 'x-auth-token': token } : {} }

async function checkAuth() {
    try {
        const r = await fetch('/api/status', { headers: hget() });
        if (r.status === 401) { showAuth(); return false; }
        return true;
    } catch (e) {
        console.error("Auth check failed", e);
        if (token || localStorage.getItem(TOKEN_KEY)) {
            return true;
        }
        return false;
    }
}
function showAuth() { if (authOverlay) authOverlay.style.display = 'flex' }
function hideAuth() { if (authOverlay) authOverlay.style.display = 'none' }

if (authSubmit) {
    authSubmit.onclick = async () => {
        const enteredToken = authInput.value.trim();
        if (authError) authError.style.display = 'none';
        token = enteredToken;
        const r = await fetch('/api/status', { headers: { 'x-auth-token': token } });
        if (r.ok) {
            localStorage.setItem(TOKEN_KEY, token);
            setTokenCookie(token);
            hideAuth();
            init();
        } else {
            token = '';
            if (authError) authError.style.display = 'block';
        }
    };
}

if (authInput && !authKeydownListener) {
    authKeydownListener = (e) => { if (e.key === 'Enter') authSubmit.click() };
    authInput.addEventListener('keydown', authKeydownListener);
}

let detailReturnTab = 'library';

function getActiveTopTab() {
    const viewCatalog = document.getElementById('view-catalog');
    if (viewCatalog && viewCatalog.classList.contains('active')) return 'catalog';
    const viewPlaylists = document.getElementById('view-playlists');
    if (viewPlaylists && viewPlaylists.classList.contains('active')) return 'playlists';
    return 'library';
}

function activateTabUI(name) {
    const validTab = (name === 'catalog' || name === 'playlists') ? name : 'library';
    const viewLibrary = document.getElementById('view-library');
    const viewCatalog = document.getElementById('view-catalog');
    const viewPlaylists = document.getElementById('view-playlists');

    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === validTab));
    document.querySelectorAll('.sidebar-item[data-tab]').forEach(t => t.classList.toggle('active', t.dataset.tab === validTab));
    document.querySelectorAll('.dock-item[data-tab]').forEach(t => t.classList.toggle('active', t.dataset.tab === validTab));

    if (viewLibrary) viewLibrary.classList.toggle('active', validTab === 'library');
    if (viewCatalog) viewCatalog.classList.toggle('active', validTab === 'catalog');
    if (viewPlaylists) viewPlaylists.classList.toggle('active', validTab === 'playlists');
}

function clearTrackListView() {
    if (typeof renderGeneration === 'number') renderGeneration++;
    if (trackList) {
        trackList.innerHTML = '';
        trackList.style.display = 'none';
        trackList.classList.remove('album-detail-view', 'all-songs-collapsed');
    }
    if (empty) empty.style.display = 'none';
    const libraryCards = document.getElementById('library-cards');
    const artistsSection = document.getElementById('artists-section');
    const albumsSection = document.getElementById('albums-section');
    if (libraryCards) libraryCards.classList.remove('show');
    if (artistsSection) artistsSection.style.display = 'none';
    if (albumsSection) albumsSection.style.display = 'none';
}

function clearPlaylistDetailView() {
    if (typeof playlistDetailReqSeq === 'number') playlistDetailReqSeq++;
    currentPlaylist = null;
    if (playlistDetail) playlistDetail.classList.remove('active');
    if (playlistsListView) playlistsListView.style.display = '';
}

function clearSearchInputs(closeMobileOverlay = false) {
    if (searchEl) searchEl.value = '';
    const sidebarSearchEl = document.getElementById('sidebar-search');
    if (sidebarSearchEl) sidebarSearchEl.value = '';
    if (closeMobileOverlay) {
        const floatingSearchWrap = document.getElementById('floating-search-wrap');
        if (floatingSearchWrap) floatingSearchWrap.style.display = 'none';
    }
}

const VIEW_TAB_ORDER = { library: 0, catalog: 1, playlists: 2 };
let activeViewTransitionAnim = null;

function cancelActiveViewTransition() {
    if (activeViewTransitionAnim) {
        try { activeViewTransitionAnim.cancel(); } catch (_) { }
        activeViewTransitionAnim = null;
    }
}

function getActiveViewElement() {
    if (currentDetailView) {
        if (currentDetailView.type === 'playlist') return playlistDetail || document.getElementById('view-playlists');
        return trackList || document.getElementById('view-library');
    }
    const tab = getActiveTopTab();
    if (tab === 'catalog') return document.getElementById('view-catalog');
    if (tab === 'playlists') return document.getElementById('view-playlists');
    return document.getElementById('view-library');
}

function animateViewTransition(el, kind = 'fade') {
    cancelActiveViewTransition();
    if (!el || typeof el.animate !== 'function' || reducedMotionQuery.matches) return;

    let keyframes;
    let duration = 240;
    let easing = 'cubic-bezier(0.22, 1, 0.36, 1)';

    if (kind === 'forward-tab') {
        keyframes = [
            { opacity: 0, transform: 'translate3d(16px, 0, 0)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' }
        ];
    } else if (kind === 'backward-tab') {
        keyframes = [
            { opacity: 0, transform: 'translate3d(-16px, 0, 0)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' }
        ];
    } else if (kind === 'detail-in') {
        duration = 260;
        keyframes = [
            { opacity: 0, transform: 'translate3d(0, 12px, 0) scale(0.994)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' }
        ];
    } else if (kind === 'back') {
        duration = 230;
        keyframes = [
            { opacity: 0, transform: 'translate3d(-14px, 0, 0)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' }
        ];
    } else {
        duration = 200;
        easing = 'ease-out';
        keyframes = [
            { opacity: 0 },
            { opacity: 1 }
        ];
    }

    const anim = el.animate(keyframes, { duration, easing });
    activeViewTransitionAnim = anim;
    anim.onfinish = () => { if (activeViewTransitionAnim === anim) activeViewTransitionAnim = null; };
    anim.oncancel = () => { if (activeViewTransitionAnim === anim) activeViewTransitionAnim = null; };
}

function switchTab(name) {
    const prevTab = getActiveTopTab();
    const wasInDetail = !!currentDetailView;
    if (!wasInDetail && prevTab === name) {
        const main = document.getElementById('main');
        if (main && main.scrollTop > 0) main.scrollTo({ top: 0, behavior: 'smooth' });
        return;
    }

    triggerHaptic('IMPACT_LIGHT');
    if (typeof saveScroll === 'function') saveScroll();
    const sortBtn = document.getElementById('sort-btn');
    const themeToggle = document.getElementById('theme-toggle');

    detailReturnTab = name;
    closeDetailView(true);
    activateTabUI(name);

    if (sortBtn) sortBtn.style.display = 'none';
    if (themeToggle) themeToggle.style.display = '';

    if (name === 'library') {
        const suggestedSection = document.getElementById('suggested-section');
        if (suggestedSection) suggestedSection.style.display = 'block';
        clearTrackListView();
    }
    if (name === 'playlists') loadPlaylists();
    if (name === 'catalog') renderCatalogView();
    if (typeof restoreScroll === 'function') restoreScroll();

    let transitionKind = 'fade';
    if (prevTab === name) {
        transitionKind = 'back';
    } else {
        const prevIdx = VIEW_TAB_ORDER[prevTab] ?? 0;
        const nextIdx = VIEW_TAB_ORDER[name] ?? 0;
        transitionKind = nextIdx > prevIdx ? 'forward-tab' : 'backward-tab';
    }
    animateViewTransition(getActiveViewElement(), transitionKind);
}

document.querySelectorAll('.tab').forEach(tab => { tab.onclick = () => switchTab(tab.dataset.tab); });
document.querySelectorAll('.sidebar-item[data-tab]').forEach(item => { item.onclick = () => switchTab(item.dataset.tab); });
document.querySelectorAll('.dock-item[data-tab]').forEach(item => { item.onclick = () => switchTab(item.dataset.tab); });

const sidebarLogo = document.querySelector('.sidebar-logo');
if (sidebarLogo) {
    let logoHueCur = 0;
    let logoHueStart = 0;
    let logoHueTarget = 0;
    let logoFlowCur = 0;
    let logoFlowStart = 0;
    let logoFlowTarget = 0;
    let logoStartTime = 0;
    let logoDuration = 8000;
    let logoRaf = null;
    let logoPopSpring = null;

    const tickLogoHue = (now) => {
        const elapsed = now - logoStartTime;
        const t = Math.min(1, elapsed / logoDuration);
        const eased = 1 - Math.pow(1 - t, 3);
        logoHueCur = logoHueStart + (logoHueTarget - logoHueStart) * eased;
        logoFlowCur = logoFlowStart + (logoFlowTarget - logoFlowStart) * eased;

        if (t >= 1) {
            logoHueCur = 0;
            logoHueTarget = 0;
            logoFlowCur = 0;
            logoFlowTarget = 0;
            logoRaf = null;
            sidebarLogo.style.removeProperty('--logo-hue');
            sidebarLogo.style.removeProperty('--logo-bg-pos');
            sidebarLogo.style.removeProperty('--logo-irid-opacity');
            sidebarLogo.style.removeProperty('--logo-base-pct');
            return;
        }

        let iridOpacity = 1;
        if (t < 0.06) {
            iridOpacity = t / 0.06;
        } else if (t > 0.82) {
            iridOpacity = Math.max(0, 1 - (t - 0.82) / 0.18);
        }
        const smoothOpacity = iridOpacity * iridOpacity * (3 - 2 * iridOpacity);
        const basePct = Math.round((1 - smoothOpacity) * 100);
        const bgX = 50 + Math.sin(logoFlowCur) * 50;
        const bgY = 50 + Math.cos(logoFlowCur * 0.75) * 50;

        sidebarLogo.style.setProperty('--logo-hue', `${logoHueCur.toFixed(1)}deg`);
        sidebarLogo.style.setProperty('--logo-bg-pos', `${bgX.toFixed(1)}% ${bgY.toFixed(1)}%`);
        sidebarLogo.style.setProperty('--logo-irid-opacity', smoothOpacity.toFixed(3));
        sidebarLogo.style.setProperty('--logo-base-pct', `${basePct}%`);
        logoRaf = requestAnimationFrame(tickLogoHue);
    };

    sidebarLogo.addEventListener('click', () => {
        if (!logoPopSpring) {
            logoPopSpring = new JamSpring(1, (s) => {
                sidebarLogo.style.transform = Math.abs(s - 1) < 0.0005 ? '' : `scale(${s.toFixed(4)})`;
            }, { visualDuration: 0.24, bounce: 0.35 });
        }

        triggerHaptic('IMPACT_LIGHT');
        if (reducedMotionQuery.matches) return;

        logoPopSpring.jump(0.92);
        logoPopSpring.set(1);

        logoHueStart = logoHueCur;
        logoFlowStart = logoFlowCur;
        const baseHueTarget = logoRaf ? Math.ceil(logoHueCur / 360) * 360 : 0;
        logoHueTarget = baseHueTarget + 1080;
        logoFlowTarget = logoFlowCur + Math.PI * 5;
        logoStartTime = performance.now();
        logoDuration = 8000;

        if (!logoRaf) {
            logoRaf = requestAnimationFrame(tickLogoHue);
        }
    });
}

window.onNativeTabSelected = function (tabName) {
    if (tabName === 'search') {
        switchTab('library');
    } else {
        switchTab(tabName);
    }
};

async function loadTracks(forceRefresh = false) {
    libraryCardsBuilt = false;
    if (loading) loading.style.display = 'flex';
    if (empty) empty.style.display = 'none';
    if (trackList) trackList.innerHTML = '';
    try {
        tracks = await Navidrome.getTracks(forceRefresh);
        trackMap.clear();
        libraryTrackIds.clear();
        for (const t of tracks) {
            trackMap.set(t.id, t);
            libraryTrackIds.add(String(t.id));
        }
        if (!tracks.length) {
            if (loading) loading.style.display = 'none';
            if (empty) empty.style.display = 'flex';
            return;
        }
        renderLibraryCards();
        applyFilter();
        renderCatalogView();
        if (loading) loading.style.display = 'none';
    } catch (e) {
        if (loading) loading.style.display = 'none';
        if (empty) {
            const swActive = !!navigator.serviceWorker?.controller;
            const capActive = !!window.Capacitor;
            const httpActive = !!window.Capacitor?.Plugins?.CapacitorHttp;
            empty.innerHTML = `No tracks found.<br><span style="font-size:10px;color:var(--danger);word-break:break-all">Error: ${e.message || e} (SW: ${swActive}, Cap: ${capActive}, Http: ${httpActive})</span>`;
            empty.style.display = 'flex';
        }
    }
}

let libraryCardsBuilt = false;
function renderLibraryCards() {
    if (libraryCardsBuilt) return;
    libraryCardsBuilt = true;
    const suggestedContainer = document.getElementById('suggested-container');
    const artistsContainer = document.getElementById('artists-container');
    const albumsContainer = document.getElementById('albums-container');
    if (!artistsContainer || !albumsContainer) return;

    artistsContainer.innerHTML = '';
    albumsContainer.innerHTML = '';

    const artists = new Map();
    const albums = new Map();

    tracks.forEach(t => {
        if (t.artist) {
            if (!artists.has(t.artist)) artists.set(t.artist, { count: 0, artwork: null });
            artists.get(t.artist).count++;
            if (!artists.get(t.artist).artwork && t.id) artists.get(t.artist).artwork = t.id;
        }
        if (t.album) {
            if (!albums.has(t.album)) albums.set(t.album, { count: 0, artist: t.artist, artwork: null });
            albums.get(t.album).count++;
            if (!albums.get(t.album).artwork && t.id) albums.get(t.album).artwork = t.id;
        }
    });

    if (_coverObserver) _coverObserver.disconnect();
    if (_artistImgObserver) _artistImgObserver.disconnect();

    _coverObserver = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (!entry.isIntersecting) return;
            const card = entry.target;
            const id = card.dataset.artworkId;
            if (id) {
                const size = card.dataset.coverSize ? parseInt(card.dataset.coverSize, 10) : 200;
                const cacheKey = `${id}_${size}`;
                if (coverCacheHas(cacheKey) && coverCacheGet(cacheKey)) {
                    card.style.backgroundImage = `url(${coverCacheGet(cacheKey)})`;
                } else {
                    ensureCoverUrl(id, size).then(url => {
                        if (url) card.style.backgroundImage = `url(${url})`;
                    });
                }
            }
            _coverObserver.unobserve(card);
        });
    }, { rootMargin: '600px' });

    _artistImgObserver = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (!entry.isIntersecting) return;
            const img = entry.target;
            const name = img.dataset.artistName;
            if (name) loadArtistImage(name, img);
            _artistImgObserver.unobserve(img);
        });
    }, { rootMargin: '200px' });

    const fragA = document.createDocumentFragment();
    Array.from(artists.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .forEach(([artist, data]) => {
            const card = document.createElement('div');
            card.className = 'artist-card';
            if (data.artwork) card.dataset.artworkId = data.artwork;

            const artistImg = document.createElement('img');
            artistImg.className = 'artist-portrait';
            artistImg.dataset.artistName = artist;
            artistImg.alt = '';
            artistImg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:0;visibility:hidden;';
            artistImg.onerror = () => { artistImg.style.visibility = 'hidden'; };

            const overlay = document.createElement('div');
            overlay.style.cssText = 'position:absolute;inset:0;z-index:1';
            const label = document.createElement('span');
            label.textContent = artist;
            card.append(artistImg, overlay, label);
            card.onclick = () => openArtistDetail(artist);
            fragA.appendChild(card);
            if (data.artwork) _coverObserver.observe(card);
            _artistImgObserver.observe(artistImg);
        });
    artistsContainer.appendChild(fragA);

    const fragB = document.createDocumentFragment();
    Array.from(albums.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .forEach(([album, data]) => {
            const card = document.createElement('div');
            card.className = 'album-card';
            card.dataset.albumName = album;
            if (data.artwork) card.dataset.artworkId = data.artwork;
            const overlay = document.createElement('div');
            const label = document.createElement('span');
            label.textContent = album;
            card.append(overlay, label);
            card.onclick = () => openAlbumDetail(album, card);
            fragB.appendChild(card);
            if (data.artwork) _coverObserver.observe(card);
        });
    albumsContainer.appendChild(fragB);

    const suggestedPrevBtn = document.getElementById('suggested-prev-btn');
    const suggestedNextBtn = document.getElementById('suggested-next-btn');
    const recentlyAddedSubsection = document.getElementById('recently-added-subsection');
    const recentlyAddedContainer = document.getElementById('recently-added-container');
    const recentlyAddedPrevBtn = document.getElementById('recently-added-prev-btn');
    const recentlyAddedNextBtn = document.getElementById('recently-added-next-btn');
    const recentlyAddedTitle = document.getElementById('recently-added-title');
    const openRecentlyAddedBtn = document.getElementById('open-recently-added-btn');
    const recentlyPlayedSubsection = document.getElementById('recently-played-subsection');
    const recentlyPlayedContainer = document.getElementById('recently-played-container');
    const recentlyPlayedPrevBtn = document.getElementById('recently-played-prev-btn');
    const recentlyPlayedNextBtn = document.getElementById('recently-played-next-btn');
    const recentlyPlayedTitle = document.getElementById('recently-played-title');
    const openRecentlyPlayedBtn = document.getElementById('open-recently-played-btn');
    const upNextSubsection = document.getElementById('up-next-subsection');
    const upNextContainer = document.getElementById('up-next-container');

    function setupTrackCarousel(container, prevBtn, nextBtn) {
        if (!container) return () => { };
        const updateNav = () => {
            const sl = Math.round(container.scrollLeft);
            const maxScroll = Math.max(0, container.scrollWidth - container.clientWidth);
            if (prevBtn) prevBtn.classList.toggle('hidden', sl <= 4);
            if (nextBtn) nextBtn.classList.toggle('hidden', maxScroll <= 4 || sl >= maxScroll - 4);
        };
        if (!container._navAttached) {
            container._navAttached = true;
            container.addEventListener('scroll', updateNav, { passive: true });
            window.addEventListener('resize', updateNav);
        }
        if (prevBtn) {
            prevBtn.onclick = (e) => {
                e.stopPropagation();
                const groupEl = container.querySelector('.suggested-track-group');
                const step = groupEl ? groupEl.offsetWidth + 16 : container.clientWidth;
                container.scrollBy({ left: -step, behavior: 'smooth' });
            };
        }
        if (nextBtn) {
            nextBtn.onclick = (e) => {
                e.stopPropagation();
                const groupEl = container.querySelector('.suggested-track-group');
                const step = groupEl ? groupEl.offsetWidth + 16 : container.clientWidth;
                container.scrollBy({ left: step, behavior: 'smooth' });
            };
        }
        return updateNav;
    }

    function populateTrackCarousel(container, list, playContextList, updateNav, rowOptions = {}) {
        if (!container) return;
        container.innerHTML = '';
        const frag = document.createDocumentFragment();
        const sliceList = list.slice(0, 12);
        for (let i = 0; i < sliceList.length; i += 3) {
            const group = document.createElement('div');
            group.className = 'suggested-track-group';
            const slice = sliceList.slice(i, i + 3);
            slice.forEach(t => {
                group.appendChild(makeRow(t, true, false, { inSuggested: true, playList: playContextList, ...rowOptions }));
            });
            frag.appendChild(group);
        }
        container.appendChild(frag);
        container.scrollLeft = 0;
        if (updateNav) requestAnimationFrame(updateNav);
    }

    const updateSuggestedNavButtons = setupTrackCarousel(suggestedContainer, suggestedPrevBtn, suggestedNextBtn);
    const updateRecentlyAddedNav = setupTrackCarousel(recentlyAddedContainer, recentlyAddedPrevBtn, recentlyAddedNextBtn);
    const updateRecentlyPlayedNav = setupTrackCarousel(recentlyPlayedContainer, recentlyPlayedPrevBtn, recentlyPlayedNextBtn);

    function renderSuggestedCards(force = false) {
        if (!suggestedContainer || !tracks.length) return;

        let suggestedIds = [];
        const saved = localStorage.getItem('jam_suggested_tracks');
        const savedTime = localStorage.getItem('jam_suggested_time');
        const now = Date.now();

        if (!force && saved && savedTime && now - parseInt(savedTime) < 3600000) {
            try { suggestedIds = JSON.parse(saved); } catch (e) { }
        }

        let suggestedTracks = [];
        if (suggestedIds.length) {
            suggestedTracks = suggestedIds.map(id => trackMap.get(id)).filter(Boolean);
        }

        if (suggestedTracks.length < 12) {
            suggestedTracks = [...tracks].sort(() => 0.5 - Math.random()).slice(0, 12);
            localStorage.setItem('jam_suggested_tracks', JSON.stringify(suggestedTracks.map(t => t.id)));
            localStorage.setItem('jam_suggested_time', now.toString());
        }

        populateTrackCarousel(suggestedContainer, suggestedTracks, tracks, updateSuggestedNavButtons, { shuffleOverride: true });
    }

    async function renderRecentlyAddedSection() {
        if (!recentlyAddedContainer) return;
        try {
            const addedTracks = await Navidrome.getRecentlyAdded();
            const resolved = addedTracks.map(t => trackMap.get(t.id) || t).filter(Boolean);
            if (!resolved.length) {
                if (recentlyAddedSubsection) recentlyAddedSubsection.style.display = 'none';
                return;
            }
            if (recentlyAddedSubsection) recentlyAddedSubsection.style.display = '';
            populateTrackCarousel(recentlyAddedContainer, resolved.slice(0, 12), resolved, updateRecentlyAddedNav);
        } catch (e) {
            console.error('Failed to render Recently Added section', e);
        }
    }

    function renderRecentlyPlayedSection() {
        if (!recentlyPlayedContainer) return;
        let recentIds = [];
        try {
            recentIds = JSON.parse(localStorage.getItem('jam_recently_played') || '[]');
        } catch (_) { }
        const recentTracks = recentIds
            .filter(id => !_activelyPlayingTrackId || String(id) !== String(_activelyPlayingTrackId))
            .map(id => trackMap.get(id))
            .filter(Boolean);
        if (!recentTracks.length) {
            if (recentlyPlayedSubsection) recentlyPlayedSubsection.style.display = 'none';
            return;
        }
        if (recentlyPlayedSubsection) recentlyPlayedSubsection.style.display = '';
        populateTrackCarousel(recentlyPlayedContainer, recentTracks.slice(0, 12), recentTracks, updateRecentlyPlayedNav);
    }
    window._refreshRecentlyPlayedSection = renderRecentlyPlayedSection;

    function renderUpNextSection() {
        if (!upNextContainer) return;
        const upcoming = (qIdx >= 0 && queue.length > qIdx + 1)
            ? queue.slice(qIdx + 1, qIdx + 1 + 12)
            : [];
        if (!upcoming.length) {
            if (upNextSubsection) upNextSubsection.style.display = 'none';
            upNextContainer.innerHTML = '';
            return;
        }
        if (upNextSubsection) upNextSubsection.style.display = '';
        upNextContainer.innerHTML = '';
        const frag = document.createDocumentFragment();
        const baseQueueIdx = qIdx + 1;
        for (let i = 0; i < upcoming.length; i += 3) {
            const group = document.createElement('div');
            group.className = 'suggested-track-group';
            const slice = upcoming.slice(i, i + 3);
            slice.forEach((t, offset) => {
                const targetIdx = baseQueueIdx + i + offset;
                group.appendChild(makeRow(t, true, false, {
                    inSuggested: true,
                    onPlay: () => {
                        triggerHaptic('IMPACT_LIGHT');
                        qIdx = targetIdx;
                        play(queue[qIdx], targetIdx);
                        updateActive();
                        renderQueue();
                        renderVertQueue();
                    }
                }));
            });
            frag.appendChild(group);
        }
        upNextContainer.appendChild(frag);
        upNextContainer.scrollLeft = 0;
    }
    window._refreshUpNextSection = renderUpNextSection;

    const handleOpenRecentlyAdded = (e) => {
        if (e) e.stopPropagation();
        const pl = playlists.find(p => p.id === 'smart:newest') || SMART_PLAYLISTS.find(p => p.id === 'smart:newest') || { id: 'smart:newest', name: 'Recently Added', image: '', tracks: [] };
        openPlaylistDetail(pl);
    };
    if (recentlyAddedTitle) recentlyAddedTitle.onclick = handleOpenRecentlyAdded;
    if (openRecentlyAddedBtn) openRecentlyAddedBtn.onclick = handleOpenRecentlyAdded;

    const handleOpenRecentlyPlayed = (e) => {
        if (e) e.stopPropagation();
        const pl = playlists.find(p => p.id === 'smart:recent') || SMART_PLAYLISTS.find(p => p.id === 'smart:recent') || { id: 'smart:recent', name: 'Recently Played', image: '', tracks: [] };
        openPlaylistDetail(pl);
    };
    if (recentlyPlayedTitle) recentlyPlayedTitle.onclick = handleOpenRecentlyPlayed;
    if (openRecentlyPlayedBtn) openRecentlyPlayedBtn.onclick = handleOpenRecentlyPlayed;

    const smartMixesContainer = document.getElementById('smart-mixes-container');
    if (smartMixesContainer) {
        renderSmartMixesCards();
    }

    renderRecentlyAddedSection();
    renderRecentlyPlayedSection();
    renderUpNextSection();

    if (suggestedContainer) {
        renderSuggestedCards();

        const checkAndRefresh = () => {
            const savedTime = localStorage.getItem('jam_suggested_time');
            if (savedTime && Date.now() - parseInt(savedTime) >= 3600000) {
                if (audio.paused && document.visibilityState === 'hidden') {
                    renderSuggestedCards(true);
                    renderSmartMixesCards();
                }
            }
        };

        suggestedCardsInterval = setInterval(checkAndRefresh, 60000);

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                const savedTime = localStorage.getItem('jam_suggested_time');
                if (savedTime && Date.now() - parseInt(savedTime) >= 3600000 && audio.paused) {
                    renderSuggestedCards(true);
                    renderSmartMixesCards();
                }
            }
        });

        const discoverTitle = document.getElementById('discover-title');
        const refreshBtn = document.getElementById('refresh-suggested-btn');
        if (refreshBtn) {
            const triggerDiscoverRefresh = (e) => {
                if (e) e.stopPropagation();
                if (refreshBtn._rot == null) {
                    refreshBtn.style.setProperty('transform', 'rotate(0deg)', 'important');
                    refreshBtn.getBoundingClientRect();
                }
                refreshBtn.style.setProperty('transition', 'transform 0.3s ease', 'important');
                refreshBtn.style.setProperty('transform', `rotate(${(refreshBtn._rot || 0) + 360}deg)`, 'important');
                refreshBtn._rot = (refreshBtn._rot || 0) + 360;
                renderSuggestedCards(true);
            };
            refreshBtn.onclick = triggerDiscoverRefresh;
            if (discoverTitle) discoverTitle.onclick = triggerDiscoverRefresh;
        }
    }
}

const MIX_GENRES = {
    'upbeat': ['Electro', 'Dance', 'Rap'],
    'chill': ['R&B', 'Dance', 'Pop'],
    'flow': ['Rap', 'R&B', 'Pop']
};

function generateSmartGenreMix(mixId, force = false) {
    const genres = MIX_GENRES[mixId];
    if (!genres) return [];

    const now = Date.now();
    const cacheKey = `jam_smart_mix_${mixId}_tracks_v3`;
    const timeKey = `jam_smart_mix_${mixId}_time_v3`;

    const saved = localStorage.getItem(cacheKey);
    const savedTime = localStorage.getItem(timeKey);

    if (!force && saved && savedTime && now - parseInt(savedTime, 10) < 86400000) {
        try {
            const cachedIds = JSON.parse(saved);
            if (Array.isArray(cachedIds) && cachedIds.length > 0) {
                return cachedIds;
            }
        } catch (e) {
            console.error(`Failed to parse cached IDs for ${mixId}`, e);
        }
    }

    const lowercaseGenres = genres.map(g => g.toLowerCase());
    const matchedTracks = tracks.filter(t => {
        const tg = (t.genre || '').toLowerCase();
        return lowercaseGenres.includes(tg);
    });

    if (matchedTracks.length === 0) {
        return [];
    }

    const grouped = {};
    lowercaseGenres.forEach(g => { grouped[g] = []; });
    matchedTracks.forEach(t => {
        const tg = (t.genre || '').toLowerCase();
        if (grouped[tg]) grouped[tg].push(t);
    });

    const selectedTracks = [];
    const selectedIds = new Set();

    lowercaseGenres.forEach(g => {
        const groupList = grouped[g];
        if (groupList && groupList.length > 0) {
            const shuffledGroup = [...groupList].sort(() => 0.5 - Math.random());
            const capped = shuffledGroup.slice(0, 5);
            capped.forEach(t => {
                selectedTracks.push(t);
                selectedIds.add(t.id);
            });
        }
    });

    if (selectedTracks.length < 20) {
        const remainingPool = matchedTracks.filter(t => !selectedIds.has(t.id));
        if (remainingPool.length > 0) {
            const shuffledRemaining = remainingPool.sort(() => 0.5 - Math.random());
            const needed = 20 - selectedTracks.length;
            const overflow = shuffledRemaining.slice(0, needed);
            overflow.forEach(t => {
                selectedTracks.push(t);
                selectedIds.add(t.id);
            });
        }
    }

    const finalSelection = selectedTracks.sort(() => 0.5 - Math.random()).map(t => t.id);

    localStorage.setItem(cacheKey, JSON.stringify(finalSelection));
    localStorage.setItem(timeKey, now.toString());

    return finalSelection;
}

function attachMotionHoverSpring(el, options = {}) {
    if (!el || el._motionHoverAttached) return;
    el._motionHoverAttached = true;

    const hoverScale = options.hoverScale ?? 1.12;
    const pressScale = options.pressScale ?? 0.96;
    const springConfig = {
        visualDuration: options.visualDuration ?? 0.28,
        bounce: options.bounce ?? 0.30
    };

    let hovered = false;
    const scaleSpring = new JamSpring(1, (v) => {
        if (Math.abs(v - 1) < 0.0005 && !hovered) {
            el.style.transform = '';
        } else {
            el.style.transform = `scale(${v.toFixed(4)})`;
        }
    }, springConfig);

    el.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'touch') return;
        hovered = true;
        if (el.classList.contains('is-dragging')) return;
        el.classList.add('is-hovered');
        el.style.zIndex = '10';
        scaleSpring.setConfig(springConfig);
        scaleSpring.set(hoverScale);
    });

    el.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'touch' || e.button !== 0) return;
        if (e.target.closest('button')) return;
        scaleSpring.setConfig({ visualDuration: 0.16, bounce: 0.1 });
        scaleSpring.set(pressScale);
    });

    const settleUp = () => {
        if (el.classList.contains('is-dragging')) {
            scaleSpring.setConfig({ visualDuration: 0.2, bounce: 0 });
            scaleSpring.set(1);
            return;
        }
        scaleSpring.setConfig(springConfig);
        if (hovered) {
            scaleSpring.set(hoverScale);
        } else {
            scaleSpring.set(1, undefined, () => {
                if (!hovered) {
                    el.style.zIndex = '';
                    el.style.transform = '';
                }
            });
        }
    };

    el.addEventListener('pointerup', (e) => {
        if (e.pointerType === 'touch') return;
        settleUp();
    });

    el.addEventListener('pointerleave', (e) => {
        if (e.pointerType === 'touch') return;
        hovered = false;
        el.classList.remove('is-hovered');
        scaleSpring.setConfig(springConfig);
        scaleSpring.set(1, undefined, () => {
            if (!hovered) {
                el.style.zIndex = '';
                el.style.transform = '';
            }
        });
    });

    el.addEventListener('pointercancel', () => {
        hovered = false;
        el.classList.remove('is-hovered');
        scaleSpring.setConfig({ visualDuration: 0.2, bounce: 0 });
        scaleSpring.set(1, undefined, () => {
            if (!hovered) {
                el.style.zIndex = '';
                el.style.transform = '';
            }
        });
    });

    el._resetHoverScale = () => {
        scaleSpring.setConfig({ visualDuration: 0.18, bounce: 0 });
        scaleSpring.set(1);
    };
}

function renderSmartMixesCards(force = false) {
    const container = document.getElementById('smart-mixes-container');
    if (!container || !tracks.length) return;

    container.innerHTML = '';
    const frag = document.createDocumentFragment();

    const targetMixes = SMART_PLAYLISTS.filter(pl =>
        ['smart:random', 'smart:genre:upbeat', 'smart:genre:chill', 'smart:genre:flow', 'smart:charts'].includes(pl.id)
    );

    const usedArtists = new Set();

    targetMixes.forEach(pl => {
        const card = document.createElement('div');
        card.className = 'suggested-card';
        card.dataset.mixId = pl.id.split(':').pop();

        let artworkTrackId = null;
        let mixTrackIds = [];

        if (pl.id === 'smart:random') {
            const savedDaily = localStorage.getItem('jam_daily_mix_tracks');
            const savedDailyTime = localStorage.getItem('jam_daily_mix_time');
            const now = Date.now();
            if (!force && savedDaily && savedDailyTime && now - parseInt(savedDailyTime, 10) < 86400000) {
                try { mixTrackIds = JSON.parse(savedDaily); } catch (e) { }
            }
            if (!mixTrackIds.length) {
                mixTrackIds = [...tracks].sort(() => 0.5 - Math.random()).slice(0, 20).map(t => t.id);
                localStorage.setItem('jam_daily_mix_tracks', JSON.stringify(mixTrackIds));
                localStorage.setItem('jam_daily_mix_time', now.toString());
            }
        } else {
            const mixId = pl.id.split(':').pop();
            mixTrackIds = generateSmartGenreMix(mixId, force);
        }

        let artistName = '';
        if (mixTrackIds.length > 0) {
            let chosenArtist = '';
            for (const id of mixTrackIds) {
                const track = trackMap.get(id);
                if (track && track.artist) {
                    const cleanArtist = track.artist.trim();
                    if (cleanArtist && !usedArtists.has(cleanArtist.toLowerCase())) {
                        chosenArtist = cleanArtist;
                        break;
                    }
                }
            }
            if (!chosenArtist) {
                const firstTrack = trackMap.get(mixTrackIds[0]);
                if (firstTrack) {
                    chosenArtist = firstTrack.artist || '';
                }
            }
            artistName = chosenArtist;
            pl.coverArtist = artistName;
            if (artistName) {
                usedArtists.add(artistName.toLowerCase());
            }
        }

        const overlay = document.createElement('div');
        const info = document.createElement('div');
        info.className = 'suggested-info';

        const titleLabel = document.createElement('div');
        titleLabel.className = 'suggested-title';
        const mixNameMatch = pl.name.match(/^(.+?)\s+(\d+)$/);
        if (mixNameMatch) {
            const labelSpan = document.createElement('span');
            labelSpan.className = 'mix-badge-label';
            labelSpan.textContent = mixNameMatch[1];

            const numSpan = document.createElement('span');
            numSpan.className = 'mix-badge-num';
            numSpan.textContent = mixNameMatch[2].padStart(2, '0');

            titleLabel.append(labelSpan, numSpan);
        } else {
            const labelSpan = document.createElement('span');
            labelSpan.className = 'mix-badge-label';
            labelSpan.textContent = pl.name;
            titleLabel.append(labelSpan);
        }

        const subLabel = document.createElement('div');
        subLabel.className = 'suggested-artist';
        subLabel.textContent = `${mixTrackIds.length} tracks`;

        info.append(titleLabel, subLabel);
        card.append(overlay, info);

        if (artistName) {
            const artistImg = document.createElement('img');
            artistImg.className = 'suggested-artist-bg';
            artistImg.dataset.artistName = artistName;
            artistImg.alt = '';
            artistImg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:0;visibility:hidden;';
            artistImg.onerror = () => { artistImg.style.visibility = 'hidden'; };
            card.appendChild(artistImg);
            if (_artistImgObserver) {
                _artistImgObserver.observe(artistImg);
            } else {
                loadArtistImage(artistName, artistImg);
            }
        } else if (pl.id === 'smart:charts') {
            const iconWrap = document.createElement('div');
            iconWrap.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;z-index:0;';
            iconWrap.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24"><path fill="none" d="M0 0h24v24H0z"/><path fill="rgba(255,255,255,0.5)" d="M16 6l2.29 2.29-4.88 4.88-4-4L2 16.59 3.41 18l6-6 4 4 6.3-6.29L22 12V6z"/></svg>';
            card.appendChild(iconWrap);
        }

        bindTapActivation(card, () => {
            const resolvedTracks = mixTrackIds.map(id => trackMap.get(id)).filter(Boolean);
            const fullPl = {
                ...pl,
                tracks: resolvedTracks.map(t => ({
                    trackId: t.id,
                    title: t.title,
                    artist: t.artist,
                    album: t.album
                }))
            };
            openPlaylistDetail(fullPl);
        });

        attachMotionHoverSpring(card);
        frag.appendChild(card);
    });

    const collectionCard = buildHomeCollectionCard();
    attachMotionHoverSpring(collectionCard);
    frag.appendChild(collectionCard);
    container.appendChild(frag);
    renderPlaylists();
}

function getWishlistCount() {
    try {
        const list = JSON.parse(localStorage.getItem('jam_wishlist_items') || '[]');
        return Array.isArray(list) ? list.length : 0;
    } catch (_) {
        return 0;
    }
}

async function refreshWishlistCache() {
    try {
        const res = await fetch('/api/wishlist', { headers: hget() });
        if (res.ok) {
            const list = await res.json();
            if (Array.isArray(list)) {
                localStorage.setItem('jam_wishlist_items', JSON.stringify(list));
                refreshHomeCollectionCard();
                renderPlaylists();
            }
        }
    } catch (_) { }
}

const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

class JamSpring {
    constructor(initial, onUpdate, config = {}) {
        this.value = initial;
        this.target = initial;
        this.velocity = 0;
        this.onUpdate = onUpdate;
        this.visualDuration = config.visualDuration ?? 0.26;
        this.bounce = config.bounce ?? 0.12;
        this._raf = null;
        this._last = 0;
        this._onComplete = null;
        this._updateCoeffs();
    }

    _updateCoeffs() {
        const d = Math.max(0.08, this.visualDuration);
        const omega = (2 * Math.PI) / (d * 1.45);
        const zeta = Math.max(0.15, 1 - this.bounce);
        this._stiffness = omega * omega;
        this._damping = 2 * zeta * omega;
    }

    setConfig(config = {}) {
        if (typeof config.visualDuration === 'number') this.visualDuration = config.visualDuration;
        if (typeof config.bounce === 'number') this.bounce = config.bounce;
        this._updateCoeffs();
    }

    jump(v) {
        this.stop();
        this.value = v;
        this.target = v;
        this.velocity = 0;
        this.onUpdate(this.value, 0);
    }

    set(target, initialVel, onComplete) {
        this.target = target;
        if (typeof initialVel === 'number' && isFinite(initialVel)) {
            this.velocity = initialVel;
        }
        this._onComplete = typeof onComplete === 'function' ? onComplete : null;
        this._updateCoeffs();

        if (reducedMotionQuery.matches) {
            const cb = this._onComplete;
            this.jump(target);
            if (cb) cb();
            return;
        }
        if (this._raf) return;

        this._last = performance.now();
        const tick = (now) => {
            const dt = Math.min(0.032, Math.max(0.001, (now - this._last) / 1000));
            this._last = now;
            const h = dt * 0.5;
            for (let i = 0; i < 2; i++) {
                const force = -this._stiffness * (this.value - this.target) - this._damping * this.velocity;
                this.velocity += force * h;
                this.value += this.velocity * h;
            }
            this.onUpdate(this.value, this.velocity);
            if (Math.abs(this.value - this.target) < 0.0008 && Math.abs(this.velocity) < 0.004) {
                this.value = this.target;
                this.velocity = 0;
                this.onUpdate(this.value, 0);
                this._raf = null;
                const cb = this._onComplete;
                this._onComplete = null;
                if (cb) cb();
                return;
            }
            this._raf = requestAnimationFrame(tick);
        };
        this._raf = requestAnimationFrame(tick);
    }

    stop() {
        if (this._raf) {
            cancelAnimationFrame(this._raf);
            this._raf = null;
        }
        this._onComplete = null;
    }
}

// Unified interruptible spring controller for all .modal-overlay dialogs
const springModalStates = new WeakMap();
const openSpringModals = [];

function getSpringModalState(overlay) {
    let state = springModalStates.get(overlay);
    if (state) return state;

    const card = overlay.querySelector('.modal');
    if (card && !card.hasAttribute('tabindex')) card.setAttribute('tabindex', '-1');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');

    const spring = new JamSpring(0, (p) => {
        if (!card) return;
        const clamped = Math.max(0, p);
        const s = 0.90 + p * 0.10;
        const y = (1 - p) * 18;
        card.style.transform = `translate3d(0, ${y.toFixed(2)}px, 0) scale(${s.toFixed(4)})`;
        card.style.opacity = Math.min(1, clamped * 1.45).toFixed(3);
    }, { visualDuration: 0.24, bounce: 0.14 });

    state = {
        overlay,
        card,
        spring,
        isOpen: false,
        opener: null,
        onClose: null,
        backdropPressStarted: false
    };

    overlay.addEventListener('pointerdown', (e) => {
        state.backdropPressStarted = (e.target === overlay);
    });
    overlay.addEventListener('click', (e) => {
        if (state.backdropPressStarted && e.target === overlay) {
            closeSpringModal(overlay);
        }
        state.backdropPressStarted = false;
    });

    springModalStates.set(overlay, state);
    return state;
}

function openSpringModal(overlay, options = {}) {
    if (!overlay) return;
    const state = getSpringModalState(overlay);
    if (!state.isOpen) {
        const active = document.activeElement;
        state.opener = (active && active !== document.body && !overlay.contains(active)) ? active : null;
    }
    state.onClose = typeof options.onClose === 'function' ? options.onClose : null;
    state.isOpen = true;

    const existingIdx = openSpringModals.indexOf(overlay);
    if (existingIdx !== -1) openSpringModals.splice(existingIdx, 1);
    openSpringModals.push(overlay);

    if (overlay.style.display === 'none' || !overlay.style.display) {
        state.spring.jump(0);
        overlay.style.display = 'flex';
        void overlay.offsetHeight;
    }

    overlay.classList.add('is-open');
    state.spring.setConfig({ visualDuration: 0.24, bounce: 0.14 });
    state.spring.set(1);

    const targetFocus = options.focusEl || state.card;
    if (targetFocus && typeof targetFocus.focus === 'function') {
        requestAnimationFrame(() => {
            if (state.isOpen) {
                try { targetFocus.focus({ preventScroll: true }); } catch (_) { targetFocus.focus(); }
            }
        });
    }
}

function closeSpringModal(overlay, options = {}) {
    if (!overlay) return;
    const state = getSpringModalState(overlay);
    const wasOpen = state.isOpen;
    state.isOpen = false;

    const idx = openSpringModals.indexOf(overlay);
    if (idx !== -1) openSpringModals.splice(idx, 1);

    overlay.classList.remove('is-open');

    const onClose = state.onClose;
    state.onClose = null;
    if (wasOpen && !options.skipOnClose && typeof onClose === 'function') {
        onClose();
    }

    const opener = state.opener;
    state.opener = null;
    if (wasOpen && opener && document.contains(opener) && typeof opener.focus === 'function') {
        try { opener.focus({ preventScroll: true }); } catch (_) { opener.focus(); }
    }

    if (overlay.style.display === 'none') return;

    state.spring.setConfig({ visualDuration: 0.17, bounce: 0 });
    state.spring.set(0, undefined, () => {
        if (!state.isOpen) {
            overlay.style.display = 'none';
        }
    });
}

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        if (openSpringModals.length > 0) {
            const topModal = openSpringModals[openSpringModals.length - 1];
            if (topModal) {
                e.preventDefault();
                closeSpringModal(topModal);
                return;
            }
        }
        if (typeof ctxMenuOpen !== 'undefined' && ctxMenuOpen) {
            e.preventDefault();
            closeCtxMenu();
        }
    }
});

function getHomeCollectionItems() {
    const items = [];
    const wishlist = playlists.find(p => p.id === 'smart:wishlist') || SMART_PLAYLISTS.find(p => p.id === 'smart:wishlist');
    const favorites = playlists.find(p => p.id === 'smart:favorites') || SMART_PLAYLISTS.find(p => p.id === 'smart:favorites');
    if (wishlist) items.push(wishlist);
    if (favorites) items.push(favorites);
    const customPlaylists = playlists.filter(p => p && p.id && !p.id.startsWith('smart:'));
    items.push(...customPlaylists);
    return items;
}

function buildHomeCollectionCard() {
    const card = document.createElement('div');
    card.className = 'suggested-card collection-pager-card';
    card.id = 'home-collection-pager-card';
    card.dataset.mixId = 'collection';

    const slidesWrap = document.createElement('div');
    slidesWrap.className = 'collection-pager-slides';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'suggested-nav-btn prev';
    prevBtn.setAttribute('aria-label', 'Previous collection');
    prevBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>';

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'suggested-nav-btn next';
    nextBtn.setAttribute('aria-label', 'Next collection');
    nextBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>';

    const dotsWrap = document.createElement('div');
    dotsWrap.className = 'collection-dots collection-dots-overlay';

    card.append(slidesWrap, prevBtn, nextBtn, dotsWrap);

    let list = [];
    let slideNodes = [];
    let dotNodes = [];
    let activeIdx = 0;

    const persistActive = () => {
        const pl = list[activeIdx];
        if (pl && pl.id) {
            localStorage.setItem('jam_home_collection_card_id', String(pl.id));
        }
    };

    const renderFrame = (pos) => {
        const count = slideNodes.length;
        if (!count) return;
        for (let i = 0; i < count; i++) {
            const rel = i - pos;
            const absRel = Math.abs(rel);
            const node = slideNodes[i];
            if (absRel > 1.35) {
                node.slide.style.visibility = 'hidden';
                continue;
            }
            node.slide.style.visibility = 'visible';
            const scale = Math.max(0.88, 1 - absRel * 0.09);
            const opacity = Math.max(0, 1 - absRel * 0.65);
            node.slide.style.transform = `translate3d(${(rel * 103).toFixed(2)}%, 0, 0) scale(${scale.toFixed(4)})`;
            node.slide.style.opacity = opacity.toFixed(3);
            node.slide.style.zIndex = String(10 - Math.round(absRel * 4));
            if (node.icon) {
                node.icon.style.transform = `translate3d(${(rel * 18).toFixed(1)}px, 0, 0)`;
            }
        }

        const dotCount = dotNodes.length;
        for (let j = 0; j < dotCount; j++) {
            const dn = dotNodes[j];
            const dist = Math.abs(dn.index - pos);
            const closeness = Math.max(0, 1 - dist);
            dn.el.style.width = `${(5 + closeness * 8).toFixed(1)}px`;
            dn.el.style.backgroundColor = `rgba(255, 255, 255, ${(0.34 + closeness * 0.66).toFixed(2)})`;
        }
    };

    const deckOffset = new JamSpring(0, renderFrame, { visualDuration: 0.26, bounce: 0.12 });

    const rebuildDots = (centerIdx) => {
        dotsWrap.innerHTML = '';
        dotNodes = [];
        if (list.length <= 1) {
            card.style.setProperty('--dots-reserve', '12px');
            return;
        }
        const maxDots = 5;
        let start = 0;
        let end = list.length;
        if (list.length > maxDots) {
            start = Math.max(0, Math.min(centerIdx - 2, list.length - maxDots));
            end = start + maxDots;
        }
        for (let i = start; i < end; i++) {
            const dot = document.createElement('button');
            dot.type = 'button';
            dot.className = 'collection-dot';
            dot.setAttribute('aria-label', list[i].name || `Slide ${i + 1}`);
            dot.onclick = (e) => {
                e.stopPropagation();
                goToSlide(i);
            };
            dotsWrap.appendChild(dot);
            dotNodes.push({ index: i, el: dot });
        }
        const dotsWidth = 13 + Math.max(0, dotNodes.length - 1) * 8;
        card.style.setProperty('--dots-reserve', `${10 + dotsWidth + 8}px`);
    };

    const goToSlide = (nextIdx, initialVel) => {
        if (!list.length) return;
        activeIdx = Math.max(0, Math.min(list.length - 1, nextIdx));
        persistActive();
        if (list.length > 5) rebuildDots(activeIdx);
        deckOffset.set(activeIdx, initialVel);
    };

    const rebuildSlides = () => {
        list = getHomeCollectionItems();
        if (!list.length) return;
        const savedId = localStorage.getItem('jam_home_collection_card_id') || '';
        const foundIdx = list.findIndex(p => String(p.id) === String(savedId));
        if (foundIdx >= 0) activeIdx = foundIdx;
        else if (activeIdx >= list.length) activeIdx = 0;

        slidesWrap.innerHTML = '';
        slideNodes = [];
        const wishCount = getWishlistCount();

        for (let i = 0; i < list.length; i++) {
            const pl = list[i];
            const slide = document.createElement('div');
            slide.className = 'collection-pager-slide';

            const bgWrap = document.createElement('div');
            bgWrap.className = 'collection-pager-bg';

            let iconSvg = '<svg width="46" height="46" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>';
            if (pl.id === 'smart:wishlist') {
                iconSvg = '<svg width="46" height="46" viewBox="0 0 24 24" fill="currentColor"><path d="M17 3H7c-1.1 0-1.99.9-1.99 2L5 21l7-3 7 3V5c0-1.1-.9-2-2-2z"/></svg>';
            } else if (pl.id === 'smart:favorites') {
                iconSvg = '<svg width="46" height="46" viewBox="0 0 24 24" fill="currentColor"><path d="m5.825 21l1.625-7.025L2 9.25l7.2-.625L12 2l2.8 6.625l7.2.625l-5.45 4.725L18.175 21L12 17.275z"/></svg>';
            }

            const iconEl = document.createElement('div');
            iconEl.className = 'collection-pager-icon';
            iconEl.innerHTML = iconSvg;
            bgWrap.appendChild(iconEl);

            if (!pl.id.startsWith('smart:') && pl.image) {
                const img = document.createElement('img');
                img.src = pl.image;
                img.alt = '';
                img.draggable = false;
                img.onerror = () => { img.style.display = 'none'; };
                bgWrap.appendChild(img);
            }

            const gradOverlay = document.createElement('div');
            gradOverlay.className = 'collection-pager-gradient';

            slide.append(bgWrap, gradOverlay);

            if (pl.id === 'smart:wishlist' && wishCount > 0) {
                const badge = document.createElement('div');
                badge.className = 'collection-wishlist-badge';
                badge.textContent = wishCount > 99 ? '99+' : String(wishCount);
                slide.appendChild(badge);
            }

            const titleEl = document.createElement('div');
            titleEl.className = 'collection-pager-title collection-slide-title';
            titleEl.textContent = pl.name || 'Playlist';
            slide.appendChild(titleEl);

            slidesWrap.appendChild(slide);
            slideNodes.push({ slide, icon: iconEl });
        }

        const hasMultiple = list.length > 1;
        prevBtn.classList.toggle('hidden', !hasMultiple);
        nextBtn.classList.toggle('hidden', !hasMultiple);
        rebuildDots(activeIdx);
        persistActive();
        deckOffset.jump(activeIdx);
    };

    const stepSlide = (delta) => {
        if (list.length <= 1) return;
        const nextIdx = (activeIdx + delta + list.length) % list.length;
        goToSlide(nextIdx);
    };

    prevBtn.onclick = (e) => { e.stopPropagation(); stepSlide(-1); };
    nextBtn.onclick = (e) => { e.stopPropagation(); stepSlide(1); };

    // Interruptible continuous drag + velocity-projected spring snap (desktop mouse & touch)
    let pointerDown = false;
    let dragging = false;
    let dragPointerId = null;
    let startX = 0;
    let startY = 0;
    let startPos = 0;
    let lastX = 0;
    let lastT = 0;
    let dragVel = 0;
    let suppressClickUntil = 0;

    card.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (e.target.closest('button')) return;
        if (list.length <= 1) return;
        pointerDown = true;
        dragging = false;
        dragPointerId = e.pointerId;
        startX = e.clientX;
        startY = e.clientY;
        lastX = e.clientX;
        lastT = performance.now();
        startPos = deckOffset.value;
        dragVel = 0;
    });

    card.addEventListener('pointermove', (e) => {
        if (!pointerDown || e.pointerId !== dragPointerId) return;
        const rawDx = e.clientX - startX;
        const rawDy = e.clientY - startY;
        if (!dragging) {
            if (Math.abs(rawDy) > 10 && Math.abs(rawDy) > Math.abs(rawDx)) {
                pointerDown = false;
                return;
            }
            if (Math.abs(rawDx) > 7) {
                dragging = true;
                deckOffset.stop();
                card.classList.add('is-dragging');
                if (typeof card._resetHoverScale === 'function') card._resetHoverScale();
                try { card.setPointerCapture(e.pointerId); } catch (_) { }
            } else {
                return;
            }
        }

        const w = card.clientWidth || 180;
        let nextPos = startPos + (startX - e.clientX) / w;
        const maxIdx = list.length - 1;
        if (nextPos < 0) nextPos *= 0.28;
        else if (nextPos > maxIdx) nextPos = maxIdx + (nextPos - maxIdx) * 0.28;

        const now = performance.now();
        const dt = Math.max(1, now - lastT) / 1000;
        dragVel = ((lastX - e.clientX) / w) / dt;
        lastX = e.clientX;
        lastT = now;

        deckOffset.value = nextPos;
        renderFrame(nextPos);
    });

    const endDrag = (e) => {
        if (!pointerDown || (dragPointerId !== null && e.pointerId !== dragPointerId)) return;
        const wasDragging = dragging;
        pointerDown = false;
        dragging = false;
        card.classList.remove('is-dragging');
        if (wasDragging) {
            try { card.releasePointerCapture(e.pointerId); } catch (_) { }
            suppressClickUntil = Date.now() + 260;
            const projected = deckOffset.value + dragVel * 0.12;
            const snapIdx = Math.max(0, Math.min(list.length - 1, Math.round(projected)));
            goToSlide(snapIdx, dragVel);
        }
        dragPointerId = null;
    };

    card.addEventListener('pointerup', endDrag);
    card.addEventListener('pointercancel', endDrag);

    bindTapActivation(card, () => {
        if (Date.now() < suppressClickUntil) return;
        const pl = list[activeIdx];
        if (pl) openPlaylistDetail(pl);
    });

    card._refreshCollectionSlide = rebuildSlides;
    rebuildSlides();
    return card;
}

function refreshHomeCollectionCard() {
    const existing = document.getElementById('home-collection-pager-card');
    if (existing && typeof existing._refreshCollectionSlide === 'function') {
        existing._refreshCollectionSlide();
    }
}

function renderArtistCards() {
    const artistsContainer = document.getElementById('artists-container');
    if (!artistsContainer) return;
    artistsContainer.innerHTML = '';

    const artists = new Map();
    filtered.forEach(t => {
        if (t.artist) {
            if (!artists.has(t.artist)) artists.set(t.artist, { count: 0, artwork: null });
            artists.get(t.artist).count++;
            if (!artists.get(t.artist).artwork && t.id) artists.get(t.artist).artwork = t.id;
        }
    });

    const fragA = document.createDocumentFragment();
    Array.from(artists.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .forEach(([artist, data]) => {
            const card = document.createElement('div');
            card.className = 'artist-card';
            if (data.artwork) card.dataset.artworkId = data.artwork;

            const artistImg = document.createElement('img');
            artistImg.className = 'artist-portrait';
            artistImg.dataset.artistName = artist;
            artistImg.alt = '';
            artistImg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:0;visibility:hidden;';
            artistImg.onerror = () => { artistImg.style.visibility = 'hidden'; };

            const overlay = document.createElement('div');
            overlay.style.cssText = 'position:absolute;inset:0;z-index:1';
            const label = document.createElement('span');
            label.textContent = artist;
            card.append(artistImg, overlay, label);
            card.onclick = () => openArtistDetail(artist);
            fragA.appendChild(card);
            if (data.artwork) _coverObserver.observe(card);
            _artistImgObserver.observe(artistImg);
        });
    artistsContainer.appendChild(fragA);
}

function renderAlbumCards() {
    const albumsContainer = document.getElementById('albums-container');
    if (!albumsContainer) return;
    albumsContainer.innerHTML = '';

    const albums = new Map();
    filtered.forEach(t => {
        if (t.album) {
            if (!albums.has(t.album)) albums.set(t.album, { count: 0, artist: t.artist, artwork: null });
            albums.get(t.album).count++;
            if (!albums.get(t.album).artwork && t.id) albums.get(t.album).artwork = t.id;
        }
    });

    const fragB = document.createDocumentFragment();
    Array.from(albums.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .forEach(([album, data]) => {
            const card = document.createElement('div');
            card.className = 'album-card';
            card.dataset.albumName = album;
            if (data.artwork) card.dataset.artworkId = data.artwork;
            const overlay = document.createElement('div');
            const label = document.createElement('span');
            label.textContent = album;
            card.append(overlay, label);
            card.onclick = () => openAlbumDetail(album, card);
            fragB.appendChild(card);
            if (data.artwork) _coverObserver.observe(card);
        });
    albumsContainer.appendChild(fragB);
}

const sortModes = ['title', 'artist', 'album'];
const sortSVGs = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><path d="M0 0h24v24H0z" fill="none" /><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 20V10m0 10l-3-3m3 3l3-3m5-13v10m0-10l3 3m-3-3l-3 3" /></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><path fill="currentColor" d="M15.725 19.275Q15 18.55 15 17.5t.725-1.775T17.5 15q.2 0 .45.038t.55.162V10H22v2h-2v5.5q0 1.05-.725 1.775T17.5 20t-1.775-.725m-7.55-8.45Q7 9.65 7 8t1.175-2.825T11 4t2.825 1.175T15 8t-1.175 2.825T11 12t-2.825-1.175M3 20v-2.8q0-.875.438-1.575T4.6 14.55q1.55-.775 3.15-1.162T11 13q1.05 0 2.088.163t2.087.487q-1.65 1-2.05 2.863t.65 3.487z"/></svg>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><g fill="none"><path d="m12.593 23.258l-.011.002l-.071.035l-.02.004l-.014-.004l-.071-.035q-.016-.005-.024.005l-.004.01l-.017.428l.005.02l.01.013l.104.074l.015.004l.012-.004l.104-.074l.012-.016l.004-.017l-.017-.427q-.004-.016-.017-.018m.265-.113l-.013.002l-.185.093l-.01.01l-.003.011l.018.43l.005.012l.008.007l.201.093q.019.005.029-.008l.004-.014l-.034-.614q-.005-.018-.02-.022m-.715.002a.02.02 0 0 0-.027.006l-.006.014l-.034.614q.001.018.017.024l.015-.002l.201-.093l.01-.008l.004-.011l.017-.43l-.003-.012l-.01-.01z"/><path fill="currentColor" d="M12 2c5.523 0 10 4.477 10 10s-4.477 10-10 10S2 17.523 2 12S6.477 2 12 2m0 8a2 2 0 1 0 0 4a2 2 0 0 0 0-4m-.56-3.493a1 1 0 0 0-1.276-.61a7.02 7.02 0 0 0-3.73 3.1A1 1 0 0 0 8.166 10a5.02 5.02 0 0 1 2.665-2.216a1 1 0 0 0 .61-1.276Z"/></g></svg>`
];
let sortModeIdx = 0;
let currentDetailView = null;
let detailViewHistory = [];

let viewScrolls = {};
let lastViewState = 'tab:library:sort:title';

function getViewState() {
    if (currentDetailView) {
        if (currentDetailView.type === 'playlist') return `detail:playlist:${currentPlaylist?.id || currentDetailView.name}`;
        return `detail:${currentDetailView.type}:${currentDetailView.name}`;
    }
    const activeTab = document.querySelector('.sidebar-item.active')?.dataset.tab
        || document.querySelector('.dock-item.active')?.dataset.tab
        || 'library';
    if (activeTab === 'catalog') return `tab:catalog:${catalogMode}`;
    if (activeTab === 'library') return `tab:library`;
    return `tab:${activeTab}`;
}

function saveScroll() {
    if (searchEl?.value) return;
    const main = document.getElementById('main');
    viewScrolls[lastViewState] = main ? main.scrollTop : window.scrollY;
}

function restoreScroll() {
    const newState = getViewState();
    lastViewState = newState;
    if (searchEl?.value) return;
    const targetY = viewScrolls[newState] || 0;
    const applyScroll = () => {
        const main = document.getElementById('main');
        if (main) main.scrollTop = targetY;
        else window.scrollTo(0, targetY);
    };
    applyScroll();
    requestAnimationFrame(() => {
        if (lastViewState !== newState) return;
        const main = document.getElementById('main');
        const curY = main ? main.scrollTop : window.scrollY;
        if (Math.abs(curY - targetY) > 1) applyScroll();
    });
}

let activeAlbumMorph = null;
let pendingAlbumMorph = null;
let pendingDetailRowEntrance = false;
let pendingPlaylistRowEntrance = null;

function animateDetailRowsEntrance(rows) {
    if (!rows || !rows.length || reducedMotionQuery.matches) return;
    const targets = rows.slice(0, 12);
    for (let k = 0; k < targets.length; k++) {
        targets[k].classList.add('album-morph-track');
        targets[k].style.setProperty('--morph-delay', `${Math.min(35 + k * 24, 260)}ms`);
    }
    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            for (let k = 0; k < targets.length; k++) {
                targets[k].classList.add('album-morph-revealed');
            }
        });
    });
    setTimeout(() => {
        for (let k = 0; k < targets.length; k++) {
            targets[k].classList.remove('album-morph-track', 'album-morph-revealed');
            targets[k].style.removeProperty('--morph-delay');
        }
    }, 620);
}

function cancelActiveAlbumMorph() {
    if (!activeAlbumMorph) return;
    const m = activeAlbumMorph;
    activeAlbumMorph = null;
    clearTimeout(m.fallbackTimer);
    if (m.onScroll && m.scrollEl) {
        m.scrollEl.removeEventListener('scroll', m.onScroll);
    }
    if (m.spring) m.spring.stop();
    if (m.hiddenEl) m.hiddenEl.style.visibility = '';
    if (m.ghost) m.ghost.remove();
}

function parseBorderRadiusPx(el) {
    if (!el) return 8;
    const val = parseFloat(getComputedStyle(el).borderRadius);
    return isFinite(val) ? val : 8;
}

function isElementVisibleInViewport(el) {
    if (!el || !el.isConnected) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return null;
    const main = document.getElementById('main');
    const bounds = main ? main.getBoundingClientRect() : { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth };
    const topBound = Math.max(0, bounds.top);
    const bottomBound = Math.min(window.innerHeight, bounds.bottom);
    const leftBound = Math.max(0, bounds.left);
    const rightBound = Math.min(window.innerWidth, bounds.right);
    if (rect.bottom <= topBound + 8 || rect.top >= bottomBound - 8) return null;
    if (rect.right <= leftBound + 8 || rect.left >= rightBound - 8) return null;
    return rect;
}

function extractAlbumMorphImage(el, artworkId) {
    if (el) {
        const img = el.querySelector('img');
        if (img && (img.currentSrc || img.src)) return img.currentSrc || img.src;
        const bg = el.style.backgroundImage || getComputedStyle(el).backgroundImage || '';
        const match = bg.match(/url\(["']?([^"')]+)["']?\)/);
        if (match && match[1] && match[1] !== 'none') return match[1];
    }
    if (artworkId) {
        const cached = coverCacheGet(artworkId);
        if (cached) return cached;
    }
    return '';
}

function runAlbumMorphGhost({ firstRect, lastRect, imgSrc, artworkId, fromRadius, toRadius, targetEl, springConfig }) {
    cancelActiveAlbumMorph();
    if (reducedMotionQuery.matches || !firstRect || !lastRect || !targetEl) return;
    if (lastRect.width < 10 || lastRect.height < 10) return;

    const ghost = document.createElement('div');
    ghost.className = 'album-morph-ghost';
    ghost.style.left = `${lastRect.left}px`;
    ghost.style.top = `${lastRect.top}px`;
    ghost.style.width = `${lastRect.width}px`;
    ghost.style.height = `${lastRect.height}px`;

    const img = document.createElement('img');
    img.alt = '';
    if (imgSrc) {
        img.src = imgSrc;
    } else if (artworkId) {
        loadCover(artworkId, img);
    }
    ghost.appendChild(img);
    document.body.appendChild(ghost);

    targetEl.style.visibility = 'hidden';

    const dx = firstRect.left - lastRect.left;
    const dy = firstRect.top - lastRect.top;
    const sx = firstRect.width / lastRect.width;
    const sy = firstRect.height / lastRect.height;

    const updateGhost = (p) => {
        const curX = dx * (1 - p);
        const curY = dy * (1 - p);
        const curSx = Math.max(0.05, sx + (1 - sx) * p);
        const curSy = Math.max(0.05, sy + (1 - sy) * p);
        const visualR = Math.max(0, fromRadius + (toRadius - fromRadius) * p);
        ghost.style.transform = `translate3d(${curX.toFixed(2)}px, ${curY.toFixed(2)}px, 0) scale(${curSx.toFixed(4)}, ${curSy.toFixed(4)})`;
        ghost.style.borderRadius = `${(visualR / curSx).toFixed(1)}px / ${(visualR / curSy).toFixed(1)}px`;
    };

    const spring = new JamSpring(0, updateGhost, springConfig || { visualDuration: 0.28, bounce: 0.06 });
    updateGhost(0);

    const scrollEl = document.getElementById('main');
    const initialScrollTop = scrollEl ? scrollEl.scrollTop : 0;
    const morphObj = {
        ghost,
        hiddenEl: targetEl,
        spring,
        scrollEl,
        onScroll: null,
        fallbackTimer: null
    };
    activeAlbumMorph = morphObj;

    const finish = () => {
        if (activeAlbumMorph !== morphObj) return;
        cancelActiveAlbumMorph();
    };
    if (scrollEl) {
        morphObj.onScroll = () => {
            if (Math.abs(scrollEl.scrollTop - initialScrollTop) > 2) finish();
        };
        scrollEl.addEventListener('scroll', morphObj.onScroll, { passive: true });
    }
    morphObj.fallbackTimer = setTimeout(finish, 750);
    spring.set(1, undefined, finish);
}

function tryReverseAlbumMorph(reverseData) {
    if (!reverseData || reducedMotionQuery.matches) return false;
    const cards = document.querySelectorAll('.album-card');
    let targetCard = null;
    let targetRect = null;
    for (let i = 0; i < cards.length; i++) {
        const c = cards[i];
        if (c.dataset.albumName !== reverseData.album) continue;
        const rect = isElementVisibleInViewport(c);
        if (rect) {
            targetCard = c;
            targetRect = rect;
            break;
        }
    }
    if (!targetCard || !targetRect) return false;
    runAlbumMorphGhost({
        firstRect: reverseData.rect,
        lastRect: targetRect,
        imgSrc: reverseData.imgSrc || extractAlbumMorphImage(targetCard, targetCard.dataset.artworkId),
        artworkId: targetCard.dataset.artworkId || reverseData.artworkId || '',
        fromRadius: reverseData.borderRadius,
        toRadius: parseBorderRadiusPx(targetCard),
        targetEl: targetCard,
        springConfig: { visualDuration: 0.26, bounce: 0.04 }
    });
    return true;
}

function openDetail(type, name, isGoingBack = false, opts = {}) {
    cancelActiveAlbumMorph();
    if (!isGoingBack && (type === 'artist' || type === 'album')) {
        const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
        if (plugin && typeof plugin.openNativeDetail === 'function') {
            plugin.openNativeDetail({ type, name });
            return;
        }
    }
    if (type === 'playlist') {
        const pl = (typeof name === 'object' && name)
            ? name
            : (playlists.find(p => p.id === name || p.name === name) || SMART_PLAYLISTS.find(p => p.id === name || p.name === name));
        if (pl) {
            openPlaylistDetail(pl, isGoingBack);
            return;
        }
    }
    if (!isGoingBack && currentDetailView && currentDetailView.type === type && currentDetailView.name === name) {
        const main = document.getElementById('main');
        if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
        return;
    }
    saveScroll();
    if (!isGoingBack && !currentDetailView) {
        detailReturnTab = getActiveTopTab();
    }
    if (!isGoingBack && currentDetailView) {
        if (currentDetailView.type === 'playlist') {
            detailViewHistory.push({
                type: 'playlist',
                id: currentPlaylist?.id || currentDetailView.id || '',
                name: currentDetailView.name,
                playlist: currentPlaylist || currentDetailView.playlist || null
            });
        } else {
            detailViewHistory.push({ type: currentDetailView.type, name: currentDetailView.name });
        }
    }

    clearPlaylistDetailView();
    currentDetailView = { type, name };
    document.body.classList.add('detail-view');
    document.body.classList.toggle('album-detail-view', type === 'album');

    const viewLibrary = document.getElementById('view-library');
    const viewCatalog = document.getElementById('view-catalog');
    const viewPlaylists = document.getElementById('view-playlists');
    const libraryCards = document.getElementById('library-cards');
    const suggestedSection = document.getElementById('suggested-section');
    const headerTitle = document.getElementById('header-title');

    if (viewLibrary) viewLibrary.classList.add('active');
    if (viewCatalog) viewCatalog.classList.remove('active');
    if (viewPlaylists) viewPlaylists.classList.remove('active');
    if (suggestedSection) suggestedSection.style.display = 'none';
    if (libraryCards) libraryCards.classList.remove('show');
    if (trackList) trackList.style.display = 'block';
    if (headerTitle) headerTitle.textContent = '';

    const artistsSection = document.getElementById('artists-section');
    const albumsSection = document.getElementById('albums-section');
    if (artistsSection) artistsSection.style.display = 'none';
    if (albumsSection) albumsSection.style.display = 'none';

    clearSearchInputs(true);
    if (type === 'artist') {
        const escapedName = name.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
        const artistRegex = new RegExp('(?<!\\w)' + escapedName + '(?!\\w)', 'i');
        filtered = tracks.filter(t =>
            ((t.artist && artistRegex.test(t.artist)) ||
                (t.title && artistRegex.test(t.title))) &&
            !(name.toLowerCase() === 'future' && t.title && t.title.toLowerCase().includes('future nostalgia'))
        );
        const featured = [];
        const main = [];
        filtered.forEach(t => {
            if (t.artist && t.artist.toLowerCase() !== name.toLowerCase()) {
                featured.push(t);
            } else {
                main.push(t);
            }
        });
        main.sort((a, b) => {
            const albumA = (a.album || '').toLowerCase();
            const albumB = (b.album || '').toLowerCase();
            if (albumA !== albumB) {
                return albumA.localeCompare(albumB);
            }
            return (a.title || '').toLowerCase().localeCompare((b.title || '').toLowerCase());
        });
        filtered = [...featured, ...main];
    } else {
        filtered = tracks.filter(t => t[type] === name);
    }
    detailViewTracks = [...filtered];
    const morphData = (type === 'album' && !isGoingBack && pendingAlbumMorph && pendingAlbumMorph.album === name)
        ? pendingAlbumMorph
        : null;
    pendingDetailRowEntrance = !reducedMotionQuery.matches;
    renderList();
    pendingDetailRowEntrance = false;
    restoreScroll();
    pendingAlbumMorph = null;
    let didForwardMorph = false;
    if (morphData && !reducedMotionQuery.matches) {
        const main = document.getElementById('main');
        if (main) main.scrollTop = 0;
        const coverEl = trackList ? trackList.querySelector('#playlist-detail-cover') : null;
        const lastRect = isElementVisibleInViewport(coverEl);
        if (coverEl && lastRect) {
            didForwardMorph = true;
            runAlbumMorphGhost({
                firstRect: morphData.rect,
                lastRect,
                imgSrc: morphData.imgSrc || extractAlbumMorphImage(coverEl, morphData.artworkId),
                artworkId: morphData.artworkId,
                fromRadius: morphData.borderRadius,
                toRadius: parseBorderRadiusPx(coverEl),
                targetEl: coverEl,
                springConfig: { visualDuration: 0.28, bounce: 0.06 }
            });
        }
    }
    if (!opts.suppressViewTransition && !didForwardMorph) {
        animateViewTransition(trackList || document.getElementById('view-library'), isGoingBack ? 'back' : 'detail-in');
    }
    notifyNativeDetailView(true, name, type);
}

function openArtistDetail(artist) { pendingAlbumMorph = null; openDetail('artist', artist); }
function openAlbumDetail(album, sourceEl = null) {
    pendingAlbumMorph = null;
    if (sourceEl && !reducedMotionQuery.matches) {
        let rect = null;
        if (activeAlbumMorph && activeAlbumMorph.hiddenEl === sourceEl && activeAlbumMorph.ghost) {
            rect = activeAlbumMorph.ghost.getBoundingClientRect();
        }
        cancelActiveAlbumMorph();
        if (!rect || rect.width < 10 || rect.height < 10) {
            rect = isElementVisibleInViewport(sourceEl);
        }
        if (rect) {
            const artworkId = sourceEl.dataset.artworkId || '';
            viewScrolls[`detail:album:${album}`] = 0;
            pendingAlbumMorph = {
                album,
                rect,
                artworkId,
                imgSrc: extractAlbumMorphImage(sourceEl, artworkId),
                borderRadius: parseBorderRadiusPx(sourceEl)
            };
        }
    }
    openDetail('album', album);
}

function closeDetailView(force = false, opts = {}) {
    cancelActiveAlbumMorph();
    pendingAlbumMorph = null;

    let reverseMorph = null;
    if (!force && currentDetailView && currentDetailView.type === 'album' && !reducedMotionQuery.matches) {
        const coverEl = trackList ? trackList.querySelector('#playlist-detail-cover') : null;
        const coverRect = isElementVisibleInViewport(coverEl);
        if (coverEl && coverRect) {
            const coverImg = coverEl.querySelector('#detail-album-cover-img');
            const firstTrack = detailViewTracks && detailViewTracks[0];
            reverseMorph = {
                album: currentDetailView.name,
                rect: coverRect,
                borderRadius: parseBorderRadiusPx(coverEl),
                artworkId: firstTrack?.id || '',
                imgSrc: (coverImg && (coverImg.currentSrc || coverImg.src)) || (firstTrack?.id ? coverCacheGet(firstTrack.id) : '') || ''
            };
        }
    }

    saveScroll();
    if (force) {
        detailViewHistory = [];
    }
    if (!force && detailViewHistory.length > 0) {
        const prev = detailViewHistory.pop();
        if (prev.type === 'playlist') {
            const pl = (prev.id && (playlists.find(p => p.id === prev.id) || SMART_PLAYLISTS.find(p => p.id === prev.id)))
                || prev.playlist
                || playlists.find(p => p.name === prev.name)
                || SMART_PLAYLISTS.find(p => p.name === prev.name);
            if (pl) {
                openPlaylistDetail(pl, true);
                return;
            }
        } else {
            openDetail(prev.type, prev.name, true, { suppressViewTransition: !!reverseMorph });
            if (reverseMorph) {
                const didReverse = tryReverseAlbumMorph(reverseMorph);
                animateViewTransition(trackList || document.getElementById('view-library'), didReverse ? 'fade' : 'back');
            }
            return;
        }
    }

    clearPlaylistDetailView();
    clearTrackListView();
    currentDetailView = null;
    clearDetailAdaptiveBackground();
    document.body.classList.remove('detail-view');
    document.body.classList.remove('album-detail-view');

    const headerTitle = document.getElementById('header-title');
    if (headerTitle) headerTitle.textContent = 'Jam!';
    const sortBtn = document.getElementById('sort-btn');
    if (sortBtn) sortBtn.style.display = 'none';

    if (!opts.keepSearch) {
        clearSearchInputs(true);
    }

    const suggestedSection = document.getElementById('suggested-section');
    if (suggestedSection) suggestedSection.style.display = 'block';
    filtered = [...tracks];

    if (!force) {
        activateTabUI(detailReturnTab);
        if (detailReturnTab === 'library') {
            sort();
        } else if (detailReturnTab === 'catalog') {
            renderCatalogView();
        }
        restoreScroll();
        const didReverse = reverseMorph ? tryReverseAlbumMorph(reverseMorph) : false;
        animateViewTransition(getActiveViewElement(), didReverse ? 'fade' : 'back');
    }
    notifyNativeDetailView(false);
}

function cycleSort() {
    saveScroll();
    sortModeIdx = (sortModeIdx + 1) % 3;
    sortMode = sortModes[sortModeIdx];
    if (sortBtn) sortBtn.innerHTML = sortSVGs[sortModeIdx];
    if (sortMode === 'title') filtered = [...tracks];
    sort();
    updateSidebarSortLabel();
    restoreScroll();
}

if (sortBtn) { sortBtn.onclick = cycleSort; sortBtn.innerHTML = sortSVGs[sortModeIdx]; }

let currentTheme = localStorage.getItem('music_theme') || 'default';
const themeClasses = ['ember-theme', 'glacier-theme', 'void-theme', 'blind-theme', 'rosecore-theme', 'abyss-theme', 'aurielle-theme'];
function applyTheme() {
    document.documentElement.classList.remove(...themeClasses);
    document.body.classList.remove(...themeClasses);
    if (currentTheme !== 'default' && themeClasses.includes(currentTheme)) {
        document.documentElement.classList.add(currentTheme);
        document.body.classList.add(currentTheme);
    }
    updateStatusBar();
    document.querySelectorAll('.theme-option').forEach(option => {
        option.classList.toggle('active', option.dataset.theme === currentTheme);
    });
    document.querySelectorAll('.sidebar-theme-option').forEach(o => {
        o.classList.toggle('active', o.dataset.theme === currentTheme);
    });

    const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
    if (plugin && typeof plugin.setTheme === 'function') {
        plugin.setTheme({ theme: currentTheme });
    }
}

function updateStatusBar(overrideColor) {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    if (overrideColor) { meta.setAttribute('content', overrideColor); return; }
    const themeColors = {
        'default': '#0d0d0f',
        'ember-theme': '#0e0c0b',
        'glacier-theme': '#0a0e10',
        'void-theme': '#080c09',
        'blind-theme': '#000000',
        'rosecore-theme': '#0f0d0e',
        'abyss-theme': '#0d0d0f',
        'aurielle-theme': '#f8f9fa'
    };
    meta.setAttribute('content', themeColors[currentTheme] || '#0d0d0f');
}

function showThemeMenu() {
    if (!themeMenu) return;
    hideSettingsMenu();
    themeMenu.style.left = '';
    themeMenu.style.top = '';
    themeMenu.classList.add('open');
    document.body.classList.add('theme-menu-open');
}

function hideThemeMenu() {
    if (themeMenu) themeMenu.classList.remove('open');
    document.body.classList.remove('theme-menu-open');
    if (menuBackdrop) menuBackdrop.style.display = '';
}

function toggleThemeMenu() {
    if (!themeMenu) return;
    if (themeMenu.classList.contains('open')) {
        hideThemeMenu();
    } else {
        showThemeMenu();
    }
}

let currentQuality = localStorage.getItem('jam_bitrate') || 'original';
function streamSuffixFor(t) {
    return /^\d+$/.test(currentQuality) ? 'mp3' : ((t && t.suffix) || 'flac');
}
function applyQuality() {
    document.querySelectorAll('.quality-option').forEach(option => {
        option.classList.toggle('active', option.dataset.quality === currentQuality);
    });
    const qualitySub = document.getElementById('audio-quality-subtitle');
    if (qualitySub) {
        qualitySub.textContent = currentQuality === '320'
            ? 'Reduced data usage'
            : 'Lossless original audio';
    }
    const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
    if (plugin && typeof plugin.setQuality === 'function') {
        plugin.setQuality({ quality: currentQuality });
    }
    if (audio?.src && qIdx >= 0) {
        preloadNextTrack();
    }
}

function showSettingsMenu() {
    if (!settingsMenu) return;
    hideThemeMenu();
    settingsMenu.classList.add('open');
}

function hideSettingsMenu() {
    if (settingsMenu) settingsMenu.classList.remove('open');
}

if (themeToggle) {
    themeToggle.onclick = (e) => {
        e.stopPropagation();
        if (themeMenu.classList.contains('open')) hideThemeMenu();
        else showThemeMenu();
    };
}

if (themeMenu) {
    document.querySelectorAll('.theme-option').forEach(option => {
        option.onclick = () => {
            triggerHaptic('SUCCESS');
            currentTheme = option.dataset.theme;
            localStorage.setItem('music_theme', currentTheme);
            applyTheme();
            hideThemeMenu();
        };
    });
}

if (settingsToggle) {
    settingsToggle.onclick = (e) => {
        e.stopPropagation();
        triggerHaptic('IMPACT_LIGHT');
        openAudioSettingsModal();
    };
}

document.querySelectorAll('.quality-option').forEach(option => {
    option.onclick = () => {
        triggerHaptic('SUCCESS');
        currentQuality = option.dataset.quality;
        localStorage.setItem('jam_bitrate', currentQuality);
        applyQuality();
    };
});

document.addEventListener('click', (e) => {
    if (themeMenu?.classList.contains('open') && !themeMenu.contains(e.target) && !themeToggle.contains(e.target)) {
        hideThemeMenu();
    }
    if (settingsMenu?.classList.contains('open') && !settingsMenu.contains(e.target) && !settingsToggle.contains(e.target)) {
        hideSettingsMenu();
    }
});

applyTheme();
applyQuality();

const sidebarSortItem = document.getElementById('sidebar-sort-item');
const sidebarSortLabel = document.getElementById('sidebar-sort-label');
const sidebarSortTrack = document.getElementById('sidebar-sort-marquee-track');
const sortMarqueeLabels = ['Sort', 'Artist', 'Album'];

function updateSidebarSortLabel() {
    const label = sortMarqueeLabels[sortModeIdx];
    if (sidebarSortLabel) sidebarSortLabel.textContent = label;
    if (sidebarSortTrack) {
        const repeated = Array(12).fill(label).join(' \u00A0·\u00A0 ') + ' \u00A0·\u00A0 ';
        sidebarSortTrack.textContent = repeated;
    }
}

if (sidebarSortItem) sidebarSortItem.onclick = cycleSort;
updateSidebarSortLabel();

const sidebarThemeItem = document.getElementById('sidebar-theme-item');
const sidebarThemeDropdown = document.getElementById('sidebar-theme-dropdown');

if (sidebarThemeItem) {
    sidebarThemeItem.onclick = () => { sidebarThemeDropdown.classList.toggle('open'); };
}

document.querySelectorAll('.sidebar-theme-option').forEach(opt => {
    opt.classList.toggle('active', opt.dataset.theme === currentTheme);
    opt.onclick = () => {
        triggerHaptic('SUCCESS');
        currentTheme = opt.dataset.theme;
        localStorage.setItem('music_theme', currentTheme);
        applyTheme();
        document.querySelectorAll('.sidebar-theme-option').forEach(o => {
            o.classList.toggle('active', o.dataset.theme === currentTheme);
        });
        sidebarThemeDropdown.classList.remove('open');
    };
});

const sidebarUpdate = document.getElementById('sidebar-update');
if (sidebarUpdate) {
    sidebarUpdate.onclick = () => {
        if (swRegistration?.waiting) activateUpdate();
        else checkForUpdate();
    };
}

// Audio & Equalizer Settings Modal
const modalAudioSettings = document.getElementById('modal-audio-settings');
const audioSettingsCloseBtn = document.getElementById('audio-settings-close');
const audioNormToggle = document.getElementById('audio-norm-toggle');
const audioEqToggle = document.getElementById('audio-eq-toggle');
const audioEqResetBtn = document.getElementById('audio-eq-reset');
const audioEqControls = document.getElementById('audio-eq-controls');
const audioEqPresetsEl = document.getElementById('audio-eq-presets');
const audioEqBandsEl = document.getElementById('audio-eq-bands');
const audioEqSubtitle = document.getElementById('audio-eq-subtitle');
const sidebarSettingsItem = document.getElementById('sidebar-settings-item');
const mobileAudioSettingsBtn = document.getElementById('mobile-audio-settings-btn');

function formatEqDb(db) {
    const rounded = Math.round(db * 2) / 2;
    if (Math.abs(rounded) < 0.05) return '0';
    return (rounded > 0 ? '+' : '') + (Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1));
}

function isEqFlat() {
    return eqBands.every(v => Math.abs(v) < 0.05);
}

function updateEqBandDOM(idx) {
    if (!audioEqBandsEl) return;
    const col = audioEqBandsEl.querySelector(`.eq-band-col[data-band="${idx}"]`);
    if (!col) return;
    const db = eqBands[idx] || 0;
    const dbEl = col.querySelector('.eq-band-db');
    const fillEl = col.querySelector('.eq-band-fill');
    const thumbEl = col.querySelector('.eq-band-thumb');
    const pct = ((12 - db) / 24) * 100;
    if (dbEl) dbEl.textContent = formatEqDb(db);
    col.classList.toggle('active', eqEnabled && Math.abs(db) >= 0.05);
    if (thumbEl) thumbEl.style.top = `${pct}%`;
    if (fillEl) {
        if (db >= 0) {
            fillEl.style.top = `${pct}%`;
            fillEl.style.bottom = '50%';
        } else {
            fillEl.style.top = '50%';
            fillEl.style.bottom = `${100 - pct}%`;
        }
    }
}

function renderAudioSettingsUI() {
    if (audioNormToggle) audioNormToggle.checked = volNormEnabled;
    if (audioEqToggle) audioEqToggle.checked = eqEnabled;
    if (audioEqControls) audioEqControls.classList.toggle('disabled', !eqEnabled);
    if (audioEqResetBtn) {
        audioEqResetBtn.style.display = (eqEnabled && !isEqFlat()) ? '' : 'none';
    }
    if (audioEqSubtitle) {
        const activePreset = EQ_PRESETS.find(p => p.id === eqPresetId);
        audioEqSubtitle.textContent = eqEnabled
            ? (activePreset ? activePreset.name : 'Custom')
            : '6-band real-time EQ';
    }
    if (audioEqPresetsEl) {
        audioEqPresetsEl.querySelectorAll('.eq-preset-pill').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.preset === eqPresetId);
        });
    }
    for (let i = 0; i < EQ_FREQUENCIES.length; i++) {
        updateEqBandDOM(i);
    }
}

function buildAudioSettingsControls() {
    if (audioEqPresetsEl && !audioEqPresetsEl.childElementCount) {
        EQ_PRESETS.forEach(preset => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'eq-preset-pill';
            btn.dataset.preset = preset.id;
            btn.textContent = preset.name;
            btn.onclick = () => {
                triggerHaptic('SELECTION_CHANGED');
                eqPresetId = preset.id;
                eqBands = preset.gains.slice();
                if (!eqEnabled) eqEnabled = true;
                if (audioCtx?.state === 'suspended') audioCtx.resume();
                saveAudioDSPSettings();
                applyAudioDSP();
                renderAudioSettingsUI();
            };
            audioEqPresetsEl.appendChild(btn);
        });
    }

    if (audioEqBandsEl && !audioEqBandsEl.childElementCount) {
        EQ_FREQUENCIES.forEach((_, idx) => {
            const col = document.createElement('div');
            col.className = 'eq-band-col';
            col.dataset.band = String(idx);
            col.innerHTML = `
                <div class="eq-band-db">0</div>
                <div class="eq-band-track-wrap" role="slider" tabindex="0" aria-label="${EQ_LABELS[idx]} Hz" aria-valuemin="-12" aria-valuemax="12" aria-valuenow="0">
                    <div class="eq-band-track">
                        <div class="eq-band-zero"></div>
                        <div class="eq-band-fill"></div>
                        <div class="eq-band-thumb"></div>
                    </div>
                </div>
                <div class="eq-band-freq">${EQ_LABELS[idx]}</div>
            `;
            const trackWrap = col.querySelector('.eq-band-track-wrap');
            const trackEl = col.querySelector('.eq-band-track');

            const applyPointerY = (clientY) => {
                const rect = trackEl.getBoundingClientRect();
                if (!rect.height) return;
                const norm = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
                const rawDb = 12 - norm * 24;
                const snapped = Math.max(-12, Math.min(12, Math.round(rawDb * 2) / 2));
                if (eqBands[idx] === snapped) return;
                eqBands[idx] = snapped;
                eqPresetId = 'custom';
                trackWrap.setAttribute('aria-valuenow', String(snapped));
                if (audioCtx?.state === 'suspended') audioCtx.resume();
                saveAudioDSPSettings();
                applyAudioDSP();
                renderAudioSettingsUI();
            };

            let dragging = false;
            trackWrap.addEventListener('pointerdown', (e) => {
                if (!eqEnabled) return;
                e.preventDefault();
                dragging = true;
                try { trackWrap.setPointerCapture(e.pointerId); } catch (_) { }
                applyPointerY(e.clientY);
            });
            trackWrap.addEventListener('pointermove', (e) => {
                if (!dragging) return;
                e.preventDefault();
                applyPointerY(e.clientY);
            });
            const endDrag = (e) => {
                if (!dragging) return;
                dragging = false;
                try { trackWrap.releasePointerCapture(e.pointerId); } catch (_) { }
            };
            trackWrap.addEventListener('pointerup', endDrag);
            trackWrap.addEventListener('pointercancel', endDrag);
            trackWrap.addEventListener('dblclick', () => {
                if (!eqEnabled) return;
                eqBands[idx] = 0;
                eqPresetId = isEqFlat() ? 'flat' : 'custom';
                saveAudioDSPSettings();
                applyAudioDSP();
                renderAudioSettingsUI();
            });
            trackWrap.addEventListener('keydown', (e) => {
                if (!eqEnabled) return;
                if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
                    e.preventDefault();
                    eqBands[idx] = Math.min(12, (eqBands[idx] || 0) + 0.5);
                } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
                    e.preventDefault();
                    eqBands[idx] = Math.max(-12, (eqBands[idx] || 0) - 0.5);
                } else {
                    return;
                }
                eqPresetId = 'custom';
                saveAudioDSPSettings();
                applyAudioDSP();
                renderAudioSettingsUI();
            });

            audioEqBandsEl.appendChild(col);
        });
    }
}

function openAudioSettingsModal() {
    if (!modalAudioSettings) return;
    hideSettingsMenu();
    hideThemeMenu();
    applyQuality();
    buildAudioSettingsControls();
    renderAudioSettingsUI();
    openSpringModal(modalAudioSettings);
}

function closeAudioSettingsModal() {
    if (modalAudioSettings) closeSpringModal(modalAudioSettings);
}

if (sidebarSettingsItem) {
    sidebarSettingsItem.onclick = () => {
        triggerHaptic('IMPACT_LIGHT');
        openAudioSettingsModal();
    };
}
if (mobileAudioSettingsBtn) {
    mobileAudioSettingsBtn.onclick = () => {
        triggerHaptic('IMPACT_LIGHT');
        openAudioSettingsModal();
    };
}
if (audioSettingsCloseBtn) {
    audioSettingsCloseBtn.onclick = closeAudioSettingsModal;
}
if (audioNormToggle) {
    audioNormToggle.onchange = () => {
        volNormEnabled = !!audioNormToggle.checked;
        if (audioCtx?.state === 'suspended') audioCtx.resume();
        saveAudioDSPSettings();
        applyAudioDSP();
        renderAudioSettingsUI();
    };
}
if (audioEqToggle) {
    audioEqToggle.onchange = () => {
        eqEnabled = !!audioEqToggle.checked;
        if (audioCtx?.state === 'suspended') audioCtx.resume();
        saveAudioDSPSettings();
        applyAudioDSP();
        renderAudioSettingsUI();
    };
}
if (audioEqResetBtn) {
    audioEqResetBtn.onclick = () => {
        triggerHaptic('IMPACT_LIGHT');
        eqPresetId = 'flat';
        eqBands = [0, 0, 0, 0, 0, 0];
        saveAudioDSPSettings();
        applyAudioDSP();
        renderAudioSettingsUI();
    };
}

function applyFilter() {
    const q = searchEl ? searchEl.value.toLowerCase() : '';
    const viewCatalog = document.getElementById('view-catalog');
    const viewPlaylists = document.getElementById('view-playlists');

    if (q.trim() && viewPlaylists && viewPlaylists.classList.contains('active')) {
        detailReturnTab = 'library';
        closeDetailView(true, { keepSearch: true });
        activateTabUI('library');
    }

    if (!currentDetailView && viewCatalog && viewCatalog.classList.contains('active')) {
        renderCatalogView();
        return;
    }

    let baseTracks = (currentDetailView && currentDetailView.type !== 'playlist') ? detailViewTracks : tracks;

    if (q) {
        filtered = baseTracks.filter(t => (t.title || '').toLowerCase().includes(q) || (t.artist || '').toLowerCase().includes(q) || (t.album || '').toLowerCase().includes(q));
    } else {
        filtered = [...baseTracks];
    }
    sort();
}

function sort() {
    filtered.sort((a, b) => { const ka = (a[sortMode] || '').toLowerCase(), kb = (b[sortMode] || '').toLowerCase(); return ka < kb ? -1 : ka > kb ? 1 : 0 });

    const libraryCards = document.getElementById('library-cards');
    const artistsSection = document.getElementById('artists-section');
    const albumsSection = document.getElementById('albums-section');
    const suggestedSection = document.getElementById('suggested-section');
    const q = searchEl ? searchEl.value.trim() : '';

    if (libraryCards) libraryCards.classList.remove('show');
    if (artistsSection) artistsSection.style.display = 'none';
    if (albumsSection) albumsSection.style.display = 'none';

    if (currentDetailView && currentDetailView.type !== 'playlist') {
        if (suggestedSection) suggestedSection.style.display = 'none';
        if (trackList) trackList.style.display = 'block';
        renderList();
        return;
    }

    if (q) {
        if (suggestedSection) suggestedSection.style.display = 'none';
        if (trackList) trackList.style.display = 'block';
        renderList();
    } else {
        if (loading) loading.style.display = 'none';
        if (suggestedSection) suggestedSection.style.display = 'block';
        clearTrackListView();
    }
}

// MARK: - Dedicated Library Tab (Songs / Artists / Albums + Expanded Sorting)
const CATALOG_SONG_SORTS = [
    { id: 'title_asc', label: 'Title (A–Z)', short: 'Title' },
    { id: 'title_desc', label: 'Title (Z–A)', short: 'Title Z–A' },
    { id: 'artist', label: 'Artist', short: 'Artist' },
    { id: 'album', label: 'Album', short: 'Album' },
    { id: 'duration_desc', label: 'Duration', short: 'Duration' }
];
const CATALOG_ARTIST_SORTS = [
    { id: 'asc', label: 'Name (A–Z)', short: 'A–Z' },
    { id: 'desc', label: 'Name (Z–A)', short: 'Z–A' }
];
const CATALOG_ALBUM_SORTS = [
    { id: 'name_asc', label: 'Album (A–Z)', short: 'Album (A–Z)' },
    { id: 'name_desc', label: 'Album (Z–A)', short: 'Album (Z–A)' },
    { id: 'artist_asc', label: 'Artist (A–Z)', short: 'Artist (A–Z)' },
    { id: 'count_desc', label: 'Most Songs', short: 'Most Songs' }
];

let catalogMode = localStorage.getItem('jam_catalog_mode') || 'songs';
if (!['songs', 'artists', 'albums'].includes(catalogMode)) catalogMode = 'songs';
let catalogSongSort = localStorage.getItem('jam_song_sort') || 'title_asc';
let catalogArtistSort = localStorage.getItem('jam_artist_sort') || 'asc';
let catalogAlbumSort = localStorage.getItem('jam_album_sort') || 'name_asc';
let _catalogChunkObserver = null;

function getCatalogSortOptions() {
    if (catalogMode === 'artists') return CATALOG_ARTIST_SORTS;
    if (catalogMode === 'albums') return CATALOG_ALBUM_SORTS;
    return CATALOG_SONG_SORTS;
}

function getActiveCatalogSortId() {
    if (catalogMode === 'artists') return catalogArtistSort;
    if (catalogMode === 'albums') return catalogAlbumSort;
    return catalogSongSort;
}

function setActiveCatalogSortId(id) {
    if (catalogMode === 'artists') {
        catalogArtistSort = id;
        localStorage.setItem('jam_artist_sort', id);
    } else if (catalogMode === 'albums') {
        catalogAlbumSort = id;
        localStorage.setItem('jam_album_sort', id);
    } else {
        catalogSongSort = id;
        localStorage.setItem('jam_song_sort', id);
    }
}

function renderCatalogSortMenu() {
    const menu = document.getElementById('catalog-sort-menu');
    const label = document.getElementById('catalog-sort-label');
    const options = getCatalogSortOptions();
    const activeId = getActiveCatalogSortId();
    const activeOpt = options.find(o => o.id === activeId) || options[0];
    if (label) label.textContent = activeOpt.short;
    if (!menu) return;
    menu.innerHTML = '';
    options.forEach(opt => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'catalog-sort-option' + (opt.id === activeOpt.id ? ' active' : '');
        btn.innerHTML = `<span>${opt.label}</span>${opt.id === activeOpt.id ? '<span>✓</span>' : ''}`;
        btn.onclick = (e) => {
            e.stopPropagation();
            triggerHaptic('SELECTION_CHANGED');
            setActiveCatalogSortId(opt.id);
            menu.classList.remove('open');
            renderCatalogView();
        };
        menu.appendChild(btn);
    });
}

const catalogSegTrack = document.getElementById('catalog-segmented');
const catalogSegPill = document.getElementById('catalog-seg-pill');
let catalogPillReady = false;
let catalogPillBaseW = 100;
let catalogPillCurX = 4;
let catalogPillCurW = 100;

function syncCatalogPillTransform() {
    if (!catalogSegPill) return;
    const sx = catalogPillBaseW > 0 ? Math.max(0.1, catalogPillCurW / catalogPillBaseW) : 1;
    catalogSegPill.style.transform = `translate3d(${catalogPillCurX.toFixed(2)}px, 0, 0) scaleX(${sx.toFixed(4)})`;
}

const catalogPillXSpring = new JamSpring(4, (v) => {
    catalogPillCurX = v;
    syncCatalogPillTransform();
}, { visualDuration: 0.26, bounce: 0.14 });

const catalogPillWSpring = new JamSpring(100, (v) => {
    catalogPillCurW = v;
    syncCatalogPillTransform();
}, { visualDuration: 0.26, bounce: 0.14 });

function updateCatalogSegPill(immediate = false) {
    if (!catalogSegTrack || !catalogSegPill) return;
    const activeBtn = catalogSegTrack.querySelector(`.catalog-seg-btn[data-catalog-mode="${catalogMode}"]`)
        || catalogSegTrack.querySelector('.catalog-seg-btn.active');
    if (!activeBtn) return;

    const tr = catalogSegTrack.getBoundingClientRect();
    const br = activeBtn.getBoundingClientRect();
    if (tr.width < 10 || br.width < 10) return;

    const x = br.left - tr.left;
    const w = br.width;
    const shouldJump = immediate || !catalogPillReady || reducedMotionQuery.matches;

    if (shouldJump) {
        catalogPillBaseW = w;
        catalogSegPill.style.width = `${w.toFixed(2)}px`;
        catalogPillXSpring.jump(x);
        catalogPillWSpring.jump(w);
        catalogPillReady = true;
        catalogSegTrack.classList.add('has-pill');
    } else {
        catalogPillXSpring.set(x);
        catalogPillWSpring.set(w);
    }
}

if (catalogSegTrack && 'ResizeObserver' in window) {
    let lastSegTrackW = 0;
    const segResizeObserver = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect?.width || 0;
        if (w < 10 || Math.abs(w - lastSegTrackW) < 0.5) return;
        lastSegTrackW = w;
        updateCatalogSegPill(true);
    });
    segResizeObserver.observe(catalogSegTrack);
}

function animateCatalogCardsEntrance(cards) {
    if (!cards || !cards.length || reducedMotionQuery.matches) return;
    const targets = cards.slice(0, 12);
    for (let k = 0; k < targets.length; k++) {
        targets[k].classList.add('catalog-item-enter');
        targets[k].style.setProperty('--morph-delay', `${Math.min(k * 18, 160)}ms`);
    }
    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            for (let k = 0; k < targets.length; k++) {
                targets[k].classList.add('catalog-item-revealed');
            }
        });
    });
    setTimeout(() => {
        for (let k = 0; k < targets.length; k++) {
            targets[k].classList.remove('catalog-item-enter', 'catalog-item-revealed');
            targets[k].style.removeProperty('--morph-delay');
        }
    }, 520);
}

function renderCatalogView(opts = {}) {
    const content = document.getElementById('catalog-content');
    const titleEl = document.getElementById('catalog-section-title');
    const countEl = document.getElementById('catalog-section-count');
    if (!content) return;

    if (_catalogChunkObserver) {
        _catalogChunkObserver.disconnect();
        _catalogChunkObserver = null;
    }

    document.querySelectorAll('.catalog-seg-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.catalogMode === catalogMode);
    });
    updateCatalogSegPill(!opts.animatePill);
    renderCatalogSortMenu();

    const q = (searchEl ? searchEl.value : '').trim().toLowerCase();
    content.innerHTML = '';

    if (!tracks.length) {
        if (titleEl) titleEl.textContent = catalogMode === 'artists' ? 'Artists' : (catalogMode === 'albums' ? 'Albums' : 'Songs');
        if (countEl) countEl.textContent = '';
        return;
    }

    if (catalogMode === 'songs') {
        const base = q
            ? tracks.filter(t => (t.title || '').toLowerCase().includes(q) || (t.artist || '').toLowerCase().includes(q) || (t.album || '').toLowerCase().includes(q))
            : [...tracks];

        const cmp = (a, b) => (a || '').localeCompare(b || '', undefined, { sensitivity: 'base' });
        base.sort((a, b) => {
            switch (catalogSongSort) {
                case 'title_desc':
                    return cmp(b.title, a.title);
                case 'artist':
                    return cmp(a.artist, b.artist) || cmp(a.album, b.album) || cmp(a.title, b.title);
                case 'album':
                    return cmp(a.album, b.album) || cmp(a.title, b.title);
                case 'duration_desc':
                    return ((b.duration || 0) - (a.duration || 0)) || cmp(a.title, b.title);
                case 'title_asc':
                default:
                    return cmp(a.title, b.title);
            }
        });

        if (titleEl) titleEl.textContent = 'Songs';
        if (countEl) countEl.textContent = String(base.length);

        if (!base.length) {
            content.innerHTML = '<div style="padding:40px 16px;text-align:center;color:var(--muted);font-size:13px">No matching songs</div>';
            return;
        }

        const listEl = document.createElement('div');
        listEl.className = 'catalog-songs-list';
        content.appendChild(listEl);

        const CHUNK = 80;
        let offset = 0;
        const sentinel = document.createElement('div');
        sentinel.style.height = '1px';

        const appendChunk = () => {
            const isFirstChunk = offset === 0;
            const end = Math.min(offset + CHUNK, base.length);
            const frag = document.createDocumentFragment();
            const firstRows = [];
            for (let i = offset; i < end; i++) {
                const t = base[i];
                const row = makeRow(t, false, false, {
                    onPlay: () => playTrack(t, base)
                });
                if (isFirstChunk && opts.animateItems && i < 12) firstRows.push(row);
                frag.appendChild(row);
            }
            listEl.appendChild(frag);
            if (firstRows.length) animateDetailRowsEntrance(firstRows);
            offset = end;
            if (offset < base.length) {
                listEl.appendChild(sentinel);
            } else if (sentinel.parentNode) {
                sentinel.remove();
                if (_catalogChunkObserver) {
                    _catalogChunkObserver.disconnect();
                    _catalogChunkObserver = null;
                }
            }
        };

        appendChunk();
        if (offset < base.length && 'IntersectionObserver' in window) {
            _catalogChunkObserver = new IntersectionObserver((entries) => {
                if (entries.some(e => e.isIntersecting)) {
                    appendChunk();
                }
            }, { rootMargin: '400px' });
            _catalogChunkObserver.observe(sentinel);
        }
    } else if (catalogMode === 'artists') {
        const artistsMap = new Map();
        tracks.forEach(t => {
            if (!t.artist) return;
            if (q && !t.artist.toLowerCase().includes(q)) return;
            if (!artistsMap.has(t.artist)) artistsMap.set(t.artist, { count: 0, artwork: null });
            const entry = artistsMap.get(t.artist);
            entry.count++;
            if (!entry.artwork && t.id) entry.artwork = t.id;
        });

        const artists = Array.from(artistsMap.entries()).sort((a, b) => {
            const c = a[0].localeCompare(b[0], undefined, { sensitivity: 'base' });
            return catalogArtistSort === 'desc' ? -c : c;
        });

        if (titleEl) titleEl.textContent = 'Artists';
        if (countEl) countEl.textContent = String(artists.length);

        if (!artists.length) {
            content.innerHTML = '<div style="padding:40px 16px;text-align:center;color:var(--muted);font-size:13px">No matching artists</div>';
            return;
        }

        const grid = document.createElement('div');
        grid.className = 'catalog-grid';
        const frag = document.createDocumentFragment();
        const animCards = [];

        artists.forEach(([artist, data], idx) => {
            const card = document.createElement('div');
            card.className = 'artist-card';
            if (data.artwork) card.dataset.artworkId = data.artwork;

            const artistImg = document.createElement('img');
            artistImg.className = 'artist-portrait';
            artistImg.dataset.artistName = artist;
            artistImg.alt = '';
            artistImg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:0;visibility:hidden;';
            artistImg.onerror = () => { artistImg.style.visibility = 'hidden'; };

            const overlay = document.createElement('div');
            overlay.style.cssText = 'position:absolute;inset:0;z-index:1';
            const label = document.createElement('span');
            label.textContent = artist;
            card.append(artistImg, overlay, label);

            if (_artistImgObserver) _artistImgObserver.observe(artistImg);
            else loadArtistImage(artist, artistImg);

            bindTapActivation(card, () => openArtistDetail(artist));
            attachMotionHoverSpring(card, { hoverScale: 1.10 });
            if (opts.animateItems && idx < 12) animCards.push(card);
            frag.appendChild(card);
        });

        grid.appendChild(frag);
        content.appendChild(grid);
        if (animCards.length) animateCatalogCardsEntrance(animCards);
    } else if (catalogMode === 'albums') {
        const albumsMap = new Map();
        tracks.forEach(t => {
            if (!t.album) return;
            if (q && !t.album.toLowerCase().includes(q) && !(t.artist || '').toLowerCase().includes(q)) return;
            if (!albumsMap.has(t.album)) {
                albumsMap.set(t.album, { count: 0, artist: t.artist || '', artwork: null });
            }
            const entry = albumsMap.get(t.album);
            entry.count++;
            if (!entry.artwork && t.id) entry.artwork = t.id;
        });

        const cmp = (a, b) => (a || '').localeCompare(b || '', undefined, { sensitivity: 'base' });
        const albums = Array.from(albumsMap.entries()).sort((a, b) => {
            switch (catalogAlbumSort) {
                case 'name_desc':
                    return cmp(b[0], a[0]);
                case 'artist_asc':
                    return cmp(a[1].artist, b[1].artist) || cmp(a[0], b[0]);
                case 'count_desc':
                    return (b[1].count - a[1].count) || cmp(a[0], b[0]);
                case 'name_asc':
                default:
                    return cmp(a[0], b[0]);
            }
        });

        if (titleEl) titleEl.textContent = 'Albums';
        if (countEl) countEl.textContent = String(albums.length);

        if (!albums.length) {
            content.innerHTML = '<div style="padding:40px 16px;text-align:center;color:var(--muted);font-size:13px">No matching albums</div>';
            return;
        }

        const grid = document.createElement('div');
        grid.className = 'catalog-grid';
        const frag = document.createDocumentFragment();
        const animCards = [];

        albums.forEach(([album, data], idx) => {
            const card = document.createElement('div');
            card.className = 'album-card';
            card.dataset.albumName = album;
            if (data.artwork) {
                card.dataset.artworkId = data.artwork;
                const img = document.createElement('img');
                img.className = 'catalog-album-img';
                img.dataset.coverId = data.artwork;
                img.alt = '';
                img.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:0;';
                const cachedCover = coverCacheGet(data.artwork);
                if (cachedCover) img.src = cachedCover;
                card.appendChild(img);
                if (!cachedCover) trackCoverObserver.observe(img);
            }
            const overlay = document.createElement('div');
            overlay.style.cssText = 'position:absolute;inset:0;z-index:1;background:linear-gradient(to top, rgba(0,0,0,0.82) 0%, rgba(0,0,0,0.18) 55%, rgba(0,0,0,0.05) 100%);';

            const meta = document.createElement('div');
            meta.className = 'catalog-album-meta';
            meta.innerHTML = `<div class="catalog-album-title">${escHtml(album)}</div><div class="catalog-album-sub">${escHtml(data.artist || '')}${data.artist ? ' · ' : ''}${data.count} song${data.count === 1 ? '' : 's'}</div>`;

            card.append(overlay, meta);
            bindTapActivation(card, () => openAlbumDetail(album, card));
            attachMotionHoverSpring(card, { hoverScale: 1.10 });
            if (opts.animateItems && idx < 12) animCards.push(card);
            frag.appendChild(card);
        });

        grid.appendChild(frag);
        content.appendChild(grid);
        if (animCards.length) animateCatalogCardsEntrance(animCards);
    }
}

document.querySelectorAll('.catalog-seg-btn').forEach(btn => {
    btn.onclick = () => {
        const nextMode = btn.dataset.catalogMode;
        if (!nextMode || nextMode === catalogMode) return;
        saveScroll();
        triggerHaptic('SELECTION_CHANGED');
        catalogMode = nextMode;
        localStorage.setItem('jam_catalog_mode', catalogMode);
        const sortMenu = document.getElementById('catalog-sort-menu');
        if (sortMenu) sortMenu.classList.remove('open');
        renderCatalogView({ animatePill: true, animateItems: true });
        restoreScroll();
    };
});

const catalogRefreshBtn = document.getElementById('catalog-refresh-btn');
if (catalogRefreshBtn) {
    let catalogRefreshing = false;
    catalogRefreshBtn.onclick = async (e) => {
        e.stopPropagation();
        if (catalogRefreshing) return;
        catalogRefreshing = true;
        triggerHaptic('IMPACT_LIGHT');
        catalogRefreshBtn.classList.add('is-refreshing');
        try {
            const freshTracks = await Navidrome.getTracks(true);
            tracks = freshTracks;
            trackMap.clear();
            libraryTrackIds.clear();
            for (const t of tracks) {
                trackMap.set(t.id, t);
                libraryTrackIds.add(String(t.id));
            }
            libraryCardsBuilt = false;
            await Promise.all([
                loadPlaylists(),
                Navidrome.getRecentlyAdded(true).catch(() => [])
            ]);
            renderLibraryCards();
            applyFilter();
            renderCatalogView();
            showToast('Library refreshed');
        } catch (err) {
            console.error('Failed to refresh library:', err);
            showToast('Failed to refresh library');
        } finally {
            catalogRefreshing = false;
            catalogRefreshBtn.classList.remove('is-refreshing');
        }
    };
}

const catalogSortBtn = document.getElementById('catalog-sort-btn');
const catalogSortMenu = document.getElementById('catalog-sort-menu');
if (catalogSortBtn && catalogSortMenu) {
    catalogSortBtn.onclick = (e) => {
        e.stopPropagation();
        renderCatalogSortMenu();
        catalogSortMenu.classList.toggle('open');
    };
    document.addEventListener('click', (e) => {
        if (catalogSortMenu.classList.contains('open') && !catalogSortMenu.contains(e.target) && !catalogSortBtn.contains(e.target)) {
            catalogSortMenu.classList.remove('open');
        }
    });
}

function groupKey(t) {
    if (sortMode === 'title') return (t.title || '?')[0].toUpperCase();
    if (sortMode === 'artist') return t.artist || 'Unknown';
    return t.album || 'Unknown';
}

let renderGeneration = 0;
let allSongsCollapsed = true;
function renderList() {
    const gen = ++renderGeneration;
    if (loading) loading.style.display = 'none';
    if (trackList) {
        trackList.innerHTML = '';
        trackList.classList.toggle('album-detail-view', !!(currentDetailView && currentDetailView.type === 'album'));
        trackList.classList.remove('all-songs-collapsed');
    }
    if (!filtered.length) { if (empty) empty.style.display = 'flex'; return }
    if (empty) empty.style.display = 'none';

    let numFeatured = 0;
    if (currentDetailView && currentDetailView.type === 'artist' && currentDetailView.name) {
        numFeatured = filtered.filter(t => t.artist && t.artist.toLowerCase() !== currentDetailView.name.toLowerCase()).length;
    }

    clearDetailAdaptiveBackground();

    if (currentDetailView) {
        const headerContainer = document.createElement('div');
        headerContainer.id = 'playlist-detail';
        headerContainer.className = 'active';

        let coverHtml = '';
        let title = currentDetailView.name;
        let countText = '';
        let buttonsHtml = '';

        const isAlbumMorphEnter = !!(currentDetailView.type === 'album' && pendingAlbumMorph && pendingAlbumMorph.album === title && !reducedMotionQuery.matches);

        if (currentDetailView.type === 'album') {
            countText = `${filtered.length} song${filtered.length !== 1 ? 's' : ''}`;
            const albumTrack = filtered[0];
            const artistName = albumTrack?.artist || 'Unknown Artist';
            coverHtml = `<img id="detail-album-cover-img" />`;

            buttonsHtml = `
                <div class="playlist-detail-buttons">
                    <button id="playlist-play-btn" title="Play">
                        <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" aria-hidden="true" role="img" width="30" height="30" viewBox="0 0 16 16" style="opacity: 1; transform: rotate(0deg);"><path fill="currentColor" d="M2 1v14l12-7z"></path></svg>
                    </button>
                    <button id="playlist-shuffle-btn" title="Shuffle">
                        <svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24" fill="currentColor"><path d="M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z" /></svg>
                    </button>
                </div>
            `;

            headerContainer.innerHTML = `
                <div id="playlist-detail-header">
                    <div id="playlist-detail-cover" class="playlist-icon">
                        ${coverHtml}
                    </div>
                </div>
                <div class="playlist-detail-row${isAlbumMorphEnter ? ' album-morph-enter' : ''}">
                    <div class="playlist-detail-info">
                        <h2 id="playlist-detail-name">${escHtml(title)}</h2>
                        <div class="playlist-detail-sub">
                            <div class="playlist-detail-artist${albumTrack?.artist ? ' interactable' : ''}">${escHtml(artistName)}</div>
                            <span class="playlist-detail-sep">&middot;</span>
                            <div id="playlist-detail-count">${countText}</div>
                            <span class="playlist-detail-sep playlist-detail-release-sep" style="display:none">&middot;</span>
                            <div id="playlist-detail-release-date" style="display:none"></div>
                        </div>
                    </div>
                    ${buttonsHtml}
                </div>
            `;

            if (isAlbumMorphEnter) {
                const detailRow = headerContainer.querySelector('.playlist-detail-row');
                if (detailRow) {
                    requestAnimationFrame(() => detailRow.classList.add('album-morph-revealed'));
                    setTimeout(() => {
                        detailRow.classList.remove('album-morph-enter', 'album-morph-revealed');
                    }, 460);
                }
            }

            if (albumTrack) {
                const preloadedSrc = (pendingAlbumMorph && pendingAlbumMorph.album === title && pendingAlbumMorph.imgSrc) || coverCacheGet(albumTrack.id) || '';
                const syncImgEl = headerContainer.querySelector('#detail-album-cover-img');
                if (syncImgEl && preloadedSrc) {
                    syncImgEl.src = preloadedSrc;
                    syncImgEl.style.opacity = '1';
                }
                setTimeout(() => {
                    if (gen !== renderGeneration) return;
                    const imgEl = headerContainer.querySelector('#detail-album-cover-img');
                    if (imgEl) {
                        imgEl.onload = () => {
                            if (gen !== renderGeneration) return;
                            imgEl.style.opacity = '1';
                            applyDetailAdaptiveBackground(imgEl);
                        };
                        if (!preloadedSrc) loadCover(albumTrack.id, imgEl);
                        if (imgEl.complete && imgEl.naturalWidth !== 0) {
                            imgEl.style.opacity = '1';
                            applyDetailAdaptiveBackground(imgEl);
                        }
                    }
                }, 0);
            }

            setTimeout(() => {
                if (gen !== renderGeneration) return;
                const artistEl = headerContainer.querySelector('.playlist-detail-artist');
                if (artistEl && albumTrack?.artist) {
                    artistEl.onclick = (e) => {
                        e.stopPropagation();
                        saveScroll();
                        openArtistDetail(albumTrack.artist);
                    };
                }
                const playBtn = headerContainer.querySelector('#playlist-play-btn');
                if (playBtn) {
                    playBtn.onclick = () => {
                        if (filtered.length > 0) {
                            playTrack(filtered[0], filtered, false);
                        }
                    };
                }
                const shuffleBtn = headerContainer.querySelector('#playlist-shuffle-btn');
                if (shuffleBtn) {
                    shuffleBtn.onclick = () => {
                        if (filtered.length > 0) {
                            const first = filtered[Math.floor(Math.random() * filtered.length)];
                            playTrack(first, filtered, true);
                        }
                    };
                }
                loadAlbumReleaseDate(title, albumTrack?.artist || '', headerContainer);
            }, 0);

        } else if (currentDetailView.type === 'artist') {
            countText = `${filtered.length} song${filtered.length !== 1 ? 's' : ''}`;
            coverHtml = `<img id="detail-artist-image" />`;

            buttonsHtml = `
                <div class="playlist-detail-buttons">
                    <button id="playlist-shuffle-btn">
                        <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" aria-hidden="true" role="img" width="30" height="30" viewBox="0 0 16 16" style="opacity: 1; transform: rotate(0deg);"><path fill="currentColor" d="M2 1v14l12-7z"></path></svg>
                    </button>
                </div>
            `;

            headerContainer.innerHTML = `
                <div id="playlist-detail-header">
                    <div id="playlist-detail-cover" class="playlist-icon">
                        ${coverHtml}
                    </div>
                </div>
                <div class="playlist-detail-row">
                    <div class="playlist-detail-info">
                        <h2 id="playlist-detail-name">${escHtml(title)}</h2>
                        <div id="playlist-detail-count">${countText}</div>
                    </div>
                    ${buttonsHtml}
                </div>
            `;

            const artistDetailName = currentDetailView.name;
            setTimeout(() => {
                if (gen !== renderGeneration) return;
                const imgEl = headerContainer.querySelector('#detail-artist-image');
                if (imgEl) {
                    loadArtistImage(artistDetailName, imgEl);
                    applyDetailAdaptiveBackground(imgEl);
                }
            }, 0);

            setTimeout(() => {
                if (gen !== renderGeneration) return;
                const shuffleBtn = headerContainer.querySelector('#playlist-shuffle-btn');
                if (shuffleBtn) {
                    shuffleBtn.onclick = () => {
                        if (filtered.length > 0) {
                            const list = [...filtered];
                            for (let idx = list.length - 1; idx > 0; idx--) {
                                const j = Math.floor(Math.random() * (idx + 1));
                                [list[idx], list[j]] = [list[j], list[idx]];
                            }
                            playTrack(list[0], list);
                        }
                    };
                }
            }, 0);
        }

        trackList.appendChild(headerContainer);

        if (currentDetailView.type === 'artist') {
            const artistAlbums = new Map();
            filtered.forEach(t => {
                if (t.album && t.artist === currentDetailView.name) {
                    if (!artistAlbums.has(t.album)) {
                        artistAlbums.set(t.album, { artwork: t.id });
                    }
                }
            });

            if (artistAlbums.size > 0) {
                const albumsSection = document.createElement('div');
                albumsSection.className = 'artist-albums-section';
                albumsSection.innerHTML = `
                    <div class="suggested-carousel-wrap">
                        <button class="suggested-nav-btn prev hidden" type="button" aria-label="Previous albums">
                            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                <polyline points="15 18 9 12 15 6"></polyline>
                            </svg>
                        </button>
                        <div id="suggested-container"></div>
                        <button class="suggested-nav-btn next hidden" type="button" aria-label="Next albums">
                            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                <polyline points="9 18 15 12 9 6"></polyline>
                            </svg>
                        </button>
                    </div>
                `;
                const cardsContainer = albumsSection.querySelector('#suggested-container');
                const prevBtn = albumsSection.querySelector('.suggested-nav-btn.prev');
                const nextBtn = albumsSection.querySelector('.suggested-nav-btn.next');

                Array.from(artistAlbums.entries())
                    .sort((a, b) => a[0].localeCompare(b[0]))
                    .forEach(([albumName, data]) => {
                        const card = document.createElement('div');
                        card.className = 'album-card';
                        card.dataset.albumName = albumName;
                        if (data.artwork) card.dataset.artworkId = data.artwork;

                        const overlay = document.createElement('div');
                        const label = document.createElement('span');
                        label.textContent = albumName;

                        card.append(overlay, label);
                        card.onclick = () => openAlbumDetail(albumName, card);
                        attachMotionHoverSpring(card, { hoverScale: 1.10 });

                        if (data.artwork) {
                            const cachedBg = coverCacheGet(data.artwork);
                            if (cachedBg) card.style.backgroundImage = `url("${cachedBg}")`;
                            else _coverObserver.observe(card);
                        }
                        cardsContainer.appendChild(card);
                    });

                const updateAlbumsNav = () => {
                    const sl = Math.round(cardsContainer.scrollLeft);
                    const maxScroll = Math.max(0, cardsContainer.scrollWidth - cardsContainer.clientWidth);
                    if (prevBtn) prevBtn.classList.toggle('hidden', sl <= 4);
                    if (nextBtn) nextBtn.classList.toggle('hidden', maxScroll <= 4 || sl >= maxScroll - 4);
                };
                cardsContainer.addEventListener('scroll', updateAlbumsNav, { passive: true });
                window.addEventListener('resize', updateAlbumsNav);
                if (prevBtn) {
                    prevBtn.onclick = (e) => {
                        e.stopPropagation();
                        const cardEl = cardsContainer.querySelector('.album-card');
                        const step = cardEl ? (cardEl.offsetWidth + 16) * 2 : cardsContainer.clientWidth;
                        cardsContainer.scrollBy({ left: -step, behavior: 'smooth' });
                    };
                }
                if (nextBtn) {
                    nextBtn.onclick = (e) => {
                        e.stopPropagation();
                        const cardEl = cardsContainer.querySelector('.album-card');
                        const step = cardEl ? (cardEl.offsetWidth + 16) * 2 : cardsContainer.clientWidth;
                        cardsContainer.scrollBy({ left: step, behavior: 'smooth' });
                    };
                }

                headerContainer.appendChild(albumsSection);
                requestAnimationFrame(updateAlbumsNav);
            }
        }
    }

    const shouldStaggerDetailRows = !!(currentDetailView && pendingDetailRowEntrance && !reducedMotionQuery.matches);
    const CHUNK = 50;
    let i = 0, lastGroup = '';
    function renderChunk() {
        if (gen !== renderGeneration) return;
        const frag = document.createDocumentFragment();
        const staggeredRows = [];
        const end = Math.min(i + CHUNK, filtered.length);
        for (; i < end; i++) {
            if (currentDetailView && currentDetailView.type === 'artist') {
                if (numFeatured > 0) {
                    if (i === 0) {
                        const h = document.createElement('div');
                        h.className = 'featured-header';
                        h.textContent = 'Featured on';
                        frag.appendChild(h);
                    }
                    if (i === numFeatured) {
                        const sep = document.createElement('div');
                        sep.className = 'featured-separator';
                        frag.appendChild(sep);
                    }
                }
                if (i >= numFeatured) {
                    const currentAlbum = filtered[i].album || 'Unknown Album';
                    if (i === numFeatured) {
                        const h = document.createElement('div');
                        h.className = 'featured-header';
                        h.textContent = currentAlbum;
                        frag.appendChild(h);
                    } else {
                        const previousAlbum = filtered[i - 1].album || 'Unknown Album';
                        if (currentAlbum !== previousAlbum) {
                            const sep = document.createElement('div');
                            sep.className = 'featured-separator';
                            frag.appendChild(sep);

                            const h = document.createElement('div');
                            h.className = 'featured-header';
                            h.textContent = currentAlbum;
                            frag.appendChild(h);
                        }
                    }
                }
            }
            const t = filtered[i];
            const g = groupKey(t);
            if (!currentDetailView && g !== lastGroup) {
                lastGroup = g;
                const h = document.createElement('div');
                h.className = 'group-header';
                h.textContent = g;
                frag.appendChild(h);
            }
            const row = makeRow(t, true);
            if (shouldStaggerDetailRows && i < 12) {
                staggeredRows.push(row);
            }
            frag.appendChild(row);
        }
        if (trackList) trackList.appendChild(frag);
        if (staggeredRows.length) {
            animateDetailRowsEntrance(staggeredRows);
        }
        if (i < filtered.length) requestAnimationFrame(renderChunk);
    }

    if (!currentDetailView && trackList) {
        const isSearching = !!(searchEl && searchEl.value.trim());
        const isCollapsed = allSongsCollapsed && !isSearching;
        trackList.classList.toggle('all-songs-collapsed', isCollapsed);

        const allSongsTitle = document.createElement('h2');
        allSongsTitle.id = 'all-songs-title';
        allSongsTitle.className = 'section-title section-title-link' + (isCollapsed ? ' collapsed' : ' expanded');
        allSongsTitle.innerHTML = `All Songs
            <button id="toggle-all-songs-btn" class="section-title-arrow-btn all-songs-arrow-btn" type="button" aria-label="Toggle All Songs">
                <svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="6 9 12 15 18 9"></polyline>
                </svg>
            </button>`;

        let chunksStarted = !isCollapsed;
        allSongsTitle.onclick = (e) => {
            e.stopPropagation();
            allSongsCollapsed = !allSongsCollapsed;
            const nowCollapsed = allSongsCollapsed;
            trackList.classList.toggle('all-songs-collapsed', nowCollapsed);
            allSongsTitle.classList.toggle('collapsed', nowCollapsed);
            allSongsTitle.classList.toggle('expanded', !nowCollapsed);
            if (!nowCollapsed && !chunksStarted) {
                chunksStarted = true;
                renderChunk();
            }
        };
        trackList.appendChild(allSongsTitle);

        if (!isCollapsed) {
            renderChunk();
        }
        return;
    }

    renderChunk();
}

function bindTapActivation(el, handler, options = {}) {
    if (!el) return;
    let startX = 0, startY = 0, moved = false, handledAt = 0;
    let longPressTimer = null, longPressed = false;
    const longPressMs = options.longPressMs || 420;

    const isNestedControl = target => {
        const control = target.closest('button, input, a, select, textarea, label, .queue-handle, .interactable');
        return control && control !== el;
    };
    const clearLongPress = () => { if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; } };

    el.addEventListener('pointerdown', e => {
        if (e.pointerType !== 'touch') return;
        if (isNestedControl(e.target)) return;
        startX = e.clientX; startY = e.clientY;
        moved = false; longPressed = false;
        clearLongPress();
        if (options.onLongPress) {
            longPressTimer = setTimeout(() => {
                longPressed = true;
                handledAt = Date.now();
                if (typeof triggerHaptic === 'function') triggerHaptic('IMPACT_MEDIUM');
                else if (navigator.vibrate) navigator.vibrate(10);
                options.onLongPress(e);
            }, longPressMs);
        }
    });
    el.addEventListener('pointermove', e => {
        if (e.pointerType !== 'touch') return;
        if (Math.abs(e.clientX - startX) > 10 || Math.abs(e.clientY - startY) > 10) { moved = true; clearLongPress(); }
    });
    el.addEventListener('pointerup', e => {
        clearLongPress();
        if (e.pointerType !== 'touch' || moved || longPressed) return;
        if (isNestedControl(e.target)) return;
        handledAt = Date.now();
        handler(e);
    });
    el.addEventListener('pointercancel', clearLongPress);
    el.addEventListener('click', e => {
        if (isNestedControl(e.target)) return;
        if (Date.now() - handledAt < 500) { e.preventDefault(); e.stopPropagation(); return; }
        handler(e);
    });
}

function attachSwipeHandlers(container, content, bgElement, handlers) {
    const THRESHOLD = 72;
    const DECIDE_DISTANCE = 14;

    let state = 'idle';
    let originX = 0, originY = 0;
    let deltaX = 0;
    let samples = [];
    let animating = false;

    function rubberBand(x, limit) {
        if (Math.abs(x) <= limit) return x;
        const sign = x > 0 ? 1 : -1;
        const over = Math.abs(x) - limit;
        return sign * (limit + over / (1 + over / (limit * 0.7)));
    }

    function velocity() {
        if (samples.length < 2) return 0;
        const recent = samples.slice(-4);
        const dt = recent[recent.length - 1].t - recent[0].t;
        const dx = recent[recent.length - 1].x - recent[0].x;
        return dt > 0 ? dx / dt : 0;
    }

    let currentSwipeDir = 0;

    function showAction(dir) {
        if (dir === currentSwipeDir) return;
        currentSwipeDir = dir;
        const h = dir > 0 ? handlers.right : (dir < 0 ? handlers.left : null);
        if (!h) { bgElement.className = 'track-actions'; bgElement.innerHTML = ''; return; }
        bgElement.className = `track-actions ${dir > 0 ? 'right' : 'left'}-active`;
        bgElement.innerHTML = `<div class="action-icon">${h.icon}</div>`;
    }

    function cleanup() {
        currentSwipeDir = 0;
        bgElement.className = 'track-actions';
        bgElement.innerHTML = '';
        bgElement.classList.remove('locked');
        container.classList.remove('swiping');
        content.style.removeProperty('transition');
        content.style.transform = '';
        animating = false;
    }

    function release(fired, dir) {
        state = 'idle';
        animating = true;
        if (fired) {
            const offX = dir > 0 ? container.offsetWidth : -container.offsetWidth;
            content.style.setProperty('transition', 'transform 0.25s cubic-bezier(0.4, 0, 1, 1)', 'important');
            content.style.transform = `translate3d(${offX}px,0,0)`;
            setTimeout(() => {
                content.style.setProperty('transition', 'transform 0.3s cubic-bezier(0.32, 0.72, 0, 1)', 'important');
                content.style.transform = 'translate3d(0,0,0)';
                setTimeout(cleanup, 320);
            }, 260);
        } else {
            content.style.setProperty('transition', 'transform 0.38s cubic-bezier(0.175, 0.885, 0.32, 1.075)', 'important');
            content.style.transform = 'translate3d(0,0,0)';
            setTimeout(cleanup, 400);
        }
    }

    container.addEventListener('touchstart', e => {
        if (animating) return;
        if (e.target.closest('button, .queue-handle')) return;
        if (e.touches[0].clientX < 30) return;
        originX = e.touches[0].clientX;
        originY = e.touches[0].clientY;
        deltaX = 0;
        samples = [{ x: originX, t: Date.now() }];
        state = 'deciding';
        content.style.setProperty('transition', 'none', 'important');
    }, { passive: true });

    container.addEventListener('touchmove', e => {
        if (state === 'idle' || state === 'scrolling') return;
        const x = e.touches[0].clientX;
        const y = e.touches[0].clientY;
        deltaX = x - originX;
        const deltaY = y - originY;
        const absX = Math.abs(deltaX);
        const absY = Math.abs(deltaY);
        samples.push({ x, t: Date.now() });
        if (samples.length > 6) samples.shift();

        if (state === 'deciding') {
            if (absX < DECIDE_DISTANCE && absY < DECIDE_DISTANCE) return;
            if (absY >= absX * 0.7) { state = 'scrolling'; return; }
            state = 'swiping';
            container.classList.add('swiping');
        }

        if (state === 'swiping') {
            if (e.cancelable) e.preventDefault();
            e.stopPropagation();
            showAction(deltaX > 0 ? 1 : (deltaX < 0 ? -1 : 0));
            let efX = deltaX;
            if ((efX > 0 && !handlers.right) || (efX < 0 && !handlers.left)) {
                efX = rubberBand(efX, 20);
            } else {
                efX = rubberBand(efX, THRESHOLD * 2.5);
            }
            content.style.transform = `translate3d(${efX}px,0,0)`;
            const pastThreshold = Math.abs(deltaX) > THRESHOLD;
            const hasHandler = (deltaX > 0 && handlers.right) || (deltaX < 0 && handlers.left);
            if (pastThreshold && hasHandler) {
                if (!bgElement.classList.contains('locked')) {
                    bgElement.classList.add('locked');
                    if (typeof triggerHaptic === 'function') triggerHaptic('IMPACT_LIGHT');
                    else if (navigator.vibrate) navigator.vibrate(8);
                }
            } else {
                bgElement.classList.remove('locked');
            }
        }
    }, { passive: false });

    container.addEventListener('touchend', e => {
        if (state !== 'swiping') {
            if (state === 'deciding' || state === 'scrolling') { state = 'idle'; content.style.removeProperty('transition'); }
            return;
        }
        e.stopPropagation();
        const vel = velocity();
        const dir = deltaX > 0 ? 1 : -1;
        const handler = dir > 0 ? handlers.right : handlers.left;
        const fired = handler && (Math.abs(deltaX) >= THRESHOLD || Math.abs(vel) > 0.5);
        if (fired) handler.action();
        release(fired, dir);
    });

    container.addEventListener('touchcancel', () => {
        if (state === 'swiping') release(false, 0);
        state = 'idle';
    });
}

function makeRow(t, showMenu = false, inPlaylist = false, options = {}) {
    const inSuggested = !!options.inSuggested;
    const isAlbumDetail = !inSuggested && currentDetailView && currentDetailView.type === 'album';
    const div = document.createElement('div');
    div.className = 'track';
    div._trackData = t;
    if (isAlbumDetail) div.classList.add('album-track');
    div.dataset.id = t.id;
    if (qIdx >= 0 && queue[qIdx]?.id === t.id) div.classList.add('active');
    if (inPlaylist) div.dataset.inPlaylist = "true";
    if (!inSuggested && currentDetailView && currentDetailView.type === 'artist' && t.artist && currentDetailView.name && t.artist.toLowerCase() !== currentDetailView.name.toLowerCase()) {
        div.classList.add('featured-track');
    }

    const actionsBg = document.createElement('div');
    actionsBg.className = 'track-actions';
    div.appendChild(actionsBg);

    const content = document.createElement('div');
    content.className = 'track-content';

    const thumb = document.createElement('div'); thumb.className = 'thumb';
    const sp = document.createElement('span'); sp.className = 'thumb-icon'; sp.textContent = '\u266A';
    thumb.appendChild(sp);
    thumb.dataset.coverId = t.id;
    if (inSuggested && t.id) {
        loadCover(t.id, thumb);
    } else if (!isAlbumDetail) {
        trackCoverObserver.observe(thumb);
    }

    const info = document.createElement('div'); info.className = 'track-info';
    const ti = document.createElement('div'); ti.className = 'track-title';
    const spanTitle = document.createElement('span');
    spanTitle.textContent = t.title || 'Unknown';
    ti.appendChild(spanTitle);

    const isInLib = isTrackInLibrary(t);
    const isPreviewTrack = t && !isInLib && (String(t.id).startsWith('deezer:') || String(t.id).startsWith('http') || !!t.streamUrl || currentPlaylist?.id === 'smart:charts');
    if (options.showInLibraryBadge) {
        const libBadge = document.createElement('span');
        libBadge.className = 'in-library-badge';
        libBadge.textContent = 'in library';
        ti.appendChild(libBadge);
    } else if (isPreviewTrack) {
        const badge = document.createElement('span');
        badge.className = 'lyrics-picker-item-badge';
        badge.style.marginLeft = '6px';
        badge.style.verticalAlign = 'middle';
        badge.textContent = 'preview';
        ti.appendChild(badge);
    }

    const bars = document.createElement('div');
    bars.className = 'music-bars';
    bars.innerHTML = '<span></span><span></span><span></span>';
    ti.appendChild(bars);
    const ts = document.createElement('div'); ts.className = 'track-sub';
    renderArtistAlbumSub(ts, t, 'track-list');
    info.append(ti, ts);

    const right = document.createElement('div'); right.className = 'track-right';
    if (options.showDuration !== false) {
        const dur = document.createElement('div'); dur.className = 'track-dur'; dur.dataset.id = t.id; dur.textContent = fmt(t.duration);
        right.appendChild(dur);
    }

    if (showMenu && !inPlaylist) {
        const menuBtn = document.createElement('button');
        menuBtn.className = 'track-menu-btn';
        menuBtn.textContent = '\u22EF';
        menuBtn.title = 'Options';
        menuBtn.onclick = e => { e.stopPropagation(); openCtxMenu(e, t, { rowEl: div }); };
        right.appendChild(menuBtn);
    }

    content.append(thumb, info, right);
    div.appendChild(content);

    const singleTapPlay = coarseQuery.matches || isMobile();

    const playHandler = (e) => {
        if (e && e.target && e.target.closest('button, input, a, .interactable')) return;
        if (typeof options.onPlay === 'function') {
            options.onPlay();
        } else if (inSuggested) {
            playTrack(t, options.playList || tracks, typeof options.shuffleOverride === 'boolean' ? options.shuffleOverride : null);
        } else if (inPlaylist && currentPlaylist) {
            const list = currentPlaylist.tracks.map(pt => trackMap.get(pt.trackId) || { id: pt.trackId, title: pt.title, artist: pt.artist, album: pt.album, suffix: pt.suffix || 'flac' }).filter(Boolean);
            playTrack(t, list);
        } else {
            playTrack(t, filtered);
        }
    };

    if (inSuggested) {
        if (!singleTapPlay) {
            div.ondblclick = playHandler;
        } else {
            bindTapActivation(div, playHandler, {
                onLongPress: e => openCtxMenu({ clientX: e.clientX, clientY: e.clientY, stopPropagation() { } }, t, { rowEl: div })
            });
        }
    } else if (!singleTapPlay) {
        div.onmousedown = (e) => {
            if (e.button !== 0) return;
            isSelecting = true;
            if (!e.ctrlKey && !e.metaKey) document.querySelectorAll('.track.selected').forEach(el => el.classList.remove('selected'));
            toggleMode = !div.classList.contains('selected');
            div.classList.toggle('selected', toggleMode);
        };
        div.onmouseenter = () => { if (isSelecting) div.classList.toggle('selected', toggleMode); };
        div.ondblclick = playHandler;
    } else {
        bindTapActivation(div, playHandler, {
            onLongPress: e => openCtxMenu({ clientX: e.clientX, clientY: e.clientY, stopPropagation() { } }, t, { rowEl: div })
        });

        let rowHandlers = {};
        const isSmartPlaylist = currentPlaylist && currentPlaylist.id && currentPlaylist.id.startsWith('smart:');

        rowHandlers.right = {
            action: () => {
                const insertAt = (qIdx >= 0 && qIdx < queue.length) ? qIdx + 1 : queue.length;
                queue.splice(insertAt, 0, tagTrackForParty(t));
                showToast(`Added "${t.title}" to play next`);
                saveQueueState();
                renderQueue();
                schedulePreloadNext();
            },
            icon: SWIPE_ICONS.queue
        };

        if (inPlaylist && !isSmartPlaylist) {
            rowHandlers.left = {
                action: () => {
                    if (currentPlaylist) {
                        removeFromPlaylist(currentPlaylist.id, t.id);
                        showToast(`Removed "${t.title}"`);
                        div.style.opacity = '0.5';
                        setTimeout(() => div.remove(), 300);
                    }
                },
                icon: SWIPE_ICONS.trash
            };
        } else if (!inPlaylist) {
            rowHandlers.left = {
                action: () => openQuickPlaylistMenu(div, t),
                icon: SWIPE_ICONS.playlist
            };
        }
        attachSwipeHandlers(div, content, actionsBg, rowHandlers);
    }
    return div;
}

let _ctxArtistSubmenuCloseTimer = null;
let ctxMenuOpen = false;
let ctxSubmenuOpen = false;
let ctxSubmenuDir = 1;

const ctxMenuSpring = new JamSpring(0, (p) => {
    if (!ctxMenu) return;
    const clamped = Math.max(0, p);
    const s = 0.88 + p * 0.12;
    const y = (1 - p) * -6;
    ctxMenu.style.transform = `translate3d(0, ${y.toFixed(2)}px, 0) scale(${s.toFixed(4)})`;
    ctxMenu.style.opacity = Math.min(1, clamped * 1.45).toFixed(3);
}, { visualDuration: 0.22, bounce: 0.14 });

const ctxSubmenuSpring = new JamSpring(0, (p) => {
    const sub = document.getElementById('ctx-artist-submenu');
    if (!sub) return;
    const clamped = Math.max(0, p);
    const s = 0.90 + p * 0.10;
    const x = (1 - p) * -8 * ctxSubmenuDir;
    sub.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0) scale(${s.toFixed(4)})`;
    sub.style.opacity = Math.min(1, clamped * 1.5).toFixed(3);
}, { visualDuration: 0.20, bounce: 0.14 });

function showAnimatedCtxMenu(clientX, clientY) {
    if (!ctxMenu) return;
    ctxMenuOpen = true;
    ctxMenu.classList.remove('open');
    ctxMenu.style.display = 'block';
    ctxMenu.style.opacity = '0';

    const w = ctxMenu.offsetWidth || 200;
    const h = ctxMenu.offsetHeight || 240;
    const x = typeof clientX === 'number' && isFinite(clientX) ? clientX : 16;
    const y = typeof clientY === 'number' && isFinite(clientY) ? clientY : 16;
    const left = Math.max(10, Math.min(x, window.innerWidth - w - 10));
    const top = Math.max(10, Math.min(y, window.innerHeight - h - 10));
    const originX = Math.max(0, Math.min(w, x - left));
    const originY = Math.max(0, Math.min(h, y - top));

    ctxMenu.style.left = `${left}px`;
    ctxMenu.style.top = `${top}px`;
    ctxMenu.style.transformOrigin = `${originX.toFixed(0)}px ${originY.toFixed(0)}px`;

    let visIdx = 0;
    ctxMenu.querySelectorAll('.ctx-item').forEach(item => {
        if (item.offsetParent !== null) {
            item.style.setProperty('--ctx-delay', `${Math.min(visIdx * 14, 84)}ms`);
            visIdx++;
        } else {
            item.style.removeProperty('--ctx-delay');
        }
    });

    ctxMenuSpring.jump(0);
    void ctxMenu.offsetHeight;
    ctxMenu.classList.add('open');
    ctxMenuSpring.setConfig({ visualDuration: 0.22, bounce: 0.14 });
    ctxMenuSpring.set(1);
}

function openCtxArtistSubmenu(anchorEl) {
    const sub = document.getElementById('ctx-artist-submenu');
    if (!sub || !anchorEl) return;
    if (_ctxArtistSubmenuCloseTimer) {
        clearTimeout(_ctxArtistSubmenuCloseTimer);
        _ctxArtistSubmenuCloseTimer = null;
    }
    const wasVisible = sub.style.display === 'block' && ctxSubmenuSpring.value > 0.02;
    ctxSubmenuOpen = true;
    sub.style.display = 'block';

    const rect = anchorEl.getBoundingClientRect();
    const subW = sub.offsetWidth || 180;
    const subH = sub.offsetHeight || 100;
    let left = rect.right + 4;
    ctxSubmenuDir = 1;
    if (left + subW > window.innerWidth - 10) {
        left = Math.max(10, rect.left - subW - 4);
        ctxSubmenuDir = -1;
    }
    const top = Math.max(10, Math.min(rect.top - 6, window.innerHeight - subH - 10));
    sub.style.left = `${left}px`;
    sub.style.top = `${top}px`;
    sub.style.transformOrigin = ctxSubmenuDir > 0 ? 'left top' : 'right top';

    sub.querySelectorAll('.ctx-item').forEach((item, idx) => {
        item.style.setProperty('--ctx-delay', `${Math.min(idx * 16, 80)}ms`);
    });

    if (!wasVisible) ctxSubmenuSpring.jump(0);
    void sub.offsetHeight;
    sub.classList.add('open');
    anchorEl.classList.add('ctx-submenu-open');
    ctxSubmenuSpring.setConfig({ visualDuration: 0.20, bounce: 0.14 });
    ctxSubmenuSpring.set(1);
}

function closeCtxArtistSubmenu(immediate = false) {
    if (_ctxArtistSubmenuCloseTimer) {
        clearTimeout(_ctxArtistSubmenuCloseTimer);
        _ctxArtistSubmenuCloseTimer = null;
    }
    ctxSubmenuOpen = false;
    const sub = document.getElementById('ctx-artist-submenu');
    const goArtist = document.getElementById('ctx-go-artist');
    if (goArtist) goArtist.classList.remove('ctx-submenu-open');
    if (!sub) return;
    sub.classList.remove('open');
    if (immediate || sub.style.display === 'none' || !sub.style.display) {
        ctxSubmenuSpring.jump(0);
        sub.style.display = 'none';
        return;
    }
    ctxSubmenuSpring.setConfig({ visualDuration: 0.13, bounce: 0 });
    ctxSubmenuSpring.set(0, undefined, () => {
        if (!ctxSubmenuOpen) sub.style.display = 'none';
    });
}

function getKnownLibraryArtists() {
    const map = new Map();
    for (const tr of tracks) {
        const a = (tr.artist || '').trim();
        if (!a) continue;
        const key = a.toLowerCase();
        if (!map.has(key)) map.set(key, a);
    }
    return Array.from(map.values()).sort((a, b) => b.length - a.length);
}

function getTrackArtists(t, excludedArtist = '') {
    if (!t) return [];
    const result = [];
    const seen = new Set();
    const excludedKey = (excludedArtist || '').trim().toLowerCase();

    const addArtist = (raw) => {
        const clean = (raw || '').trim().replace(/^[\s,;&]+|[\s,;&]+$/g, '');
        if (!clean) return;
        const key = clean.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        result.push(clean);
    };

    const primary = (t.artist || '').trim();
    const title = (t.title || '').trim();
    const knownArtists = getKnownLibraryArtists();

    if (primary) {
        addArtist(primary);
    }

    // Match any additional known library artists inside compound primary artist strings (e.g. "Future & Metro Boomin")
    if (primary && /[,&/]|\band\b|\bfeat\.?\b|\bft\.?\b|\bx\b/i.test(primary)) {
        for (const known of knownArtists) {
            if (known.length < 2 || known.toLowerCase() === primary.toLowerCase()) continue;
            const escaped = known.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
            const rx = new RegExp('(?<!\\w)' + escaped + '(?!\\w)', 'i');
            if (rx.test(primary)) addArtist(known);
        }
    }

    // Extract explicit featured clauses from title: (feat. ...), [ft. ...], (with ...), or trailing "feat. ..."
    const featClauses = [];
    const bracketFeatRx = /[\(\[]\s*(?:feat\.?|ft\.?|featuring|with)\s+([^\)\]]+)[\)\]]/gi;
    let m;
    while ((m = bracketFeatRx.exec(title)) !== null) {
        if (m[1]) featClauses.push(m[1].trim());
    }
    if (!featClauses.length) {
        const trailingFeatRx = /(?:^|[\s\-–—])(?:feat\.?|ft\.?|featuring)\s+(.+)$/i;
        const tm = title.match(trailingFeatRx);
        if (tm && tm[1]) {
            featClauses.push(tm[1].replace(/[\(\[].*$/, '').trim());
        }
    }

    for (const clause of featClauses) {
        let remaining = clause;
        // First extract known library artists (longest-first so names like "Tyler, The Creator" stay intact)
        for (const known of knownArtists) {
            if (known.length < 2) continue;
            const escaped = known.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
            const rx = new RegExp('(?<!\\w)' + escaped + '(?!\\w)', 'gi');
            if (rx.test(remaining)) {
                addArtist(known);
                remaining = remaining.replace(rx, ',');
            }
        }
        // Then split any remaining featured artist names not yet primary in library
        remaining
            .split(/\s*(?:,|&|;|\band\b|\bx\b|\bfeat\.?\b|\bft\.?\b|\bwith\b)\s*/i)
            .map(s => s.trim())
            .filter(Boolean)
            .forEach(addArtist);
    }

    // Also match any known library artist credited in the song title (matching "Featured on" behavior)
    if (title) {
        const titleLower = title.toLowerCase();
        for (const known of knownArtists) {
            if (known.length < 2) continue;
            const kl = known.toLowerCase();
            if (seen.has(kl)) continue;
            if (kl === 'future' && titleLower.includes('future nostalgia')) continue;
            const escaped = known.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
            const rx = new RegExp('(?<!\\w)' + escaped + '(?!\\w)', 'i');
            if (rx.test(title)) {
                addArtist(known);
            }
        }
    }

    if (!excludedKey) return result;
    return result.filter(name => name.toLowerCase() !== excludedKey);
}

function closeCtxMenu() {
    closeCtxArtistSubmenu();
    const wasOpen = ctxMenuOpen;
    ctxMenuOpen = false;
    if (ctxMenu) {
        ctxMenu.classList.remove('open');
        if (wasOpen && ctxMenu.style.display !== 'none') {
            ctxMenuSpring.setConfig({ visualDuration: 0.14, bounce: 0 });
            ctxMenuSpring.set(0, undefined, () => {
                if (!ctxMenuOpen && ctxMenu) ctxMenu.style.display = 'none';
            });
        } else {
            ctxMenuSpring.jump(0);
            ctxMenu.style.display = 'none';
        }
    }
    document.body.classList.remove('menu-open');
    if (menuBackdrop) menuBackdrop.style.display = 'none';
    document.querySelectorAll('.track.long-press, .ctx-active').forEach(el => {
        el.classList.remove('long-press', 'ctx-active');
    });
    ctxTrack = null;
    ctxPlaylist = null;
    const quickMenu = document.getElementById('quick-playlist-menu');
    if (quickMenu) quickMenu.remove();
}

async function openQuickPlaylistMenu(trackRow, track) {
    const existing = document.getElementById('quick-playlist-menu');
    if (existing) existing.remove();

    document.body.classList.add('menu-open');
    if (menuBackdrop) menuBackdrop.style.display = 'block';
    trackRow.classList.add('long-press');

    if (playlists.length === 0) await loadPlaylists();

    const menu = document.createElement('div');
    menu.id = 'quick-playlist-menu';
    menu.style.cssText = 'position:fixed;background:var(--surface2);border:1px solid var(--border2);border-radius:10px;padding:6px;z-index:600;min-width:160px;max-width:220px;box-shadow:0 8px 24px rgba(0,0,0,.4)';

    const rect = trackRow.getBoundingClientRect();
    menu.style.left = Math.min(rect.left + 40, window.innerWidth - 220) + 'px';
    menu.style.top = Math.max(10, rect.top - 10) + 'px';

    const header = document.createElement('div');
    header.style.cssText = 'padding:6px 10px 2px;font-size:10px;letter-spacing:0.08em;color:var(--muted);text-transform:uppercase;border-bottom:1px solid var(--border);margin-bottom:4px';
    header.textContent = 'Add to Playlist';
    menu.appendChild(header);

    if (playlists.length === 0) {
        const emptyEl = document.createElement('div');
        emptyEl.style.cssText = 'padding:8px 10px;font-size:12px;color:var(--muted)';
        emptyEl.textContent = 'No playlists yet';
        menu.appendChild(emptyEl);
    } else {
        playlists.forEach(pl => {
            if (pl.id.startsWith('smart:')) return;
            const item = document.createElement('div');
            item.className = 'quick-pl-item';
            item.style.cssText = 'padding:8px 10px;font-size:13px;cursor:pointer;border-radius:6px;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
            item.textContent = pl.name;
            item.onmouseenter = () => item.style.background = 'var(--surface3)';
            item.onmouseleave = () => item.style.background = 'transparent';
            item.ontouchstart = () => item.style.background = 'var(--surface3)';
            item.ontouchend = () => setTimeout(() => item.style.background = 'transparent', 150);
            item.onclick = async () => {
                await addToPlaylist(pl.id, track);
                showToast(`Added "${track.title}" to ${pl.name}`);
                menu.remove();
            };
            menu.appendChild(item);
        });
    }

    const newPl = document.createElement('div');
    newPl.style.cssText = 'padding:8px 10px;font-size:13px;cursor:pointer;border-radius:6px;color:var(--accent);border-top:1px solid var(--border);margin-top:4px;display:flex;align-items:center;gap:6px';
    newPl.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 8v8"/><path d="M8 12h8"/></svg> New Playlist';
    newPl.onclick = () => { pendingPlaylistTrack = track; menu.remove(); openNewPlaylistModal(); };
    menu.appendChild(newPl);
    document.body.appendChild(menu);

    const autoClose = setTimeout(() => menu.remove(), 5000);
    const closeOnTap = e => {
        if (!e.target.closest('#quick-playlist-menu')) {
            menu.remove();
            document.removeEventListener('touchstart', closeOnTap);
            document.removeEventListener('click', closeOnTap);
            clearTimeout(autoClose);
        }
    };
    setTimeout(() => {
        document.addEventListener('touchstart', closeOnTap, { passive: true });
        document.addEventListener('click', closeOnTap);
    }, 100);
}

document.addEventListener('click', e => {
    if (!e.target.closest('#ctx-menu') && !e.target.closest('#ctx-artist-submenu') && !e.target.closest('#quick-playlist-menu')) closeCtxMenu();
});

document.addEventListener('touchstart', e => {
    if (!e.target.closest('#ctx-menu') && !e.target.closest('#ctx-artist-submenu') && !e.target.closest('.track-menu-btn') && !e.target.closest('#quick-playlist-menu')) closeCtxMenu();
}, { passive: true });

let ctxPlaylist = null;
function openPlaylistCtxMenu(e, pl) {
    if (pl && pl.id && pl.id.startsWith('smart:')) return;
    ctxPlaylist = pl;
    document.body.classList.add('menu-open');
    if (menuBackdrop) menuBackdrop.style.display = 'block';

    const trackNameLabel = document.getElementById('ctx-track-name');
    if (trackNameLabel) {
        trackNameLabel.textContent = pl.name || 'Playlist';
        trackNameLabel.style.display = '';
    }

    const trackItems = ['ctx-add-queue', 'ctx-go-artist', 'ctx-go-album', 'ctx-remove-sep', 'ctx-remove-from-playlist', 'ctx-remove-from-queue', 'ctx-edit-metadata', 'ctx-new-playlist', 'ctx-favorite', 'ctx-unfavorite', 'ctx-wishlist', 'ctx-remove-wishlist'];
    trackItems.forEach(id => { const el = document.getElementById(id); if (el) el.style.display = 'none'; });

    if (ctxPlaylists) ctxPlaylists.style.display = 'none';

    if (ctxMenu) {
        const addLabel = Array.from(ctxMenu.querySelectorAll('.ctx-label')).find(el => el.textContent === 'Add to Playlist');
        if (addLabel) addLabel.style.display = 'none';
        ctxMenu.querySelectorAll('.ctx-sep').forEach(sep => sep.style.display = 'none');
    }

    const ctxDeletePlaylist = document.getElementById('ctx-delete-playlist');
    if (ctxDeletePlaylist) {
        ctxDeletePlaylist.style.display = 'flex';
        ctxDeletePlaylist.onclick = () => { closeCtxMenu(); deletePlaylist(pl.id); };
    }

    if (ctxMenu) {
        closeCtxArtistSubmenu(true);
        showAnimatedCtxMenu(e.clientX, e.clientY);
    }
}

function mapWishlistEntryToPlaylistTrack(w) {
    const existing = tracks.find(lt => String(lt.id) === String(w.id));
    if (existing) {
        trackMap.set(existing.id, existing);
        return { trackId: existing.id, title: existing.title, artist: existing.artist, album: existing.album };
    }
    trackMap.set(w.id, w);
    return { trackId: w.id, title: w.title || '', artist: w.artist || '', album: w.album || '' };
}

async function removeTrackFromWishlist(t) {
    let wishlist = [];
    try { wishlist = JSON.parse(localStorage.getItem('jam_wishlist_items') || '[]'); } catch (_) { }
    wishlist = wishlist.filter(item => String(item.id) !== String(t.id));
    localStorage.setItem('jam_wishlist_items', JSON.stringify(wishlist));
    refreshHomeCollectionCard();
    renderPlaylists();
    showToast('Removed from Wishlist');
    if (currentPlaylist && currentPlaylist.id === 'smart:wishlist') {
        const tracksList = wishlist.map(mapWishlistEntryToPlaylistTrack);
        currentPlaylist = { ...currentPlaylist, tracks: tracksList };
        renderPlaylistDetail(currentPlaylist);
    }
    try {
        await fetch('/api/wishlist', {
            method: 'DELETE',
            headers: { ...hget(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: t.id })
        });
    } catch (_) { }
}

function openCtxMenu(e, t, ctxOptions = {}) {
    ctxTrack = t;
    const isFromQueue = typeof ctxOptions.queueIndex === 'number' && ctxOptions.queueIndex >= 0;
    document.body.classList.add('menu-open');
    if (menuBackdrop) menuBackdrop.style.display = 'block';

    document.querySelectorAll('.track.long-press, .ctx-active').forEach(el => {
        el.classList.remove('long-press', 'ctx-active');
    });
    const row = ctxOptions.rowEl
        || (e?.target?.closest ? e.target.closest('.queue-item, .vert-queue-item, .track, .suggested-card') : null)
        || (!isFromQueue ? document.querySelector(`.track[data-id="${t.id}"]`) : null);
    if (row) {
        row.classList.add('ctx-active');
        if (!isFromQueue && row.classList.contains('track')) row.classList.add('long-press');
    }

    const ctxWishlist = document.getElementById('ctx-wishlist');
    const ctxRemoveWishlist = document.getElementById('ctx-remove-wishlist');
    const ctxRemoveFromQueue = document.getElementById('ctx-remove-from-queue');
    const isInLibrary = isTrackInLibrary(t);
    const isUnowned = t && !isInLibrary && (String(t.id).startsWith('deezer:') || String(t.id).startsWith('http') || !!t.streamUrl || !!t.link || currentPlaylist?.id === 'smart:charts' || currentPlaylist?.id === 'smart:wishlist');

    let currentWishlist = [];
    try { currentWishlist = JSON.parse(localStorage.getItem('jam_wishlist_items') || '[]'); } catch (_) { }
    const isWishlisted = t && currentWishlist.some(x => String(x.id) === String(t.id));

    if (isUnowned) {
        ['ctx-add-queue', 'ctx-go-artist', 'ctx-go-album', 'ctx-favorite', 'ctx-unfavorite', 'ctx-new-playlist', 'ctx-remove-from-playlist', 'ctx-remove-sep'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        });
        if (ctxPlaylists) ctxPlaylists.style.display = 'none';
        if (ctxMenu) {
            const addLabel = Array.from(ctxMenu.querySelectorAll('.ctx-label')).find(el => el.textContent === 'Add to Playlist');
            if (addLabel) addLabel.style.display = 'none';
            ctxMenu.querySelectorAll('.ctx-sep').forEach(sep => sep.style.display = 'none');
        }
        if (ctxWishlist && ctxRemoveWishlist) {
            if (isWishlisted || currentPlaylist?.id === 'smart:wishlist') {
                ctxWishlist.style.display = 'none';
                ctxRemoveWishlist.style.display = 'flex';
                ctxRemoveWishlist.onclick = async () => {
                    closeCtxMenu();
                    await removeTrackFromWishlist(t);
                };
            } else {
                ctxWishlist.style.display = 'flex';
                ctxRemoveWishlist.style.display = 'none';
                ctxWishlist.onclick = async () => {
                    closeCtxMenu();
                    const item = {
                        id: t.id,
                        title: t.title || '',
                        artist: t.artist || '',
                        album: t.album || '',
                        coverUrl: t.coverUrl || '',
                        streamUrl: t.streamUrl || '',
                        link: t.link || t.streamUrl || ''
                    };
                    let wishlist = [];
                    try { wishlist = JSON.parse(localStorage.getItem('jam_wishlist_items') || '[]'); } catch (_) { }
                    if (!wishlist.some(x => String(x.id) === String(t.id))) {
                        wishlist.push(item);
                        localStorage.setItem('jam_wishlist_items', JSON.stringify(wishlist));
                        refreshHomeCollectionCard();
                        renderPlaylists();
                    }
                    showToast('Saved to Wishlist');
                    try {
                        const res = await fetch('/api/wishlist', {
                            method: 'POST',
                            headers: { ...hget(), 'Content-Type': 'application/json' },
                            body: JSON.stringify(item)
                        });
                        if (res.ok) {
                            const data = await res.json();
                            if (data.wishlist) localStorage.setItem('jam_wishlist_items', JSON.stringify(data.wishlist));
                        }
                    } catch (_) { }
                };
            }
        }
    } else {
        const trackItems = ['ctx-add-queue', 'ctx-new-playlist', t.starred ? 'ctx-unfavorite' : 'ctx-favorite'];
        trackItems.forEach(id => { const el = document.getElementById(id); if (el) el.style.display = 'flex'; });
        const hideItems = t.starred ? ['ctx-favorite'] : ['ctx-unfavorite'];
        hideItems.forEach(id => { const el = document.getElementById(id); if (el) el.style.display = 'none'; });

        if (ctxPlaylists) ctxPlaylists.style.display = 'block';

        if (ctxMenu) {
            const addLabel = Array.from(ctxMenu.querySelectorAll('.ctx-label')).find(el => el.textContent === 'Add to Playlist');
            if (addLabel) addLabel.style.display = 'block';
            ctxMenu.querySelectorAll('.ctx-sep').forEach(sep => { if (sep.id !== 'ctx-remove-sep') sep.style.display = 'block'; });
        }
        if (ctxWishlist) ctxWishlist.style.display = 'none';
        if (ctxRemoveWishlist) {
            if (isWishlisted || currentPlaylist?.id === 'smart:wishlist') {
                ctxRemoveWishlist.style.display = 'flex';
                ctxRemoveWishlist.onclick = async () => {
                    closeCtxMenu();
                    await removeTrackFromWishlist(t);
                };
            } else {
                ctxRemoveWishlist.style.display = 'none';
            }
        }
    }

    const ctxDeletePlaylist = document.getElementById('ctx-delete-playlist');
    if (ctxDeletePlaylist) ctxDeletePlaylist.style.display = 'none';

    const isTouch = coarseQuery.matches;
    let targetTracks = [];
    if (!isTouch) {
        targetTracks = Array.from(document.querySelectorAll('.track.selected'))
            .map(el => trackMap.get(el.dataset.id))
            .filter(Boolean);
    }
    if (!targetTracks.length || !targetTracks.some(st => st.id === t.id)) targetTracks = [t];

    const trackNameLabel = document.getElementById('ctx-track-name');
    if (trackNameLabel) {
        if (targetTracks.length > 1) {
            trackNameLabel.textContent = `${targetTracks.length} tracks selected`;
            trackNameLabel.style.display = '';
        } else {
            trackNameLabel.style.display = 'none';
        }
    }

    const ctxPlayNext = document.getElementById('ctx-play-next');
    if (ctxPlayNext) {
        ctxPlayNext.onclick = () => {
            const insertAt = (qIdx >= 0 && qIdx < queue.length) ? qIdx + 1 : queue.length;
            queue.splice(insertAt, 0, ...tagTracksForParty(targetTracks));
            showToast(`Playing ${targetTracks.length} track(s) next`);
            saveQueueState();
            renderQueue();
            schedulePreloadNext();
            closeCtxMenu();
        };
    }

    const ctxAddQueue = document.getElementById('ctx-add-queue');
    if (ctxAddQueue) {
        ctxAddQueue.onclick = () => {
            const insertAt = (qIdx >= 0 && qIdx < queue.length) ? qIdx + 1 : queue.length;
            queue.splice(insertAt, 0, ...tagTracksForParty(targetTracks));
            showToast(`Added ${targetTracks.length} track(s) to play next`);
            saveQueueState();
            renderQueue();
            schedulePreloadNext();
            closeCtxMenu();
        };
    }

    if (ctxRemoveFromQueue) {
        if (isFromQueue) {
            ctxRemoveFromQueue.style.display = 'flex';
            ctxRemoveFromQueue.onclick = () => {
                const idxToRemove = ctxOptions.queueIndex;
                closeCtxMenu();
                removeFromQueue(idxToRemove);
                renderVertQueue(true);
            };
        } else {
            ctxRemoveFromQueue.style.display = 'none';
        }
    }

    const ctxRemoveFromPlaylist = document.getElementById('ctx-remove-from-playlist');
    const ctxRemoveSep = document.getElementById('ctx-remove-sep');
    if (ctxRemoveFromPlaylist) {
        if (!isFromQueue && currentPlaylist && !currentPlaylist.id.startsWith('smart:')) {
            if (ctxRemoveSep) ctxRemoveSep.style.display = 'block';
            ctxRemoveFromPlaylist.style.display = 'flex';
            ctxRemoveFromPlaylist.onclick = async () => {
                closeCtxMenu();
                for (const track of targetTracks) await removeFromPlaylist(currentPlaylist.id, track.id);
                showToast(`Removed ${targetTracks.length} song(s)`);
                const updated = await fetchPlaylist(currentPlaylist.id);
                if (updated) { currentPlaylist = updated; renderPlaylistDetail(updated); }
            };
        } else {
            if (ctxRemoveSep) ctxRemoveSep.style.display = 'none';
            ctxRemoveFromPlaylist.style.display = 'none';
        }
    }

    if (ctxPlaylists) {
        ctxPlaylists.innerHTML = '';
        if (playlists.length) {
            playlists.forEach(pl => {
                if (pl.id.startsWith('smart:')) return;
                if (currentPlaylist && String(pl.id) === String(currentPlaylist.id)) return;
                const item = document.createElement('div');
                item.className = 'ctx-item';
                item.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 12H3"/><path d="M16 6H3"/><path d="M16 18H3"/><path d="M18 9v6"/><path d="M15 12h6"/></svg>${pl.name}`;
                item.onclick = async () => {
                    closeCtxMenu();
                    for (const track of targetTracks) await addToPlaylist(pl.id, track);
                    showToast(`Added ${targetTracks.length} song(s) to ${pl.name}`);
                };
                ctxPlaylists.appendChild(item);
            });
        }
    }

    const ctxGoArtist = document.getElementById('ctx-go-artist');
    const ctxArtistSubmenu = document.getElementById('ctx-artist-submenu');
    const ctxGoAlbum = document.getElementById('ctx-go-album');
    const inAlbumDetail = currentDetailView && currentDetailView.type === 'album';
    const inArtistDetail = currentDetailView && currentDetailView.type === 'artist';

    closeCtxArtistSubmenu(true);

    if (ctxGoArtist) {
        const trackArtists = (!isUnowned && targetTracks.length === 1)
            ? getTrackArtists(t, inArtistDetail ? currentDetailView.name : '')
            : [];
        const showArtist = trackArtists.length > 0;
        const hasMultipleArtists = trackArtists.length > 1;

        ctxGoArtist.style.display = showArtist ? 'flex' : 'none';
        ctxGoArtist.classList.toggle('ctx-has-submenu', hasMultipleArtists);
        ctxGoArtist.onmouseenter = null;
        ctxGoArtist.onmouseleave = null;
        ctxGoArtist.onclick = null;

        const navigateToArtist = (artistName) => {
            closeCtxMenu();
            if (isFromQueue) {
                if (typeof closeQueuePanel === 'function') closeQueuePanel();
                if (typeof closeExpandedPlayer === 'function') closeExpandedPlayer();
            }
            openArtistDetail(artistName);
        };

        if (showArtist && !hasMultipleArtists) {
            ctxGoArtist.onclick = () => navigateToArtist(trackArtists[0]);
        } else if (showArtist && hasMultipleArtists && ctxArtistSubmenu) {
            ctxArtistSubmenu.innerHTML = '';
            trackArtists.forEach(artistName => {
                const subItem = document.createElement('div');
                subItem.className = 'ctx-item';
                subItem.textContent = artistName;
                subItem.onclick = (ev) => {
                    ev.stopPropagation();
                    navigateToArtist(artistName);
                };
                ctxArtistSubmenu.appendChild(subItem);
            });

            const openSubmenu = () => {
                openCtxArtistSubmenu(ctxGoArtist);
            };

            const scheduleCloseSubmenu = () => {
                if (_ctxArtistSubmenuCloseTimer) clearTimeout(_ctxArtistSubmenuCloseTimer);
                _ctxArtistSubmenuCloseTimer = setTimeout(() => {
                    closeCtxArtistSubmenu();
                }, 140);
            };

            ctxGoArtist.onmouseenter = () => {
                if (!coarseQuery.matches) openSubmenu();
            };
            ctxGoArtist.onmouseleave = () => {
                if (!coarseQuery.matches) scheduleCloseSubmenu();
            };
            ctxArtistSubmenu.onmouseenter = () => {
                if (_ctxArtistSubmenuCloseTimer) {
                    clearTimeout(_ctxArtistSubmenuCloseTimer);
                    _ctxArtistSubmenuCloseTimer = null;
                }
            };
            ctxArtistSubmenu.onmouseleave = () => {
                if (!coarseQuery.matches) scheduleCloseSubmenu();
            };
            ctxGoArtist.onclick = (ev) => {
                ev.stopPropagation();
                if (ctxArtistSubmenu.classList.contains('open')) {
                    closeCtxArtistSubmenu();
                } else {
                    openSubmenu();
                }
            };
        }
    }

    if (ctxGoAlbum) {
        const showAlbum = !isUnowned && targetTracks.length === 1 && !inAlbumDetail && !!t.album;
        ctxGoAlbum.style.display = showAlbum ? 'flex' : 'none';
        if (showAlbum) {
            ctxGoAlbum.onclick = () => {
                closeCtxMenu();
                if (isFromQueue) {
                    if (typeof closeQueuePanel === 'function') closeQueuePanel();
                    if (typeof closeExpandedPlayer === 'function') closeExpandedPlayer();
                }
                openAlbumDetail(t.album);
            };
        }
    }

    if (ctxMenu) {
        showAnimatedCtxMenu(e.clientX, e.clientY);
    }
}

const ctxNewPlaylist = document.getElementById('ctx-new-playlist');
if (ctxNewPlaylist) ctxNewPlaylist.onclick = () => { pendingPlaylistTrack = ctxTrack; closeCtxMenu(); openNewPlaylistModal(); };

async function loadPlaylists() {
    try {
        const customPlaylists = await Navidrome.getPlaylists();
        playlists = [...customPlaylists, ...SMART_PLAYLISTS];
        renderPlaylists();
    } catch (e) { console.error("Failed to load playlists", e); }
}

function getSmartPlaylistFirstTrackArtist(pl) {
    if (pl.coverArtist) return pl.coverArtist;
    if (pl.id === 'smart:random') {
        const savedDaily = localStorage.getItem('jam_daily_mix_tracks');
        if (savedDaily) {
            try {
                const ids = JSON.parse(savedDaily);
                if (ids && ids.length > 0) {
                    const firstTrack = trackMap.get(ids[0]);
                    if (firstTrack) return firstTrack.artist;
                }
            } catch (e) { }
        }
    } else if (pl.id.startsWith('smart:genre:')) {
        const mixId = pl.id.split(':').pop();
        const cacheKey = `jam_smart_mix_${mixId}_tracks_v3`;
        const saved = localStorage.getItem(cacheKey);
        if (saved) {
            try {
                const ids = JSON.parse(saved);
                if (ids && ids.length > 0) {
                    const firstTrack = trackMap.get(ids[0]);
                    if (firstTrack) return firstTrack.artist;
                }
            } catch (e) { }
        }
    }
    return null;
}

function renderPlaylistCard(pl) {
    const isSmart = pl.id.startsWith('smart:');
    const card = document.createElement('div');
    card.className = 'playlist-card' + (isSmart ? ' smart-playlist-card' : '');
    card.dataset.id = pl.id;

    let iconSymbol = '♫';
    if (pl.id === 'smart:favorites') iconSymbol = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><path d="M0 0h24v24H0z" fill="none"/><path fill="currentColor" d="m5.825 21l1.625-7.025L2 9.25l7.2-.625L12 2l2.8 6.625l7.2.625l-5.45 4.725L18.175 21L12 17.275z"/></svg>';
    else if (pl.id === 'smart:recent') iconSymbol = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><path d="M0 0h24v24H0z" fill="none"/><path fill="currentColor" d="M13.5 8H12v5l4.28 2.54l.72-1.21l-3.5-2.08zM13 3a9 9 0 0 0-9 9H1l3.96 4.03L9 12H6a7 7 0 0 1 7-7a7 7 0 0 1 7 7a7 7 0 0 1-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.9 8.9 0 0 0 13 21a9 9 0 0 0 9-9a9 9 0 0 0-9-9"/></svg>';
    else if (pl.id === 'smart:newest') iconSymbol = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><path d="M0 0h24v24H0z" fill="none"/><path fill="currentColor" d="m21.45 11.11l-3-1.5l-2.7-1.35l-1.35-2.7l-1.5-3c-.34-.68-1.45-.68-1.79 0l-1.5 3l-1.35 2.7l-2.7 1.35l-3 1.5c-.34.17-.55.52-.55.89s.21.72.55.89l3 1.5l2.7 1.35l1.35 2.7l1.5 3c.17.34.52.55.89.55s.73-.21.89-.55l1.5-3l1.35-2.7l2.7-1.35l3-1.5c.34-.17.55-.52.55-.89s-.21-.72-.55-.89Zm-3.89 1.5l-.84.42l-2.16 1.08l-.3.15l-.15.3L12 18.77l-2.11-4.21l-.15-.3l-.3-.15l-2.16-1.08l-.84-.42L5.23 12l1.21-.61l.84-.42l2.16-1.08l.3-.15l.15-.3L12 5.23l2.11 4.21l.15.3l.3.15l2.16 1.08l.84.42l1.21.61z"/></svg>';
    else if (pl.id === 'smart:charts') iconSymbol = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><path fill="none" d="M0 0h24v24H0z"/><path fill="currentColor" d="M16 6l2.29 2.29-4.88 4.88-4-4L2 16.59 3.41 18l6-6 4 4 6.3-6.29L22 12V6z"/></svg>';
    else if (pl.id === 'smart:wishlist') iconSymbol = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><path fill="none" d="M0 0h24v24H0z"/><path fill="currentColor" d="M17 3H7c-1.1 0-1.99.9-1.99 2L5 21l7-3 7 3V5c0-1.1-.9-2-2-2z"/></svg>';
    else if (pl.id === 'smart:random') iconSymbol = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 512 512"><path d="M0 0h512v512H0z" fill="none"/><path fill="currentColor" fill-rule="evenodd" d="M465.023 135.32L376.68 465.023L46.977 376.68L135.32 46.977zM317.08 316.538c-17.071-4.574-34.618 5.557-39.192 22.627c-4.574 17.07 5.556 34.618 22.627 39.192s34.618-5.556 39.192-22.627s-5.557-34.618-22.627-39.192m-52.798-91.448c-17.07-4.574-34.617 5.557-39.192 22.628c-4.574 17.07 5.557 34.618 22.628 39.192s34.617-5.557 39.192-22.628c4.574-17.07-5.557-34.617-22.628-39.192m-52.797-91.447c-17.071-4.574-34.618 5.556-39.192 22.627s5.557 34.618 22.627 39.192c17.071 4.574 34.618-5.556 39.192-22.627s-5.556-34.618-22.627-39.192"/></svg>';
    else if (pl.id.startsWith('smart:genre:')) iconSymbol = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><path d="M0 0h24v24H0z" fill="none"/><path fill="currentColor" d="M12 3v10.55c-.59-.34-1.27-.55-2-.55c-2.21 0-4 1.79-4 4s1.79 4 4 4s4-1.79 4-4V7h4V3h-6z"/></svg>';

    const isSmartMix = pl.id === 'smart:random' || pl.id.startsWith('smart:genre:');

    let playlistIconHtml = '\u266B';
    if (isSmartMix) {
        const mixId = pl.id.split(':').pop();
        playlistIconHtml = `
            <img class="smart-playlist-cover-img" style="width:100%;height:100%;object-fit:cover;border-radius:6px;z-index:0;position:absolute;inset:0;" />
            <div class="smart-playlist-cover-overlay" data-mix-id="${mixId}" style="position:absolute;inset:0;z-index:1;border-radius:6px;"></div>
        `;
    } else if (pl.image) {
        playlistIconHtml = `<img src="${pl.image}" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';" style="width:100%;height:100%;object-fit:cover;border-radius:6px;" />` +
            `<span style="display:none;font-size:20px;color:var(--accent);align-items:center;justify-content:center;width:100%;height:100%;">${iconSymbol}</span>`;
    } else if (isSmart) {
        playlistIconHtml = `<span style="font-size:20px;color:var(--accent);display:flex;align-items:center;justify-content:center;">${iconSymbol}</span>`;
    }

    const deleteBtnHtml = isSmart ? '' : '<button class="playlist-del" title="Delete">\u2715</button>';
    const isWishlistPl = pl.id === 'smart:wishlist';
    const plCountVal = isWishlistPl ? getWishlistCount() : (pl.tracks ? pl.tracks.length : 0);
    const countHtml = (!isSmart || isWishlistPl) ? `<div class="playlist-count">${plCountVal} song${plCountVal !== 1 ? 's' : ''}</div>` : '';

    card.innerHTML = '<div class="playlist-icon" style="position:relative;overflow:hidden;display:flex;align-items:center;justify-content:center;">' + playlistIconHtml + '</div><div class="playlist-info"><div class="playlist-name">' + pl.name + '</div>' + countHtml + '</div>' + deleteBtnHtml;

    if (isSmartMix) {
        setTimeout(() => {
            const imgEl = card.querySelector('.smart-playlist-cover-img');
            if (imgEl) {
                const artistName = getSmartPlaylistFirstTrackArtist(pl);
                if (artistName) {
                    loadArtistImage(artistName, imgEl);
                } else {
                    const parent = imgEl.parentElement;
                    if (parent) {
                        parent.innerHTML = `<span style="font-size:20px;color:var(--accent);display:flex;align-items:center;justify-content:center;">${iconSymbol}</span>`;
                    }
                }
            }
        }, 0);
    }

    if (!isSmart) {
        card.querySelector('.playlist-del').onclick = e => { e.stopPropagation(); deletePlaylist(pl.id) };
    }
    bindTapActivation(card, () => openPlaylistDetail(pl), {
        onLongPress: (e) => {
            if (!isSmart) {
                openPlaylistCtxMenu({ clientX: e.clientX, clientY: e.clientY, stopPropagation() { } }, pl);
            }
        }
    });
    playlistsContainer.appendChild(card);
}

function renderPlaylists() {
    if (!playlistsContainer) return;
    playlistsContainer.innerHTML = '';
    if (!playlists.length) {
        playlistsContainer.innerHTML = '<div style="padding:40px 16px;text-align:center;color:var(--muted);font-size:14px">No playlists yet</div>';
        return;
    }

    const smartList = playlists.filter(pl => pl.id.startsWith('smart:'));
    const customList = playlists.filter(pl => !pl.id.startsWith('smart:'));

    customList.forEach(pl => renderPlaylistCard(pl));
    smartList.forEach(pl => renderPlaylistCard(pl));
    refreshHomeCollectionCard();
}

let playlistDetailReqSeq = 0;

async function openPlaylistDetail(pl, isGoingBack = false) {
    if (!pl) return;
    if (!isGoingBack && currentDetailView?.type === 'playlist' && currentPlaylist?.id === pl.id) {
        const main = document.getElementById('main');
        if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
        return;
    }
    const reqSeq = ++playlistDetailReqSeq;
    const isSmartMix = pl.id === 'smart:random' || pl.id.startsWith('smart:genre:');
    saveScroll();

    if (!isGoingBack && !currentDetailView) {
        detailReturnTab = getActiveTopTab();
    }
    if (!isGoingBack && currentDetailView) {
        if (currentDetailView.type === 'playlist') {
            detailViewHistory.push({
                type: 'playlist',
                id: currentPlaylist?.id || currentDetailView.id || '',
                name: currentDetailView.name,
                playlist: currentPlaylist || currentDetailView.playlist || null
            });
        } else {
            detailViewHistory.push({ type: currentDetailView.type, name: currentDetailView.name });
        }
    }

    clearTrackListView();
    clearSearchInputs(true);
    const suggestedSection = document.getElementById('suggested-section');
    if (suggestedSection) suggestedSection.style.display = 'block';

    currentPlaylist = pl;
    currentDetailView = { type: 'playlist', id: pl.id, name: pl.name, playlist: pl };
    pendingPlaylistRowEntrance = reducedMotionQuery.matches ? null : String(pl.id || '');
    clearDetailAdaptiveBackground();
    document.body.classList.add('detail-view');
    document.body.classList.remove('album-detail-view');

    const viewLibrary = document.getElementById('view-library');
    const viewCatalog = document.getElementById('view-catalog');
    if (viewLibrary) viewLibrary.classList.remove('active');
    if (viewCatalog) viewCatalog.classList.remove('active');
    const viewPlaylists = document.getElementById('view-playlists');
    if (viewPlaylists) viewPlaylists.classList.add('active');

    if (playlistsListView) playlistsListView.style.display = 'none';
    if (playlistDetail) playlistDetail.classList.add('active');
    const plName = playlistDetail ? playlistDetail.querySelector('#playlist-detail-name') : null;
    if (plName) {
        plName.style.display = '';
        plName.textContent = pl.name;
    }

    const plCover = playlistDetail ? playlistDetail.querySelector('#playlist-detail-cover') : null;
    let iconSymbol = '♫';
    if (pl.id === 'smart:favorites') iconSymbol = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><path d="M0 0h24v24H0z" fill="none"/><path fill="currentColor" d="m5.825 21l1.625-7.025L2 9.25l7.2-.625L12 2l2.8 6.625l7.2.625l-5.45 4.725L18.175 21L12 17.275z"/></svg>';
    else if (pl.id === 'smart:recent') iconSymbol = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><path d="M0 0h24v24H0z" fill="none"/><path fill="currentColor" d="M13.5 8H12v5l4.28 2.54l.72-1.21l-3.5-2.08zM13 3a9 9 0 0 0-9 9H1l3.96 4.03L9 12H6a7 7 0 0 1 7-7a7 7 0 0 1 7 7a7 7 0 0 1-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.9 8.9 0 0 0 13 21a9 9 0 0 0 9-9a9 9 0 0 0-9-9"/></svg>';
    else if (pl.id === 'smart:newest') iconSymbol = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><path d="M0 0h24v24H0z" fill="none"/><path fill="currentColor" d="m21.45 11.11l-3-1.5l-2.7-1.35l-1.35-2.7l-1.5-3c-.34-.68-1.45-.68-1.79 0l-1.5 3l-1.35 2.7l-2.7 1.35l-3 1.5c-.34.17-.55.52-.55.89s.21.72.55.89l3 1.5l2.7 1.35l1.35 2.7l1.5 3c.17.34.52.55.89.55s.73-.21.89-.55l1.5-3l1.35-2.7l2.7-1.35l3-1.5c.34-.17.55-.52.55-.89s-.21-.72-.55-.89Zm-3.89 1.5l-.84.42l-2.16 1.08l-.3.15l-.15.3L12 18.77l-2.11-4.21l-.15-.3l-.3-.15l-2.16-1.08l-.84-.42L5.23 12l1.21-.61l.84-.42l2.16-1.08l.3-.15l.15-.3L12 5.23l2.11 4.21l.15.3l.3.15l2.16 1.08l.84.42l1.21.61z"/></svg>';
    else if (pl.id === 'smart:charts') iconSymbol = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><path fill="none" d="M0 0h24v24H0z"/><path fill="currentColor" d="M16 6l2.29 2.29-4.88 4.88-4-4L2 16.59 3.41 18l6-6 4 4 6.3-6.29L22 12V6z"/></svg>';
    else if (pl.id === 'smart:wishlist') iconSymbol = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24"><path fill="none" d="M0 0h24v24H0z"/><path fill="currentColor" d="M17 3H7c-1.1 0-1.99.9-1.99 2L5 21l7-3 7 3V5c0-1.1-.9-2-2-2z"/></svg>';
    else if (pl.id === 'smart:random') iconSymbol = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 512 512"><path d="M0 0h512v512H0z" fill="none"/><path fill="currentColor" fill-rule="evenodd" d="M465.023 135.32L376.68 465.023L46.977 376.68L135.32 46.977zM317.08 316.538c-17.071-4.574-34.618 5.557-39.192 22.627c-4.574 17.07 5.556 34.618 22.627 39.192s34.618-5.556 39.192-22.627s-5.557-34.618-22.627-39.192m-52.798-91.448c-17.07-4.574-34.617 5.557-39.192 22.628c-4.574 17.07 5.557 34.618 22.628 39.192s34.617-5.557 39.192-22.628c4.574-17.07-5.557-34.617-22.628-39.192m-52.797-91.447c-17.071-4.574-34.618 5.556-39.192 22.627s5.557 34.618 22.627 39.192c17.071 4.574 34.618-5.556 39.192-22.627s-5.556-34.618-22.627-39.192"/></svg>';

    const isSmart = pl.id.startsWith('smart:');

    if (plCover) {
        if (isSmartMix) {
            const mixId = pl.id.split(':').pop();
            plCover.innerHTML = `
                <img class="smart-playlist-cover-img" style="width:100%;height:100%;object-fit:cover;border-radius:8px;z-index:0;position:absolute;inset:0;" />
                <div class="smart-playlist-cover-overlay" data-mix-id="${mixId}" style="position:absolute;inset:0;z-index:1;"></div>
            `;
            const imgEl = plCover.querySelector('.smart-playlist-cover-img');
            const artistName = getSmartPlaylistFirstTrackArtist(pl);
            if (artistName) {
                loadArtistImage(artistName, imgEl);
            } else {
                plCover.innerHTML = `<span style="font-size:100px;color:var(--accent);display:flex;align-items:center;justify-content:center;">${iconSymbol}</span>`;
            }
        } else if (pl.image) {
            plCover.innerHTML = `<img crossorigin="anonymous" src="${pl.image}" style="width:100%;height:100%;object-fit:cover;border-radius:8px;" />` +
                `<span style="display:none;font-size:100px;color:var(--accent);align-items:center;justify-content:center;width:100%;height:100%;">${iconSymbol}</span>`;
            const plImg = plCover.querySelector('img');
            if (plImg) {
                plImg.onerror = () => {
                    plImg.style.display = 'none';
                    if (plImg.nextElementSibling) plImg.nextElementSibling.style.display = 'flex';
                    clearDetailAdaptiveBackground();
                };
                if (!isSmart) applyDetailAdaptiveBackground(plImg);
            }
        } else if (isSmart) {
            plCover.innerHTML = `<span style="font-size:100px;color:var(--accent);display:flex;align-items:center;justify-content:center;">${iconSymbol}</span>`;
        } else {
            plCover.innerHTML = '\u266B';
        }
    }

    const showCount = !isSmart || pl.id === 'smart:favorites' || pl.id === 'smart:wishlist';
    const plCountEl = playlistDetail ? playlistDetail.querySelector('#playlist-detail-count') : null;
    if (plCountEl) {
        plCountEl.style.display = showCount ? '' : 'none';
    }
    const hideShuffleAndQueue = pl.id === 'smart:charts' || pl.id === 'smart:wishlist' || pl.id === 'smart:recent';
    const plPlayBtnEl = document.getElementById('playlist-play-btn');
    if (plPlayBtnEl) {
        plPlayBtnEl.style.display = hideShuffleAndQueue ? 'none' : '';
    }
    const plDetailShuffleBtnEl = document.getElementById('playlist-detail-shuffle-btn');
    if (plDetailShuffleBtnEl) {
        plDetailShuffleBtnEl.style.display = hideShuffleAndQueue ? 'none' : '';
    }
    const plEditBtn = document.getElementById('playlist-edit-btn');
    if (plEditBtn) {
        plEditBtn.style.display = isSmart ? 'none' : '';
    }
    const plSearchBtn = document.getElementById('playlist-search-btn');
    if (plSearchBtn) {
        plSearchBtn.style.display = (pl.id === 'smart:wishlist') ? '' : 'none';
    }
    if (playlistDetail) {
        playlistDetail.classList.toggle('is-smart', isSmart);
    }
    const headerTitle = document.getElementById('header-title');
    if (headerTitle) headerTitle.textContent = pl.name;

    renderPlaylistDetail(pl.id === 'smart:charts' ? { ...pl, isLoading: true } : pl);
    restoreScroll();
    animateViewTransition(playlistDetail || document.getElementById('view-playlists'), isGoingBack ? 'back' : 'detail-in');
    notifyNativeDetailView(true, pl.name, 'playlist');

    try {
        let fullPl;
        if (pl.id === 'smart:favorites') {
            const tracksList = await Navidrome.getFavorites();
            fullPl = { ...pl, tracks: tracksList.map(t => ({ trackId: t.id, title: t.title, artist: t.artist, album: t.album })) };
        } else if (pl.id === 'smart:recent') {
            const tracksList = (await Navidrome.getRecentlyPlayed()).filter(t => !_activelyPlayingTrackId || String(t.id) !== String(_activelyPlayingTrackId));
            fullPl = { ...pl, tracks: tracksList.map(t => ({ trackId: t.id, title: t.title, artist: t.artist, album: t.album })) };
        } else if (pl.id === 'smart:newest') {
            const tracksList = await Navidrome.getRecentlyAdded();
            fullPl = { ...pl, tracks: tracksList.map(t => ({ trackId: t.id, title: t.title, artist: t.artist, album: t.album })) };
        } else if (pl.id === 'smart:charts') {
            try {
                const res = await fetch('/api/chart', { headers: hget() });
                if (res.ok) {
                    const data = await res.json();
                    const deezerTracks = data.data || [];
                    if (!deezerTracks.length) {
                        throw new Error('No chart data');
                    }

                    const appleIds = deezerTracks.map(t => t.id).filter(id => id && /^\d+$/.test(String(id)));
                    if (appleIds.length > 0) {
                        try {
                            const itunesRes = await fetch(`https://itunes.apple.com/lookup?id=${appleIds.join(',')}&country=us`);
                            if (itunesRes.ok) {
                                const itunesData = await itunesRes.json();
                                const itunesMap = new Map();
                                for (const item of (itunesData.results || [])) {
                                    if (item.trackId) itunesMap.set(String(item.trackId), item);
                                }
                                for (const t of deezerTracks) {
                                    const item = itunesMap.get(String(t.id));
                                    if (item) {
                                        if (item.previewUrl) t.preview = item.previewUrl;
                                        if (item.trackTimeMillis) t.duration = Math.round(item.trackTimeMillis / 1000);
                                        if (item.collectionName && (!t.album || !t.album.title)) {
                                            t.album = t.album || {};
                                            t.album.title = item.collectionName;
                                        }
                                        if (item.artworkUrl100 && (!t.album || !t.album.cover_medium)) {
                                            t.album = t.album || {};
                                            const art500 = item.artworkUrl100.replace(/\/\d+x\d+bb\./, '/500x500bb.');
                                            t.album.cover = art500;
                                            t.album.cover_medium = art500;
                                        }
                                    }
                                }
                            }
                        } catch (_) { }
                    }

                    const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\(.*?\)|\[.*?\]/g, '').replace(/[^a-z0-9]/g, '').trim();

                    const localTrackLookup = new Map();
                    const localByTitle = new Map();
                    for (const t of tracks) {
                        const nTitle = norm(t.title);
                        const nArtist = norm(t.artist);
                        const key = `${nTitle}|${nArtist}`;
                        if (key && !localTrackLookup.has(key)) {
                            localTrackLookup.set(key, t);
                        }
                        if (nTitle) {
                            let titleList = localByTitle.get(nTitle);
                            if (!titleList) {
                                titleList = [];
                                localByTitle.set(nTitle, titleList);
                            }
                            titleList.push({ track: t, normArtist: nArtist });
                        }
                    }

                    const tracksList = deezerTracks.map(t => {
                        const dTitle = norm(t.title);
                        const dArtist = norm(t.artist?.name);
                        const key = `${dTitle}|${dArtist}`;

                        let matchedLocal = localTrackLookup.get(key);
                        if (!matchedLocal && dTitle) {
                            const candidates = localByTitle.get(dTitle);
                            if (candidates) {
                                const found = candidates.find(c => c.normArtist.includes(dArtist) || dArtist.includes(c.normArtist));
                                if (found) matchedLocal = found.track;
                            }
                        }

                        if (matchedLocal) {
                            return { trackId: matchedLocal.id, title: matchedLocal.title, artist: matchedLocal.artist, album: matchedLocal.album };
                        }

                        const trackObj = {
                            id: t.preview || `deezer:${t.id}`,
                            title: t.title || '',
                            artist: t.artist?.name || '',
                            album: t.album?.title || '',
                            duration: t.duration || 0,
                            coverUrl: t.album?.cover_medium || t.album?.cover || '',
                            streamUrl: t.preview || '',
                            suffix: 'mp3'
                        };
                        trackMap.set(trackObj.id, trackObj);
                        return { trackId: trackObj.id, title: trackObj.title, artist: trackObj.artist, album: trackObj.album };
                    });
                    fullPl = { ...pl, tracks: tracksList };
                } else {
                    fullPl = { ...pl, tracks: [], error: true };
                }
            } catch (_) {
                fullPl = { ...pl, tracks: [], error: true };
            }
        } else if (pl.id === 'smart:wishlist') {
            let savedWishlist = [];
            try {
                const res = await fetch('/api/wishlist', { headers: hget() });
                if (res.ok) {
                    savedWishlist = await res.json();
                    localStorage.setItem('jam_wishlist_items', JSON.stringify(savedWishlist));
                } else {
                    savedWishlist = JSON.parse(localStorage.getItem('jam_wishlist_items') || '[]');
                }
            } catch (_) {
                try { savedWishlist = JSON.parse(localStorage.getItem('jam_wishlist_items') || '[]'); } catch (_) { }
            }
            const tracksList = savedWishlist.map(mapWishlistEntryToPlaylistTrack);
            fullPl = { ...pl, tracks: tracksList };
        } else if (pl.id === 'smart:random') {
            let mixTrackIds = [];
            const savedDaily = localStorage.getItem('jam_daily_mix_tracks');
            const savedDailyTime = localStorage.getItem('jam_daily_mix_time');
            const now = Date.now();
            if (savedDaily && savedDailyTime && now - parseInt(savedDailyTime, 10) < 86400000) {
                try { mixTrackIds = JSON.parse(savedDaily); } catch (e) { }
            }
            let tracksList;
            if (mixTrackIds.length) {
                tracksList = mixTrackIds.map(id => trackMap.get(id)).filter(Boolean);
            } else {
                const fetchedList = await Navidrome.getRandomDiscovery();
                tracksList = fetchedList.slice(0, 20);
                localStorage.setItem('jam_daily_mix_tracks', JSON.stringify(tracksList.map(t => t.id)));
                localStorage.setItem('jam_daily_mix_time', now.toString());
            }
            fullPl = { ...pl, tracks: tracksList.map(t => ({ trackId: t.id, title: t.title, artist: t.artist, album: t.album })) };
        } else if (pl.id.startsWith('smart:genre:')) {
            const mixId = pl.id.split(':').pop();
            const mixTrackIds = generateSmartGenreMix(mixId);
            const tracksList = mixTrackIds.map(id => trackMap.get(id)).filter(Boolean);
            fullPl = { ...pl, tracks: tracksList.map(t => ({ trackId: t.id, title: t.title, artist: t.artist, album: t.album })) };
        } else {
            fullPl = await fetchPlaylist(pl.id);
        }

        if (fullPl) {
            currentPlaylist = fullPl;
            const idx = playlists.findIndex(p => p.id === pl.id);
            if (reqSeq !== playlistDetailReqSeq || !currentPlaylist || currentPlaylist.id !== pl.id) return;
            if (!fullPl.error && idx !== -1) playlists[idx] = fullPl;
            renderPlaylistDetail(fullPl, { fromInitialLoad: true });
            if (isSmartMix && plCover) {
                const firstPt = fullPl.tracks[0];
                const firstTrack = firstPt ? trackMap.get(firstPt.trackId) : null;
                const artistName = fullPl.coverArtist || getSmartPlaylistFirstTrackArtist(fullPl) || (firstTrack ? firstTrack.artist : '');
                if (artistName) {
                    const mixId = fullPl.id.split(':').pop();
                    plCover.innerHTML = `
                        <img class="smart-playlist-cover-img" style="width:100%;height:100%;object-fit:cover;border-radius:8px;z-index:0;position:absolute;inset:0;" />
                        <div class="smart-playlist-cover-overlay" data-mix-id="${mixId}" style="position:absolute;inset:0;z-index:1;"></div>
                    `;
                    const imgEl = plCover.querySelector('.smart-playlist-cover-img');
                    loadArtistImage(artistName, imgEl);
                }
            }
        } else {
            if (reqSeq !== playlistDetailReqSeq || !currentPlaylist || currentPlaylist.id !== pl.id) return;
            if (pl.id === 'smart:charts') {
                renderPlaylistDetail({ ...pl, tracks: [], error: true });
            } else {
                renderPlaylistDetail({ ...pl, tracks: [] });
                showToast('Failed to load playlist songs');
            }
        }
    } catch (e) {
        console.error("Failed to load playlist tracks", e);
        if (reqSeq === playlistDetailReqSeq && currentPlaylist && currentPlaylist.id === pl.id) {
            if (pl.id === 'smart:charts') {
                renderPlaylistDetail({ ...pl, tracks: [], error: true });
            } else {
                renderPlaylistDetail({ ...pl, tracks: [] });
                showToast('Failed to load playlist songs');
            }
        }
    }
}

function closePlaylistDetail() {
    closeDetailView(false);
}

function normalizeMatchText(s) {
    return (s || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\([^)]*\)|\[[^\]]*\]/g, '')
        .replace(/[^a-z0-9]/g, '')
        .trim();
}

function findLibraryMatch(title, artist) {
    const tNorm = normalizeMatchText(title);
    const aNorm = normalizeMatchText(artist);
    if (!tNorm || !aNorm) return null;
    return tracks.find(lt => {
        const ltTitle = normalizeMatchText(lt.title);
        const ltArtist = normalizeMatchText(lt.artist);
        if (!ltTitle || !ltArtist) return false;
        const titleMatch = ltTitle === tNorm || tNorm.includes(ltTitle) || ltTitle.includes(tNorm);
        const artistMatch = ltArtist === aNorm || aNorm.includes(ltArtist) || ltArtist.includes(aNorm);
        return titleMatch && artistMatch;
    }) || null;
}

function findWishlistLibraryMatch(title, artist, album) {
    const tNorm = normalizeMatchText(title);
    const aNorm = normalizeMatchText(artist);
    const alNorm = normalizeMatchText(album);
    if (!tNorm || !aNorm) return null;
    return tracks.find(lt => {
        const ltTitle = normalizeMatchText(lt.title);
        const ltArtist = normalizeMatchText(lt.artist);
        if (!ltTitle || !ltArtist) return false;
        const titleMatch = ltTitle === tNorm || tNorm.includes(ltTitle) || ltTitle.includes(tNorm);
        const artistMatch = ltArtist === aNorm || aNorm.includes(ltArtist) || ltArtist.includes(aNorm);
        if (!titleMatch || !artistMatch) return false;
        if (!alNorm) return true;
        const ltAlbum = normalizeMatchText(lt.album);
        if (!ltAlbum) return false;
        return ltAlbum === alNorm || alNorm.includes(ltAlbum) || ltAlbum.includes(alNorm);
    }) || null;
}

function renderPlaylistDetail(pl, opts = {}) {
    const plCount = playlistDetail ? playlistDetail.querySelector('#playlist-detail-count') : null;
    const isSmart = pl.id.startsWith('smart:');
    const isWishlist = pl.id === 'smart:wishlist';
    const isHits = pl.id === 'smart:charts';
    const showCount = !isSmart || pl.id === 'smart:favorites' || isWishlist;
    if (plCount) {
        plCount.style.display = showCount ? '' : 'none';
    }
    const container = playlistDetail ? playlistDetail.querySelector('#playlist-tracks') : null;
    if (!container) return;

    if (pl.isLoading || (isHits && (!pl.tracks || !pl.tracks.length) && !pl.error)) {
        if (plCount) plCount.textContent = '';
        container.dataset.renderedSig = '';
        container.innerHTML = '<div style="padding:48px 16px;display:flex;align-items:center;justify-content:center;"><div class="spinner"></div></div>';
        return;
    }

    if (pl.error) {
        if (plCount) plCount.textContent = '';
        container.dataset.renderedSig = '';
        const isMobileEnv = isMobile() || (window.Capacitor && (window.Capacitor.getPlatform?.() === 'ios' || window.Capacitor.isNativePlatform?.()));
        const msg = isMobileEnv ? 'Error. Please restart the app' : 'Error. Please refresh the page';
        container.innerHTML = `<div style="padding:40px 16px;text-align:center;color:var(--muted);font-size:14px">${msg}</div>`;
        return;
    }

    if (plCount) plCount.textContent = showCount ? (pl.tracks.length + ' song' + (pl.tracks.length !== 1 ? 's' : '')) : '';
    if (!pl.tracks.length) {
        container.dataset.renderedSig = '';
        container.innerHTML = '<div style="padding:32px 16px;text-align:center;color:var(--muted);font-size:14px">No songs yet</div>';
        return;
    }
    if (pl.tracks.length && pl.tracks[0] === undefined) {
        container.dataset.renderedSig = '';
        container.innerHTML = '<div style="padding:32px 16px;text-align:center;color:var(--muted);font-size:14px;display:flex;align-items:center;justify-content:center;gap:8px;"><div class="spinner"></div>Loading songs...</div>';
        return;
    }

    const renderedSig = `${pl.id || ''}:${pl.tracks.map(pt => pt?.trackId || '').join(',')}`;
    if (opts.fromInitialLoad
        && container.dataset.renderedReqSeq === String(playlistDetailReqSeq)
        && container.dataset.renderedSig === renderedSig
        && container.children.length > 0) {
        return;
    }

    container.innerHTML = '';
    container.dataset.renderedReqSeq = String(playlistDetailReqSeq);
    container.dataset.renderedSig = renderedSig;
    const isTouchScreen = coarseQuery.matches;
    const shouldStaggerPl = !!(pendingPlaylistRowEntrance && String(pl.id || '') === pendingPlaylistRowEntrance && !reducedMotionQuery.matches);
    if (shouldStaggerPl) pendingPlaylistRowEntrance = null;
    const renderedRows = [];
    pl.tracks.forEach((pt, idx) => {
        const t = trackMap.get(pt.trackId) || { id: pt.trackId, title: pt.title, artist: pt.artist, album: pt.album, suffix: pt.suffix || 'flac' };
        const inLibMatch = isWishlist
            ? (isTrackInLibrary(t) || !!findWishlistLibraryMatch(t.title, t.artist, t.album))
            : (isHits && (isTrackInLibrary(t) || !!findLibraryMatch(t.title, t.artist)));
        const row = makeRow(t, false, true, {
            showDuration: !isWishlist,
            showInLibraryBadge: inLibMatch
        });
        if (!isTouchScreen && !isSmart) {
            const removeBtn = document.createElement('button');
            removeBtn.className = 'track-menu-btn';
            removeBtn.textContent = '\u2715';
            removeBtn.title = 'Remove from playlist';
            removeBtn.onclick = e => { e.stopPropagation(); removeFromPlaylist(pl.id, pt.trackId) };
            removeBtn.style.opacity = '0';
            row.onmouseenter = () => removeBtn.style.opacity = '1';
            row.onmouseleave = () => removeBtn.style.opacity = '0';
            const right = row.querySelector('.track-right');
            if (right) right.appendChild(removeBtn);
        }
        if (shouldStaggerPl && idx < 12) renderedRows.push(row);
        container.appendChild(row);
    });
    if (renderedRows.length) {
        animateDetailRowsEntrance(renderedRows);
    }
}

const plBack = document.getElementById('playlist-back');
if (plBack) {
    plBack.onclick = () => {
        closePlaylistDetail();
    };
}

const libraryBack = document.getElementById('library-back');
if (libraryBack) libraryBack.onclick = () => closeDetailView();

const plPlayBtn = document.getElementById('playlist-play-btn');
if (plPlayBtn) {
    plPlayBtn.onclick = () => {
        if (!currentPlaylist || !currentPlaylist.tracks.length) return;
        const list = currentPlaylist.tracks.map(pt => trackMap.get(pt.trackId)).filter(Boolean);
        if (!list.length) return;
        playTrack(list[0], list, false);
    };
}

const plDetailShuffleBtn = document.getElementById('playlist-detail-shuffle-btn');
if (plDetailShuffleBtn) {
    plDetailShuffleBtn.onclick = () => {
        if (!currentPlaylist || !currentPlaylist.tracks.length) return;
        const list = currentPlaylist.tracks.map(pt => trackMap.get(pt.trackId)).filter(Boolean);
        if (!list.length) return;
        const first = list[Math.floor(Math.random() * list.length)];
        playTrack(first, list, true);
    };
}

const modalDeezerSearch = document.getElementById('modal-deezer-search');
const modalDeezerSearchClose = document.getElementById('modal-deezer-search-close');
const deezerSearchInput = document.getElementById('deezer-search-input');
const deezerSearchSubmit = document.getElementById('deezer-search-submit');
const deezerSearchResults = document.getElementById('deezer-search-results');

function openDeezerSearchModal() {
    if (!modalDeezerSearch) return;
    if (deezerSearchInput) deezerSearchInput.value = '';
    if (deezerSearchResults) {
        deezerSearchResults.innerHTML = '<div style="text-align:center;padding:24px;color:var(--muted);font-size:12px">Enter a song title above</div>';
    }
    openSpringModal(modalDeezerSearch, { focusEl: deezerSearchInput });
}

function closeDeezerSearchModal() {
    if (modalDeezerSearch) closeSpringModal(modalDeezerSearch);
}

if (modalDeezerSearchClose) modalDeezerSearchClose.onclick = closeDeezerSearchModal;

async function performDeezerSearch() {
    const q = (deezerSearchInput?.value || '').trim();
    if (!q) return;
    if (deezerSearchResults) {
        deezerSearchResults.innerHTML = '<div class="lyrics-picker-loading">Searching Deezer\u2026</div>';
    }
    try {
        const res = await fetch(`/api/search/deezer?q=${encodeURIComponent(q)}`, { headers: hget() });
        if (!res.ok) throw new Error('Search failed');
        const data = await res.json();
        const items = data.data || [];
        if (!items.length) {
            if (deezerSearchResults) {
                deezerSearchResults.innerHTML = '<div class="lyrics-picker-empty">No results found</div>';
            }
            return;
        }

        let wishlist = [];
        try { wishlist = JSON.parse(localStorage.getItem('jam_wishlist_items') || '[]'); } catch (_) { }

        deezerSearchResults.innerHTML = items.map(t => {
            const localMatch = findWishlistLibraryMatch(t.title || t.title_short, t.artist?.name, t.album?.title);

            const trackId = localMatch ? localMatch.id : (t.preview || `deezer:${t.id}`);
            const isWishlisted = wishlist.some(w => String(w.id) === String(trackId));
            const duration = t.duration ? `${Math.floor(t.duration / 60)}:${String(Math.floor(t.duration % 60)).padStart(2, '0')}` : '';

            const badges = [];
            if (localMatch) badges.push('<span class="in-library-badge">in library</span>');
            else badges.push('<span class="lyrics-picker-item-badge">preview</span>');

            const name = `${t.title || ''} \u00B7 ${t.artist?.name || 'Unknown'}`;
            return `<div class="lyrics-picker-item" data-deezer-id="${t.id}" data-track-id="${escHtml(String(trackId))}">
                <div style="display:flex;align-items:center;justify-content:space-between;width:100%">
                    <div style="flex:1;min-width:0;margin-right:8px">
                        <div class="lyrics-picker-item-name">${escHtml(name)}</div>
                        <div class="lyrics-picker-item-meta">
                            ${t.album?.title ? `<span>${escHtml(t.album.title)}</span>` : ''}
                            ${duration ? `<span>${duration}</span>` : ''}
                            ${badges.join('')}
                        </div>
                    </div>
                    <button class="btn-wishlist-toggle" data-deezer-id="${t.id}" data-track-id="${escHtml(String(trackId))}" style="background:none;border:1px solid var(--border);color:${isWishlisted ? 'var(--accent)' : 'var(--muted)'};padding:4px 8px;border-radius:4px;font-size:11px;cursor:pointer;flex-shrink:0">
                        ${isWishlisted ? 'Wishlisted ✓' : '+ Wishlist'}
                    </button>
                </div>
            </div>`;
        }).join('');

        const singleTapDeezer = coarseQuery.matches || isMobile();
        deezerSearchResults.querySelectorAll('.lyrics-picker-item').forEach(el => {
            el.addEventListener(singleTapDeezer ? 'click' : 'dblclick', async (e) => {
                if (e.target.closest('.btn-wishlist-toggle')) return;
                const dzId = el.dataset.deezerId;
                const item = items.find(i => String(i.id) === String(dzId));
                if (!item) return;

                const localMatch = findWishlistLibraryMatch(item.title || item.title_short, item.artist?.name, item.album?.title);

                const trackObj = localMatch || {
                    id: item.preview || `deezer:${item.id}`,
                    title: item.title || '',
                    artist: item.artist?.name || '',
                    album: item.album?.title || '',
                    duration: 30,
                    coverUrl: item.album?.cover_medium || item.album?.cover || '',
                    streamUrl: item.preview || '',
                    suffix: 'mp3'
                };

                trackMap.set(trackObj.id, trackObj);
                play(trackObj);
            });
        });

        deezerSearchResults.querySelectorAll('.btn-wishlist-toggle').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const trId = btn.dataset.trackId;
                const dzId = btn.dataset.deezerId;
                const item = items.find(i => String(i.id) === String(dzId) || (i.preview || `deezer:${i.id}`) === trId || String(i.id) === trId);
                const localTrack = tracks.find(lt => String(lt.id) === String(trId));
                let wishlist = [];
                try { wishlist = JSON.parse(localStorage.getItem('jam_wishlist_items') || '[]'); } catch (_) { }

                const already = wishlist.some(w => String(w.id) === String(trId));
                if (already) {
                    wishlist = wishlist.filter(w => String(w.id) !== String(trId));
                    localStorage.setItem('jam_wishlist_items', JSON.stringify(wishlist));
                    refreshHomeCollectionCard();
                    renderPlaylists();
                    btn.textContent = '+ Wishlist';
                    btn.style.color = 'var(--muted)';
                    showToast('Removed from Wishlist');
                    fetch('/api/wishlist', {
                        method: 'DELETE',
                        headers: { ...hget(), 'Content-Type': 'application/json' },
                        body: JSON.stringify({ id: trId })
                    }).catch(() => { });
                } else {
                    const wishItem = {
                        id: trId,
                        title: localTrack?.title || item?.title || '',
                        artist: localTrack?.artist || item?.artist?.name || '',
                        album: localTrack?.album || item?.album?.title || '',
                        coverUrl: localTrack?.coverUrl || item?.album?.cover_medium || item?.album?.cover || '',
                        streamUrl: localTrack ? '' : (item?.preview || ''),
                        link: localTrack ? '' : (item?.preview || '')
                    };
                    wishlist.push(wishItem);
                    localStorage.setItem('jam_wishlist_items', JSON.stringify(wishlist));
                    refreshHomeCollectionCard();
                    renderPlaylists();
                    btn.textContent = 'Wishlisted ✓';
                    btn.style.color = 'var(--accent)';
                    showToast('Saved to Wishlist');
                    fetch('/api/wishlist', {
                        method: 'POST',
                        headers: { ...hget(), 'Content-Type': 'application/json' },
                        body: JSON.stringify(wishItem)
                    }).catch(() => { });
                }

                if (currentPlaylist && currentPlaylist.id === 'smart:wishlist') {
                    const tracksList = wishlist.map(mapWishlistEntryToPlaylistTrack);
                    currentPlaylist = { ...currentPlaylist, tracks: tracksList };
                    renderPlaylistDetail(currentPlaylist);
                }
            });
        });

    } catch (e) {
        if (deezerSearchResults) {
            deezerSearchResults.innerHTML = '<div class="lyrics-picker-empty">Search failed</div>';
        }
    }
}

if (deezerSearchSubmit) deezerSearchSubmit.onclick = performDeezerSearch;
if (deezerSearchInput) {
    deezerSearchInput.onkeydown = e => {
        if (e.key === 'Enter') performDeezerSearch();
    };
}

const plSearchBtn = document.getElementById('playlist-search-btn');
if (plSearchBtn) {
    plSearchBtn.onclick = () => {
        openDeezerSearchModal();
    };
}

const playlistEditBtn = document.getElementById('playlist-edit-btn');
if (playlistEditBtn) playlistEditBtn.onclick = () => { if (currentPlaylist) openEditPlaylistModal(currentPlaylist); };

let editPlaylistImageBase64 = null;

function openEditPlaylistModal(pl) {
    const modal = document.getElementById('modal-edit-playlist');
    const nameInput = document.getElementById('edit-pl-name-input');
    const preview = document.getElementById('edit-pl-preview');
    const fileInput = document.getElementById('edit-pl-image-input');
    if (!modal) return;
    editPlaylistImageBase64 = pl.image || null;
    if (nameInput) nameInput.value = pl.name || '';
    if (preview) {
        if (pl.image) preview.innerHTML = `<img src="${pl.image}" style="width:100%;height:100%;object-fit:cover;border-radius:10px;" />`;
        else preview.textContent = '♫';
    }
    if (fileInput) fileInput.value = '';
    openSpringModal(modal, {
        focusEl: nameInput,
        onClose: () => { editPlaylistImageBase64 = null; }
    });
}

const editPlUploadBtn = document.getElementById('edit-pl-upload-btn');
const editPlImageInput = document.getElementById('edit-pl-image-input');
const editPlPreview = document.getElementById('edit-pl-preview');

if (editPlUploadBtn && editPlImageInput) editPlUploadBtn.onclick = () => editPlImageInput.click();
if (editPlPreview && editPlImageInput) editPlPreview.onclick = () => editPlImageInput.click();

if (editPlImageInput) {
    editPlImageInput.onchange = (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (evt) => {
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
                canvas.width = 500; canvas.height = 500;
                ctx.drawImage(img, 0, 0, 500, 500);
                editPlaylistImageBase64 = canvas.toDataURL('image/jpeg', 0.82);
                if (editPlPreview) editPlPreview.innerHTML = `<img src="${editPlaylistImageBase64}" style="width:100%;height:100%;object-fit:cover;border-radius:10px;" />`;
            };
            img.src = evt.target.result;
        };
        reader.readAsDataURL(file);
    };
}

const editPlCancel = document.getElementById('modal-edit-cancel');
const editPlConfirm = document.getElementById('modal-edit-confirm');

if (editPlCancel) {
    editPlCancel.onclick = () => {
        const modal = document.getElementById('modal-edit-playlist');
        if (modal) closeSpringModal(modal);
    };
}

if (editPlConfirm) {
    editPlConfirm.onclick = async () => {
        if (!currentPlaylist) return;
        const nameInput = document.getElementById('edit-pl-name-input');
        const newName = nameInput ? nameInput.value.trim() : '';
        if (!newName) { alert('Playlist name required'); return; }
        try {
            const updated = await Navidrome.renamePlaylist(currentPlaylist.id, newName);
            if (updated) {
                if (editPlaylistImageBase64 && editPlaylistImageBase64.startsWith('data:image/')) {
                    await fetch('/api/playlists/image', {
                        method: 'POST',
                        headers: hdrs(),
                        body: JSON.stringify({ id: currentPlaylist.id, image: editPlaylistImageBase64 })
                    });
                }
                const timestamp = Date.now();
                if (updated.image) {
                    updated.image = updated.image + `&t=${timestamp}`;
                }

                const idx = playlists.findIndex(p => p.id === currentPlaylist.id);
                if (idx !== -1) playlists[idx] = updated;
                currentPlaylist = updated;
                const plName = playlistDetail ? playlistDetail.querySelector('#playlist-detail-name') : null;
                if (plName) plName.textContent = updated.name;
                const headerTitle = document.getElementById('header-title');
                if (headerTitle) headerTitle.textContent = updated.name;
                if (currentDetailView) currentDetailView.name = updated.name;
                const plCover = playlistDetail ? playlistDetail.querySelector('#playlist-detail-cover') : null;
                if (plCover) {
                    if (updated.image) {
                        plCover.innerHTML = `<img crossorigin="anonymous" src="${updated.image}" style="width:100%;height:100%;object-fit:cover;border-radius:8px;" />`;
                        const updatedImg = plCover.querySelector('img');
                        if (updatedImg) {
                            updatedImg.onerror = () => {
                                plCover.innerHTML = '\u266B';
                                clearDetailAdaptiveBackground();
                            };
                            if (!String(updated.id || '').startsWith('smart:')) {
                                clearDetailAdaptiveBackground();
                                applyDetailAdaptiveBackground(updatedImg);
                            }
                        }
                    } else {
                        plCover.innerHTML = '\u266B';
                        clearDetailAdaptiveBackground();
                    }
                }
                renderPlaylists();
                renderPlaylistDetail(updated);
                const modal = document.getElementById('modal-edit-playlist');
                if (modal) closeSpringModal(modal);
                showToast('Playlist updated');
            } else {
                showToast('Failed to update playlist');
            }
        } catch (e) { console.error(e); showToast('Error updating playlist'); }
    };
}

async function addToPlaylist(playlistId, t) {
    if (playlistId === 'smart:favorites') {
        if (!t.starred) {
            t.starred = true;
            try {
                const ok = await Navidrome.starTrack(t.id, true);
                if (ok) {
                    const currentTrack = queue[qIdx];
                    if (currentTrack && currentTrack.id === t.id) {
                        updateHeartUI(true);
                        syncStarredStateNatively(true);
                    }
                }
            } catch (e) { console.error(e); }
        }
        return;
    }
    try {
        const updated = await Navidrome.addTrackToPlaylist(playlistId, t.id);
        if (updated) {
            playlists = playlists.map(p => p.id === playlistId ? updated : p);
            if (currentPlaylist?.id === playlistId) { currentPlaylist = updated; renderPlaylistDetail(updated); }
        }
    } catch (e) { console.error("Failed to add to playlist", e); }
}

async function removeFromPlaylist(playlistId, trackId) {
    try {
        const updated = await Navidrome.removeTrackFromPlaylist(playlistId, trackId);
        if (updated) {
            playlists = playlists.map(p => p.id === playlistId ? updated : p);
            if (currentPlaylist?.id === playlistId) { currentPlaylist = updated; renderPlaylistDetail(updated); }
        }
    } catch (e) { console.error("Failed to remove from playlist", e); }
}

async function fetchPlaylist(id) {
    try {
        return await Navidrome.getPlaylist(id);
    } catch (e) { console.error("Failed to fetch playlist", e); return null; }
}

async function deletePlaylist(id) {
    if (!confirm('Delete this playlist?')) return;
    try {
        await Navidrome.deletePlaylist(id);
        playlists = playlists.filter(p => p.id !== id);
        detailViewHistory = detailViewHistory.filter(h => !(h.type === 'playlist' && String(h.id) === String(id)));
        if (currentPlaylist && String(currentPlaylist.id) === String(id)) {
            closeDetailView();
        }
        renderPlaylists();
    } catch (e) { console.error("Failed to delete playlist", e); }
}

let newPlaylistImageBase64 = null;
const newPlUploadBtn = document.getElementById('new-pl-upload-btn');
const newPlImageInput = document.getElementById('new-pl-image-input');
const newPlPreview = document.getElementById('new-pl-preview');

if (newPlUploadBtn && newPlImageInput) newPlUploadBtn.onclick = () => newPlImageInput.click();
if (newPlPreview && newPlImageInput) newPlPreview.onclick = () => newPlImageInput.click();

if (newPlImageInput) {
    newPlImageInput.onchange = (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (evt) => {
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
                canvas.width = 500; canvas.height = 500;
                ctx.drawImage(img, 0, 0, 500, 500);
                newPlaylistImageBase64 = canvas.toDataURL('image/jpeg', 0.82);
                if (newPlPreview) newPlPreview.innerHTML = `<img src="${newPlaylistImageBase64}" style="width:100%;height:100%;object-fit:cover;border-radius:10px;" />`;
                if (newPlUploadBtn) newPlUploadBtn.textContent = 'Change';
            };
            img.src = evt.target.result;
        };
        reader.readAsDataURL(file);
    };
}

function openNewPlaylistModal() {
    newPlaylistImageBase64 = null;
    if (newPlPreview) newPlPreview.textContent = '♫';
    if (newPlUploadBtn) newPlUploadBtn.textContent = 'Add Image';
    if (newPlImageInput) newPlImageInput.value = '';
    if (modalNameInput) modalNameInput.value = '';
    if (modalNew) {
        openSpringModal(modalNew, {
            focusEl: modalNameInput,
            onClose: () => {
                pendingPlaylistTrack = null;
                newPlaylistImageBase64 = null;
            }
        });
    }
}

const modalCancel = document.getElementById('modal-cancel');
if (modalCancel) modalCancel.onclick = () => { if (modalNew) closeSpringModal(modalNew); };

const modalConfirm = document.getElementById('modal-confirm');
if (modalConfirm) {
    modalConfirm.onclick = async () => {
        const name = modalNameInput ? modalNameInput.value.trim() : '';
        if (!name) return;
        try {
            const pl = await Navidrome.createPlaylist(name);
            if (pl) {
                if (newPlaylistImageBase64 && newPlaylistImageBase64.startsWith('data:image/')) {
                    try {
                        await fetch('/api/playlists/image', {
                            method: 'POST',
                            headers: hdrs(),
                            body: JSON.stringify({ id: pl.id, image: newPlaylistImageBase64 })
                        });
                        if (pl.image) pl.image = pl.image + `&t=${Date.now()}`;
                    } catch (imgErr) { console.error('Failed to upload new playlist image', imgErr); }
                }
                newPlaylistImageBase64 = null;
                playlists.push(pl);
                if (pendingPlaylistTrack) { await addToPlaylist(pl.id, pendingPlaylistTrack); pendingPlaylistTrack = null; }
                renderPlaylists();
                if (modalNew) closeSpringModal(modalNew, { skipOnClose: true });
            }
        } catch (e) { console.error("Failed to create playlist", e); }
    };
}

if (modalNameInput) modalNameInput.addEventListener('keydown', e => { if (e.key === 'Enter') document.getElementById('modal-confirm').click() });

const newPlaylistBtn = document.getElementById('new-playlist-btn');
if (newPlaylistBtn) newPlaylistBtn.onclick = openNewPlaylistModal;

const activeToasts = [];

function getToastStackContainer() {
    let stack = document.getElementById('toast-stack');
    if (!stack) {
        stack = document.createElement('div');
        stack.id = 'toast-stack';
        stack.setAttribute('aria-live', 'polite');
        stack.setAttribute('aria-atomic', 'false');
        document.body.appendChild(stack);
    }
    return stack;
}

function layoutToastStack() {
    const total = activeToasts.length;
    for (let i = 0; i < total; i++) {
        const item = activeToasts[i];
        const depth = total - 1 - i;
        item.ySpring.set(-depth * 11);
        item.sSpring.set(Math.max(0.86, 1 - depth * 0.055));
        item.el.style.opacity = depth > 2 ? '0' : String(Math.max(0.45, 1 - depth * 0.25));
        item.el.style.zIndex = String(10 + i);
    }
}

function dismissToastEntry(entry) {
    if (!entry || entry.dismissed) return;
    entry.dismissed = true;
    clearTimeout(entry.timer);
    const idx = activeToasts.indexOf(entry);
    if (idx !== -1) activeToasts.splice(idx, 1);
    layoutToastStack();
    entry.ySpring.setConfig({ visualDuration: 0.20, bounce: 0 });
    entry.sSpring.setConfig({ visualDuration: 0.20, bounce: 0 });
    entry.ySpring.set(18);
    entry.sSpring.set(0.9);
    entry.el.style.opacity = '0';
    entry.el.style.pointerEvents = 'none';
    setTimeout(() => {
        entry.ySpring.stop();
        entry.sSpring.stop();
        entry.el.remove();
    }, reducedMotionQuery.matches ? 20 : 280);
}

function showToast(msg, options = {}) {
    const stack = getToastStackContainer();
    const text = String(msg ?? '');
    if (options.id) {
        const dup = activeToasts.find(t => t.id === options.id);
        if (dup) dismissToastEntry(dup);
    }

    const el = document.createElement('div');
    el.className = 'toast-item' + (options.clickable ? ' clickable' : '');
    el.setAttribute('role', 'status');
    el.style.opacity = '0';

    const label = document.createElement('span');
    label.className = 'toast-item-text';
    label.textContent = text;

    const check = document.createElement('span');
    check.className = 'toast-item-check';
    check.setAttribute('aria-hidden', 'true');
    check.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>';

    el.append(label, check);
    stack.appendChild(el);

    let curY = reducedMotionQuery.matches ? 0 : 26;
    let curS = reducedMotionQuery.matches ? 1 : 0.92;
    const syncTransform = () => {
        el.style.transform = `translate3d(-50%, ${curY.toFixed(2)}px, 0) scale(${curS.toFixed(4)})`;
    };
    const ySpring = new JamSpring(curY, (v) => { curY = v; syncTransform(); }, { visualDuration: 0.26, bounce: 0.14 });
    const sSpring = new JamSpring(curS, (v) => { curS = v; syncTransform(); }, { visualDuration: 0.26, bounce: 0.14 });
    syncTransform();

    const entry = {
        id: options.id || null,
        el,
        ySpring,
        sSpring,
        persistent: !!options.persistent,
        dismissed: false,
        timer: null
    };

    if (typeof options.onClick === 'function') {
        el.onclick = () => {
            const fn = options.onClick;
            el.onclick = null;
            dismissToastEntry(entry);
            fn();
        };
    }

    activeToasts.push(entry);
    if (activeToasts.length > 4) {
        const oldest = activeToasts.find(t => !t.persistent) || activeToasts[0];
        if (oldest && oldest !== entry) {
            const idx = activeToasts.indexOf(oldest);
            if (idx !== -1) activeToasts.splice(idx, 1);
            oldest.dismissed = true;
            clearTimeout(oldest.timer);
            oldest.el.style.opacity = '0';
            setTimeout(() => {
                oldest.ySpring.stop();
                oldest.sSpring.stop();
                oldest.el.remove();
            }, 220);
        }
    }

    requestAnimationFrame(() => layoutToastStack());

    if (!entry.persistent) {
        const duration = typeof options.duration === 'number' ? options.duration : 2400;
        entry.timer = setTimeout(() => dismissToastEntry(entry), duration);
    }

    return entry;
}

const MAX_COVER_CACHE = 50;
const coverCacheOrder = [];
const coverCache = {};
const coverRequests = {};

function coverCacheGet(key) {
    if (!(key in coverCache)) return undefined;
    const idx = coverCacheOrder.indexOf(key);
    if (idx !== -1) { coverCacheOrder.splice(idx, 1); coverCacheOrder.push(key); }
    return coverCache[key];
}

function coverCacheSet(key, url) {
    if (key in coverCache) {
        if (coverCache[key]) URL.revokeObjectURL(coverCache[key]);
        const idx = coverCacheOrder.indexOf(key);
        if (idx !== -1) coverCacheOrder.splice(idx, 1);
    }
    coverCache[key] = url;
    coverCacheOrder.push(key);
    while (coverCacheOrder.length > MAX_COVER_CACHE) {
        const evictKey = coverCacheOrder[0];
        const evictId = evictKey.split('_')[0];
        if (qIdx >= 0 && queue[qIdx]?.id === evictId) {
            coverCacheOrder.push(coverCacheOrder.shift());
            continue;
        }
        coverCacheOrder.shift();
        if (coverCache[evictKey]) URL.revokeObjectURL(coverCache[evictKey]);
        delete coverCache[evictKey];
    }
}

function coverCacheHas(key) { return key in coverCache; }

async function ensureCoverUrl(id, size) {
    const cacheKey = size ? `${id}_${size}` : `${id}_orig`;
    if (coverCacheHas(cacheKey)) return coverCacheGet(cacheKey);
    if (coverRequests[cacheKey]) return coverRequests[cacheKey];
    const track = trackMap.get(id);
    let coverUrl = track?.coverUrl || Navidrome.getCoverUrl(id);
    if (size && coverUrl.includes('getCoverArt')) {
        coverUrl += `&size=${size}`;
    }
    coverRequests[cacheKey] = fetch(coverUrl).then(async r => {
        if (!r.ok) return null;
        const blob = await r.blob();
        const objectUrl = URL.createObjectURL(blob);
        coverCacheSet(cacheKey, objectUrl);
        return objectUrl;
    }).catch(() => { coverCacheSet(cacheKey, null); return null; }).finally(() => { delete coverRequests[cacheKey]; });
    return coverRequests[cacheKey];
}

async function loadCover(id, el, size) {
    if (!el) return;
    const url = await ensureCoverUrl(id, size);
    if (url) setCover(el, url);
}

const trackCoverObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        const el = entry.target;
        const id = el.dataset.coverId;
        if (id) loadCover(id, el);
        trackCoverObserver.unobserve(el);
    });
}, { rootMargin: '400px' });

let artistImageCache = {};
try {
    artistImageCache = JSON.parse(localStorage.getItem('jam_artist_image_cache') || '{}');
} catch (e) {
    artistImageCache = {};
}
const artistImageRequests = {};

async function performArtistImageFetch(name) {
    if (!artistImageRequests[name]) {
        artistImageRequests[name] = fetch('/api/artist-image?name=' + encodeURIComponent(name), { headers: hget() })
            .then(r => r.ok ? r.json() : null)
            .then(d => {
                if (d && d.picture) {
                    artistImageCache[name] = { url: d.picture, expires: Date.now() + 7 * 86400000 };
                    try {
                        localStorage.setItem('jam_artist_image_cache', JSON.stringify(artistImageCache));
                    } catch (e) { }
                    return d.picture;
                }
                return null;
            })
            .catch(() => null)
            .finally(() => { delete artistImageRequests[name]; });
    }
    return artistImageRequests[name];
}

function clearArtistImageCache() {
    Object.keys(artistImageCache).forEach(k => delete artistImageCache[k]);
    try {
        localStorage.removeItem('jam_artist_image_cache');
    } catch (e) { }
    console.log('Artist image cache cleared');
}

let albumReleaseDateCache = {};
try {
    albumReleaseDateCache = JSON.parse(localStorage.getItem('jam_album_release_cache') || '{}');
} catch (e) {
    albumReleaseDateCache = {};
}
const albumReleaseDateRequests = {};

function formatAlbumReleaseDate(rawDate) {
    if (!rawDate || typeof rawDate !== 'string') return '';
    const trimmed = rawDate.trim();
    const parts = trimmed.match(/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/);
    if (!parts) return trimmed;
    const year = parseInt(parts[1], 10);
    if (!year) return '';
    if (!parts[2]) return String(year);
    const month = parseInt(parts[2], 10);
    const day = parts[3] ? parseInt(parts[3], 10) : null;
    if (month < 1 || month > 12) return String(year);
    const dateObj = new Date(Date.UTC(year, month - 1, day || 1));
    if (day && day >= 1 && day <= 31) {
        return dateObj.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    }
    return dateObj.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

async function fetchAlbumReleaseDate(album, artist) {
    const cleanAlbum = (album || '').trim();
    const cleanArtist = (artist || '').trim();
    if (!cleanAlbum) return null;
    const key = `${cleanArtist.toLowerCase()}::${cleanAlbum.toLowerCase()}`;

    const cached = albumReleaseDateCache[key];
    if (cached && cached.expires > Date.now()) {
        return cached.releaseDate || null;
    }

    if (!albumReleaseDateRequests[key]) {
        const params = new URLSearchParams({ album: cleanAlbum });
        if (cleanArtist) params.set('artist', cleanArtist);
        albumReleaseDateRequests[key] = fetch('/api/album-info?' + params.toString(), { headers: hget() })
            .then(r => r.ok ? r.json() : null)
            .then(d => {
                if (d && 'releaseDate' in d) {
                    const releaseDate = d.releaseDate || null;
                    const ttl = releaseDate ? 30 * 86400000 : 86400000;
                    albumReleaseDateCache[key] = { releaseDate, expires: Date.now() + ttl };
                    try {
                        localStorage.setItem('jam_album_release_cache', JSON.stringify(albumReleaseDateCache));
                    } catch (e) { }
                    return releaseDate;
                }
                return null;
            })
            .catch(() => null)
            .finally(() => { delete albumReleaseDateRequests[key]; });
    }
    return albumReleaseDateRequests[key];
}

async function loadAlbumReleaseDate(album, artist, container) {
    if (!container || !album) return;
    const rawDate = await fetchAlbumReleaseDate(album, artist);
    if (!rawDate || !container.isConnected) return;
    const formatted = formatAlbumReleaseDate(rawDate);
    if (!formatted) return;
    const dateEl = container.querySelector('#playlist-detail-release-date');
    const sepEl = container.querySelector('.playlist-detail-release-sep');
    if (dateEl) {
        dateEl.textContent = formatted;
        dateEl.style.display = '';
    }
    if (sepEl) {
        sepEl.style.display = '';
    }
}

async function loadArtistImage(name, imgEl) {
    imgEl.style.opacity = '0';
    imgEl.style.visibility = 'visible';
    imgEl.style.transition = 'opacity 0.3s ease-in-out';

    const applyImage = (url) => {
        imgEl.crossOrigin = 'anonymous';
        imgEl.onload = () => { imgEl.style.opacity = '1'; };
        imgEl.onerror = () => {
            if (imgEl.crossOrigin) {
                imgEl.removeAttribute('crossorigin');
                imgEl.src = url;
            }
        };
        imgEl.src = url;
        if (imgEl.complete && imgEl.naturalWidth !== 0) imgEl.style.opacity = '1';
    };

    const cached = artistImageCache[name];
    if (cached && cached.expires > Date.now()) { applyImage(cached.url); return; }

    const pictureUrl = await performArtistImageFetch(name);
    if (pictureUrl) {
        applyImage(pictureUrl);
    } else {
        imgEl.style.display = 'none';
    }
}

function setCover(el, url) {
    if (el.tagName === 'IMG') {
        el.src = url;
        el.onerror = () => { el.src = FALLBACK; el.onerror = null; };
    } else {
        el.innerHTML = '';
        const img = new Image();
        img.src = url;
        img.alt = '';
        img.style.width = '100%';
        img.style.height = '100%';
        img.style.objectFit = el.classList.contains('thumb') ? 'cover' : 'contain';
        img.onerror = () => { img.src = FALLBACK; img.onerror = null; };
        el.appendChild(img);
    }
}

const FALLBACK = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="%2326262e"/><text x="50%25" y="54%25" text-anchor="middle" fill="%237a7a8e" font-size="18">\u266A</text></svg>';

function playTrack(t, list, shuffleOverride = null) {
    triggerHaptic('IMPACT_LIGHT');
    if (typeof shuffleOverride === 'boolean' && shuffle !== shuffleOverride) {
        shuffle = shuffleOverride;
        localStorage.setItem('music_shuffle', shuffle);
        applyShuffle();
    }
    const useShuffle = typeof shuffleOverride === 'boolean' ? shuffleOverride : shuffle;
    if (useShuffle) {
        let rest = list.filter(x => x.id !== t.id);
        for (let i = rest.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [rest[i], rest[j]] = [rest[j], rest[i]];
        }
        queue = tagTracksForParty([t, ...rest]);
        qIdx = 0;
    } else {
        queue = tagTracksForParty(list);
        qIdx = queue.findIndex(x => x.id === t.id);
        if (qIdx < 0) qIdx = 0;
    }
    play(queue[qIdx] || t, qIdx);
    document.querySelectorAll('.track.active').forEach(e => e.classList.remove('active'));
    document.querySelectorAll('.track[data-id="' + t.id + '"]').forEach(row => row.classList.add('active'));
}

function setAudioMetadata(t) {
    if (audio && typeof audio.setMetadata === 'function') {
        const isPreview = String(t.id).startsWith('deezer:') || !!(t.streamUrl && t.streamUrl.includes('dzcdn.net'));
        audio.setMetadata({
            title: t.title,
            artist: t.artist,
            album: t.album,
            coverUrl: t.coverUrl || Navidrome.getCoverUrl(t.id),
            duration: t.duration,
            suffix: streamSuffixFor(t),
            starred: !!t.starred,
            isPreview
        });
    }
}

let _trackTransition = false;
let _transitionTimer = null;
function beginTrackTransition() {
    _trackTransition = true;
    clearTimeout(_transitionTimer);
    _transitionTimer = setTimeout(() => { _trackTransition = false; }, 15000);
}
let _lastKnownTime = 0;
let _retryCount = 0;
let _currentTrackReady = false;
let _activelyPlayingTrackId = null;
let _cleanupInitRestorePos = null;

function recordRecentlyPlayed(track) {
    if (!track || !track.id) return;
    try {
        let recent = JSON.parse(localStorage.getItem('jam_recently_played') || '[]');
        recent = recent.filter(id => id !== track.id);
        recent.unshift(track.id);
        if (recent.length > 50) recent = recent.slice(0, 50);
        localStorage.setItem('jam_recently_played', JSON.stringify(recent));
        if (typeof window._refreshRecentlyPlayedSection === 'function') window._refreshRecentlyPlayedSection();
    } catch (_) { }
}

function play(t, explicitIdx) {
    if (!t) return;
    if (typeof _cleanupInitRestorePos === 'function') {
        _cleanupInitRestorePos();
        _cleanupInitRestorePos = null;
    }
    const prevPlayingId = _activelyPlayingTrackId;
    _activelyPlayingTrackId = t.id;
    if (prevPlayingId && String(prevPlayingId) !== String(t.id)) {
        recordRecentlyPlayed(trackMap.get(prevPlayingId) || { id: prevPlayingId });
    }
    if (typeof explicitIdx === 'number' && explicitIdx >= 0 && explicitIdx < queue.length && queue[explicitIdx] === t) {
        qIdx = explicitIdx;
    } else {
        let existingIdx = queue.findIndex(x => String(x.id) === String(t.id));
        if (existingIdx !== -1) {
            qIdx = existingIdx;
        } else {
            const insertAt = (qIdx >= 0 && qIdx < queue.length) ? qIdx + 1 : queue.length;
            queue.splice(insertAt, 0, tagTrackForParty(t));
            qIdx = insertAt;
        }
    }
    _lastKnownTime = 0;
    _retryCount = 0;
    _currentTrackReady = false;
    seeking = false;
    lastSavedSec = 0;
    persistPlaybackPosition(true, 0, t);
    applyAudioDSP(t);
    if (audio) {
        if (audioCtx?.state === 'suspended') audioCtx.resume();
        beginTrackTransition();
        setAudioMetadata(t);
        const streamUrl = t.streamUrl || Navidrome.getStreamUrl(t.id);
        if (streamUrl && (streamUrl.startsWith('http://') || streamUrl.startsWith('https://') || streamUrl.startsWith('/'))) {
            audio.src = streamUrl;
            audio.play().catch(e => console.error("Playback failed", e));
        } else {
            console.warn("No playable stream URL for track:", t.title);
            audio.pause();
            _trackTransition = false;
            showToast("No stream available for this track");
        }
    }

    updateActive();
    renderQueue();
    updateStatusBar();
    updateMediaSession(t);
    if (player) { player.classList.remove('hidden'); updatePlayerHeight(); }
    updateDesktopPlayerVisibility();
    updatePlayerMetadata(t);
    updateHeartUI(t.starred);
    const pt = document.getElementById('player-thumb');
    if (pt) { pt.src = FALLBACK; loadCover(t.id, pt); }
    document.title = (t.title || '?') + ' \u00B7 ' + (t.artist || '?');
    if (timeTot) timeTot.textContent = '-';
    localStorage.setItem('music_last', JSON.stringify({ id: t.id, title: t.title, artist: t.artist, album: t.album, duration: t.duration, suffix: t.suffix || 'flac', replayGain: t.replayGain || null }));
    if (typeof window._refreshRecentlyPlayedSection === 'function') window._refreshRecentlyPlayedSection();
    saveQueueState();
    if (typeof jamParty !== 'undefined' && jamParty.isConnected() && !jamParty.isApplyingRemote) {
        jamParty.sendState('track_change', { position: 0, isPlaying: true });
    }
    loadLyrics(t);
    updateExpandedNowPlaying(t);
    updateAdaptiveBackground();
    schedulePreloadNext();
}

let nextAudio = null;

function schedulePreloadNext() {
    if (!_currentTrackReady && audio) {
        audio.addEventListener('loadedmetadata', preloadNextTrack, { once: true });
        return;
    }
    preloadNextTrack();
}

function nextGaplessIndex() {
    if (!queue.length || qIdx < 0) return -1;
    if (repeatMode === 'one') return qIdx;
    if (qIdx + 1 < queue.length) return qIdx + 1;
    if (repeatMode === 'all') return 0;
    return -1;
}

function preloadNextTrack() {
    const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
    const nextIdx = nextGaplessIndex();
    if (nextIdx === -1 || (!plugin && repeatMode === 'one')) {
        if (_preloadKey !== null) {
            _preloadKey = null;
            if (plugin) {
                plugin.preloadNext({ clear: true });
            } else if (audio && typeof audio.preloadNextUrl === 'function') {
                audio.preloadNextUrl(null);
            }
        }
        return;
    }
    {
        let t = queue[nextIdx];
        const key = nextIdx + '|' + t.id + '|' + currentQuality;
        if (key === _preloadKey) return;
        const canvasUrl = getCanvasForTrack(t);
        if (canvasUrl) fetch(canvasUrl, { method: 'HEAD' }).catch(() => { });
        let streamUrl = t.streamUrl || Navidrome.getStreamUrl(t.id);
        if (!streamUrl || (!streamUrl.startsWith('http://') && !streamUrl.startsWith('https://') && !streamUrl.startsWith('/'))) {
            return;
        }
        _preloadKey = key;
        if (plugin) {
            const isPreview = String(t.id).startsWith('deezer:') || !!(t.streamUrl && t.streamUrl.includes('dzcdn.net'));
            plugin.preloadNext({
                url: streamUrl,
                title: t.title || '',
                artist: t.artist || '',
                album: t.album || '',
                duration: t.duration || 0,
                coverUrl: t.coverUrl || Navidrome.getCoverUrl(t.id),
                canvasUrl: canvasUrl || '',
                suffix: streamSuffixFor(t),
                starred: !!t.starred,
                isPreview
            });
        } else if (audio && typeof audio.preloadNextUrl === 'function') {
            audio.preloadNextUrl(streamUrl);
        }
    }
}

function syncGaplessNextTrack() {
    const nextIdx = nextGaplessIndex();
    if (nextIdx !== -1) {
        const finishedTrack = queue[qIdx];
        qIdx = nextIdx;
        let t = queue[qIdx];
        _activelyPlayingTrackId = t?.id || null;
        if (finishedTrack) recordRecentlyPlayed(finishedTrack);
        const isPreview = String(t.id).startsWith('deezer:') || !!(t.streamUrl && t.streamUrl.includes('dzcdn.net'));

        if (timeTot) timeTot.textContent = t.duration ? fmt(t.duration) : '-';
        if (expTimeTot) expTimeTot.textContent = t.duration ? fmt(t.duration) : '0:00';
        if (vertTimeTot) vertTimeTot.textContent = t.duration ? fmt(t.duration) : '0:00';

        if (audio && typeof audio.syncSourceNatively === 'function') {
            audio.syncSourceNatively(t.streamUrl || Navidrome.getStreamUrl(t.id), {
                title: t.title,
                artist: t.artist,
                album: t.album,
                coverUrl: t.coverUrl || Navidrome.getCoverUrl(t.id),
                duration: t.duration,
                suffix: streamSuffixFor(t),
                starred: !!t.starred,
                isPreview
            });
        }

        _lastKnownTime = 0;
        _retryCount = 0;
        seeking = false;
        lastSavedSec = 0;
        persistPlaybackPosition(true, 0, t);
        applyAudioDSP(t);
        updateStatusBar();
        updateMediaSession(t);

        if (player) { player.classList.remove('hidden'); updatePlayerHeight(); }
        updateDesktopPlayerVisibility();
        updatePlayerMetadata(t);
        updateHeartUI(t);
        syncStarredStateNatively(undefined, isPreview);
        const pt = document.getElementById('player-thumb');
        if (pt) { pt.src = FALLBACK; loadCover(t.id, pt); }
        document.title = (t.title || '?') + ' \u00B7 ' + (t.artist || '?');
        localStorage.setItem('music_last', JSON.stringify({ id: t.id, title: t.title, artist: t.artist, album: t.album, duration: t.duration, suffix: t.suffix || 'flac', replayGain: t.replayGain || null }));
        saveQueueState();
        loadLyrics(t);
        updateExpandedNowPlaying(t);
        updateAdaptiveBackground();
        updateActive();
        renderQueue();
        _preloadKey = null;
        _currentTrackReady = true;
        preloadNextTrack();
    }
}

function adjustMarquee(el, forceRestart = false) {
    if (!el) return;
    const inner = el.querySelector('.marquee-inner');
    if (!inner) return;

    const containerWidth = Math.floor(el.clientWidth);
    const textWidth = Math.ceil(inner.scrollWidth || inner.getBoundingClientRect().width || inner.offsetWidth);
    if (containerWidth <= 0 || textWidth <= 0) return;

    const diff = textWidth - containerWidth;
    if (diff > 2) {
        const scrollDist = Math.ceil(diff) + 4;
        const nextAmount = `${scrollDist}px`;
        const speed = 40;
        const nextDuration = `${Math.max(4, scrollDist / speed) + 2}s`;
        const alreadyActive = el.classList.contains('marquee-bouncy');
        if (!forceRestart && alreadyActive && el.style.getPropertyValue('--scroll-amount') === nextAmount) {
            return;
        }
        el.classList.remove('marquee-bouncy');
        el.style.setProperty('--scroll-amount', nextAmount);
        el.style.setProperty('--scroll-duration', nextDuration);
        void inner.offsetWidth;
        el.classList.add('marquee-bouncy');
    } else {
        el.classList.remove('marquee-bouncy');
        el.style.removeProperty('--scroll-amount');
        el.style.removeProperty('--scroll-duration');
    }
}

function adjustExpTitleMarquee(forceRestart = false) {
    adjustMarquee(expTitle, forceRestart);
}

function adjustAllMarquees() {
    adjustExpTitleMarquee();
    adjustMarquee(document.getElementById('player-title'));
    adjustMarquee(document.getElementById('player-artist'));
    adjustMarquee(document.getElementById('vert-title'));
    adjustMarquee(document.getElementById('vert-artist'));
}

if (typeof ResizeObserver !== 'undefined') {
    const marqueeTimers = new WeakMap();
    const marqueeResizeObserver = new ResizeObserver((entries) => {
        entries.forEach(entry => {
            const target = entry.target;
            const prev = marqueeTimers.get(target);
            if (prev) clearTimeout(prev);
            marqueeTimers.set(target, setTimeout(() => {
                marqueeTimers.delete(target);
                adjustMarquee(target);
            }, 80));
        });
    });
    [
        expTitle,
        document.getElementById('player-title'),
        document.getElementById('player-artist'),
        document.getElementById('vert-title'),
        document.getElementById('vert-artist')
    ].filter(Boolean).forEach(el => marqueeResizeObserver.observe(el));
}

const expMainLeftEl = document.getElementById('exp-main-left');
if (expMainLeftEl) {
    expMainLeftEl.addEventListener('transitionend', (e) => {
        if (e.target === expMainLeftEl && (e.propertyName === 'width' || e.propertyName === 'max-width')) {
            adjustExpTitleMarquee();
        }
    });
}

if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => adjustAllMarquees()).catch(() => { });
}

window.addEventListener('resize', () => {
    updateDesktopPlayerVisibility();
    adjustAllMarquees();
});

function updateExpandedNowPlaying(t) {
    if (!t) return;
    if (expTitle) {
        expTitle.innerHTML = '';
        const inner = document.createElement('span');
        inner.className = 'marquee-inner';
        inner.textContent = t.title || 'Unknown';
        expTitle.appendChild(inner);
        if (t.album && isTrackInLibrary(t)) {
            expTitle.classList.add('interactable');
            expTitle.onclick = (e) => {
                e.stopPropagation();
                saveScroll();
                if (typeof closeExpandedPlayer === 'function') closeExpandedPlayer();
                closeCtxMenu();
                openAlbumDetail(t.album);
            };
        } else {
            expTitle.classList.remove('interactable');
            expTitle.onclick = null;
        }
        requestAnimationFrame(() => adjustExpTitleMarquee(true));
        setTimeout(() => adjustExpTitleMarquee(), 150);
        setTimeout(() => adjustExpTitleMarquee(), 450);
    }
    if (expArtist) renderArtistAlbumSub(expArtist, t, 'expanded-player');

    const canvasUrl = getCanvasForTrack(t);
    if (canvasUrl && !canvasDisabled && !(window.Capacitor && window.Capacitor.getPlatform() === 'ios')) {
        if (expPlayer) expPlayer.classList.add('has-canvas');
        if (expCover) expCover.style.display = 'none';
        if (expCanvas) {
            expCanvas.style.display = 'block';
            if (expCanvas.src !== canvasUrl) {
                expCanvas.src = canvasUrl;
                expCanvas.load();
                if (audio && !audio.paused) {
                    expCanvas.play().catch(e => console.log('[Canvas] Play failed:', e));
                }
            } else {
                if (audio && !audio.paused) {
                    expCanvas.play().catch(e => console.log('[Canvas] Play failed:', e));
                }
            }
        }
        if (vertPanelArtwork) vertPanelArtwork.classList.add('has-canvas');
        if (vertPlayer) {
            const isArtworkTab = (localStorage.getItem('jam_vert_tab') || 'artwork') === 'artwork';
            vertPlayer.classList.toggle('has-canvas-playing', isArtworkTab);
        }
        if (vertCover) vertCover.style.display = 'none';
        if (vertCanvas) {
            vertCanvas.style.display = 'block';
            if (vertCanvas.src !== canvasUrl) {
                vertCanvas.src = canvasUrl;
                vertCanvas.load();
                if (audio && !audio.paused) {
                    vertCanvas.play().catch(e => console.log('[Vert Canvas] Play failed:', e));
                }
            } else if (audio && !audio.paused) {
                vertCanvas.play().catch(e => console.log('[Vert Canvas] Play failed:', e));
            }
        }
    } else {
        if (expPlayer) expPlayer.classList.remove('has-canvas');
        if (expCanvas) {
            expCanvas.style.display = 'none';
            expCanvas.src = '';
        }
        if (expCover) expCover.style.display = 'block';
        if (vertPanelArtwork) vertPanelArtwork.classList.remove('has-canvas');
        if (vertPlayer) vertPlayer.classList.remove('has-canvas-playing');
        if (vertCanvas) {
            vertCanvas.style.display = 'none';
            vertCanvas.src = '';
        }
        if (vertCover) {
            vertCover.style.display = 'block';
            loadCover(t.id, vertCover, 800);
        }
    }

    if (vertCanvasToggle) {
        if (canvasUrl) {
            vertCanvasToggle.style.display = 'flex';
            vertCanvasToggle.classList.toggle('active', !canvasDisabled);
        } else {
            vertCanvasToggle.style.display = 'none';
        }
    }

    if (expAdaptiveBtn) {
        if (canvasUrl) {
            expAdaptiveBtn.classList.toggle('active', !canvasDisabled);
        } else {
            expAdaptiveBtn.classList.toggle('active', adaptiveMode);
        }
    }

    updateHeartUI(t.starred);
    if (expCoverIcon) expCoverIcon.style.display = 'none';
    if (expCover) {
        loadCover(t.id, expCover, 600);
        expCover.onload = () => updateAdaptiveBackground();
        expCover.onerror = () => {
            if (!canvasUrl) {
                expCover.style.display = 'none';
                if (expCoverIcon) expCoverIcon.style.display = 'block';
            }
        };
    }
}

function syncPlayPause(playing) {
    document.body.classList.toggle('is-playing', !!playing);
    if (iconPlay) iconPlay.style.display = playing ? 'none' : 'block';
    if (iconPause) iconPause.style.display = playing ? 'block' : 'none';
    if (expIconPlay) expIconPlay.style.display = playing ? 'none' : 'block';
    if (expIconPause) expIconPause.style.display = playing ? 'block' : 'none';
    if (vertIconPlay) vertIconPlay.style.display = playing ? 'none' : 'block';
    if (vertIconPause) vertIconPause.style.display = playing ? 'block' : 'none';
}

if (audio) {
    audio.addEventListener('loadedmetadata', () => {
        const d = getRealDuration();
        if (d) {
            if (timeTot) timeTot.textContent = fmt(d);
            if (expTimeTot) expTimeTot.textContent = fmt(d);
            if (vertTimeTot) vertTimeTot.textContent = fmt(d);
            if (qIdx >= 0) {
                document.querySelectorAll('.track-dur[data-id="' + queue[qIdx]?.id + '"]').forEach(dur => {
                    dur.textContent = fmt(d);
                });
                try {
                    const last = JSON.parse(localStorage.getItem('music_last') || '{}');
                    if (last && last.id === queue[qIdx].id) {
                        last.duration = d;
                        localStorage.setItem('music_last', JSON.stringify(last));
                    }
                } catch (e) { }
            }
        }
    });

    audio.addEventListener('durationchange', () => {
        if (!audio.duration || !isFinite(audio.duration)) return;
        const d = audio.duration;
        if (timeTot) timeTot.textContent = fmt(d);
        if (expTimeTot) expTimeTot.textContent = fmt(d);
        if (vertTimeTot) vertTimeTot.textContent = fmt(d);
    });

    audio.addEventListener('loadedmetadata', () => { _currentTrackReady = true; });
    audio.addEventListener('timeupdate', () => { _lastKnownTime = audio.currentTime; });
    audio.addEventListener('play', () => {
        if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
        syncPlayPause(true);
        updateSyncedLyricsState(true);
        const ct = queue && queue[qIdx];
        if (ct) updateMediaSession(ct);
        if (expCanvas && expCanvas.src && expCanvas.style.display !== 'none') {
            expCanvas.play().catch(e => console.log('[Canvas] Play failed:', e));
        }
        if (vertCanvas && vertCanvas.src && vertCanvas.style.display !== 'none') {
            vertCanvas.play().catch(e => console.log('[Vert Canvas] Play failed:', e));
        }
    });
    audio.addEventListener('playing', () => {
        _trackTransition = false;
        clearTimeout(_transitionTimer);
        _pendingBackgroundPlay = false;
        _retryCount = 0;
    });
    audio.addEventListener('pause', () => {
        if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
        if (!_trackTransition) syncPlayPause(false);
        if (expCanvas && expCanvas.style.display !== 'none') {
            expCanvas.pause();
        }
        if (vertCanvas && vertCanvas.style.display !== 'none') {
            vertCanvas.pause();
        }
    });
    audio.addEventListener('ended', () => {
        const wasTransitioning = _trackTransition;
        _trackTransition = false;
        if (wasTransitioning) return;
        const dur = getRealDuration();
        const cur = _lastKnownTime;
        const curTrack = queue[qIdx];
        const isPreview = curTrack && !isTrackInLibrary(curTrack) && (!!curTrack.streamUrl || String(curTrack.id).startsWith('deezer:') || String(curTrack.id).startsWith('http'));
        if (!isPreview && dur > 10 && cur < dur * 0.95) {
            if (_retryCount < 3) {
                _retryCount++;
                console.warn('[Audio] Premature stream end at', Math.round(cur) + 's', '/', Math.round(dur) + 's — retrying stream (attempt ' + _retryCount + '/3)');
                const savedPos = cur;
                const prevVol = gainNode ? gainNode.gain.value : audio.volume;
                applyVolume(0);
                const baseUrl = queue[qIdx]?.streamUrl || Navidrome.getStreamUrl(queue[qIdx].id);
                const retryUrl = baseUrl.includes('?') ? `${baseUrl}&_r=${Date.now()}` : `${baseUrl}?_r=${Date.now()}`;
                beginTrackTransition();
                audio.src = retryUrl;
                audio.load();

                const volRestoreTimer = setTimeout(() => applyVolume(prevVol), 5000);
                audio.addEventListener('loadedmetadata', () => {
                    clearTimeout(volRestoreTimer);
                    schedulePreloadNext();
                    const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
                    if (plugin && window.Capacitor.getPlatform() === 'ios') {
                        plugin.seek({ to: savedPos }).then(() => {
                            setTimeout(() => applyVolume(prevVol), 80);
                            audio.play().catch(e => console.error("Playback retry failed:", e));
                        }).catch(() => {
                            setTimeout(() => applyVolume(prevVol), 80);
                            audio.play().catch(e => console.error("Playback retry failed:", e));
                        });
                    } else {
                        try { audio.currentTime = savedPos; } catch (e) { }
                        setTimeout(() => applyVolume(prevVol), 80);
                        audio.play().catch(e => console.error("Playback retry failed:", e));
                    }
                }, { once: true });
                return;
            } else {
                console.warn('[Audio] Premature stream end retry limit reached. Advancing track.');
            }
        }
        nextTrack(true);
    });
    audio.addEventListener('error', () => {
        _trackTransition = false;
        console.error('Audio error on:', audio.src, audio.error?.message);
        if (audio._isRestoreInit && audio.paused) {
            audio._isRestoreInit = false;
            return;
        }
        const dur = getRealDuration();
        const cur = _lastKnownTime;
        const curTrack = queue[qIdx];
        const isPreview = curTrack && !isTrackInLibrary(curTrack) && (!!curTrack.streamUrl || String(curTrack.id).startsWith('deezer:') || String(curTrack.id).startsWith('http'));
        if (!isPreview && dur > 10 && cur < dur * 0.95) {
            if (_retryCount < 3) {
                _retryCount++;
                console.warn('[Audio] Error mid-stream. Retrying stream (attempt ' + _retryCount + '/3)...');
                const savedPos = cur;
                const prevVol = gainNode ? gainNode.gain.value : audio.volume;
                applyVolume(0);
                const baseUrl = queue[qIdx]?.streamUrl || Navidrome.getStreamUrl(queue[qIdx].id);
                const retryUrl = baseUrl.includes('?') ? `${baseUrl}&_r=${Date.now()}` : `${baseUrl}?_r=${Date.now()}`;
                beginTrackTransition();
                audio.src = retryUrl;
                audio.load();

                const volRestoreTimer = setTimeout(() => applyVolume(prevVol), 5000);
                audio.addEventListener('loadedmetadata', () => {
                    clearTimeout(volRestoreTimer);
                    schedulePreloadNext();
                    const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
                    if (plugin && window.Capacitor.getPlatform() === 'ios') {
                        plugin.seek({ to: savedPos }).then(() => {
                            setTimeout(() => applyVolume(prevVol), 80);
                            audio.play().catch(e => console.error("Playback retry failed:", e));
                        }).catch(() => {
                            setTimeout(() => applyVolume(prevVol), 80);
                            audio.play().catch(e => console.error("Playback retry failed:", e));
                        });
                    } else {
                        try { audio.currentTime = savedPos; } catch (e) { }
                        setTimeout(() => applyVolume(prevVol), 80);
                        audio.play().catch(e => console.error("Playback retry failed:", e));
                    }
                }, { once: true });
                return;
            } else {
                console.warn('[Audio] Error retry limit reached. Advancing track.');
            }
        }
        nextTrack(true);
    });
    audio.addEventListener('seeked', () => { seeking = false; _lastKnownTime = audio.currentTime; updateSyncedLyricsState(true, audio.currentTime); });
}

function getRealDuration() {
    const shimDur = audio?._duration;
    if (shimDur && shimDur > 0) return shimDur;
    if (audio?.duration && isFinite(audio.duration) && audio.duration > 0) return audio.duration;
    const t = queue?.[qIdx];
    return t?.duration ?? 0;
}

function setupSeekBar(el) {
    if (!el) return;
    let userPct = null;
    let lastHapticPct = -1;

    el.addEventListener('touchstart', () => { lastHapticPct = -1; triggerHaptic('SELECTION_START'); }, { passive: true });
    el.addEventListener('mousedown', () => { lastHapticPct = -1; triggerHaptic('SELECTION_START'); });

    el.oninput = () => {
        seeking = true;
        userPct = parseFloat(el.value);
        const rounded = Math.round(userPct);
        if (rounded !== lastHapticPct) {
            lastHapticPct = rounded;
            triggerHaptic('SELECTION_CHANGED');
        }
        const d = (audio && isFinite(audio.duration) && audio.duration > 0) ? audio.duration : getRealDuration();
        if (!d) return;
        const v = d * userPct / 100;
        if (progress) progress.value = userPct;
        if (expProgress) expProgress.value = userPct;
        if (vertProgress) vertProgress.value = userPct;
        if (timeCur) timeCur.textContent = fmt(v);
        if (expTimeCur) expTimeCur.textContent = fmt(v);
        if (vertTimeCur) vertTimeCur.textContent = fmt(v);
        if (typeof jamParty !== 'undefined' && jamParty.isConnected() && !jamParty.isApplyingRemote) {
            jamParty.sendScrubPreview(v);
        }
    };

    el.onchange = () => {
        triggerHaptic('SELECTION_END');
        if (userPct === null) return;
        const d = (audio && isFinite(audio.duration) && audio.duration > 0) ? audio.duration : getRealDuration();
        if (audio && d) {
            const target = d * userPct / 100;
            if (typeof _cleanupInitRestorePos === 'function') {
                _cleanupInitRestorePos();
                _cleanupInitRestorePos = null;
            }
            audio.currentTime = target;
            persistPlaybackPosition(true, target);
            updateSyncedLyricsState(true, target);
            syncAmLyricsTime(target);
            if (typeof jamParty !== 'undefined' && jamParty.isConnected() && !jamParty.isApplyingRemote) {
                jamParty.sendSeek(target, !audio.paused);
            }
        }
        userPct = null;
    };
}

setupSeekBar(progress);
setupSeekBar(expProgress);
setupSeekBar(vertProgress);

[progress, expProgress, vertProgress].forEach(el => {
    if (!el) return;
    el.addEventListener('touchend', () => {
        setTimeout(() => { if (seeking) seeking = false; }, 300);
    });
    el.addEventListener('touchcancel', () => { seeking = false; });
    el.addEventListener('pointercancel', () => { seeking = false; });
});

function setVolume(value) {
    const v = value / 100;
    if (audio) applyVolume(Math.pow(v, 3));
    muted = v === 0;
    if (v > 0) lastVol = parseInt(value);
    const iconHtml = v === 0 ? volIcons.muted : v < 0.5 ? volIcons.low : volIcons.high;
    if (volumeIcon) volumeIcon.innerHTML = iconHtml;
    if (expVolumeIcon) expVolumeIcon.innerHTML = iconHtml;
    if (vertVolumeBtnIcon) vertVolumeBtnIcon.innerHTML = iconHtml;
    if (volumeSlider) volumeSlider.value = value;
    if (expVolumeSlider) expVolumeSlider.value = value;
    if (vertVolumeSlider) vertVolumeSlider.value = value;
    localStorage.setItem('music_vol', value);
}

function toggleMute() {
    if (muted) {
        setVolume(lastVol);
    } else {
        lastVol = parseInt(volumeSlider ? volumeSlider.value : expVolumeSlider ? expVolumeSlider.value : '80');
        setVolume(0);
        muted = true;
    }
}

let lastHapticVol = -1;
if (volumeSlider) {
    volumeSlider.addEventListener('touchstart', () => { lastHapticVol = -1; triggerHaptic('SELECTION_START'); }, { passive: true });
    volumeSlider.addEventListener('mousedown', () => { lastHapticVol = -1; triggerHaptic('SELECTION_START'); });
    volumeSlider.addEventListener('input', () => {
        const val = parseInt(volumeSlider.value, 10);
        if (val !== lastHapticVol) {
            lastHapticVol = val;
            triggerHaptic('SELECTION_CHANGED');
        }
        setVolume(val);
    });
    volumeSlider.addEventListener('change', () => triggerHaptic('SELECTION_END'));
    volumeSlider.addEventListener('wheel', (e) => {
        e.preventDefault();
        const delta = e.deltaY > 0 ? -5 : 5;
        setVolume(Math.max(0, Math.min(100, parseInt(volumeSlider.value) + delta)));
    });
}
if (volumeIcon) volumeIcon.addEventListener('click', toggleMute);

let lastHapticExpVol = -1;
if (expVolumeSlider) {
    expVolumeSlider.addEventListener('touchstart', () => { lastHapticExpVol = -1; triggerHaptic('SELECTION_START'); }, { passive: true });
    expVolumeSlider.addEventListener('mousedown', () => { lastHapticExpVol = -1; triggerHaptic('SELECTION_START'); });
    expVolumeSlider.addEventListener('input', () => {
        const val = parseInt(expVolumeSlider.value, 10);
        if (val !== lastHapticExpVol) {
            lastHapticExpVol = val;
            triggerHaptic('SELECTION_CHANGED');
        }
        setVolume(val);
    });
    expVolumeSlider.addEventListener('change', () => triggerHaptic('SELECTION_END'));
    expVolumeSlider.addEventListener('wheel', (e) => {
        e.preventDefault();
        const delta = e.deltaY > 0 ? -5 : 5;
        setVolume(Math.max(0, Math.min(100, parseInt(expVolumeSlider.value) + delta)));
    });
}
if (expVolumeIcon) expVolumeIcon.addEventListener('click', toggleMute);

let lastHapticVertVol = -1;

function updateVertVolumeFromY(clientY) {
    if (!vertVolumePopup) return;
    const rect = vertVolumePopup.getBoundingClientRect();
    const pad = 12;
    const top = rect.top + pad;
    const bottom = rect.bottom - pad;
    const height = bottom - top;
    if (height <= 0) return;
    const clampedY = Math.max(top, Math.min(bottom, clientY));
    const percent = Math.round(((bottom - clampedY) / height) * 100);
    if (percent !== lastHapticVertVol) {
        lastHapticVertVol = percent;
        triggerHaptic('SELECTION_CHANGED');
    }
    setVolume(percent);
}

if (vertVolumeSlider) {
    vertVolumeSlider.addEventListener('touchstart', () => {
        lastHapticVertVol = -1;
        triggerHaptic('SELECTION_START');
        if (vertVolumeWrap) vertVolumeWrap.classList.add('open');
    }, { passive: true });
    vertVolumeSlider.addEventListener('mousedown', () => {
        lastHapticVertVol = -1;
        triggerHaptic('SELECTION_START');
        if (vertVolumeWrap) vertVolumeWrap.classList.add('open');
    });
    vertVolumeSlider.addEventListener('input', () => {
        const val = parseInt(vertVolumeSlider.value, 10);
        if (val !== lastHapticVertVol) {
            lastHapticVertVol = val;
            triggerHaptic('SELECTION_CHANGED');
        }
        setVolume(val);
    });
    vertVolumeSlider.addEventListener('change', () => triggerHaptic('SELECTION_END'));
}

let isDraggingVertVol = false;
if (vertVolumePopup) {
    vertVolumePopup.addEventListener('mousedown', (e) => {
        isDraggingVertVol = true;
        if (vertVolumeWrap) vertVolumeWrap.classList.add('open');
        updateVertVolumeFromY(e.clientY);
    });
    vertVolumePopup.addEventListener('touchstart', (e) => {
        isDraggingVertVol = true;
        if (vertVolumeWrap) vertVolumeWrap.classList.add('open');
        if (e.touches && e.touches[0]) updateVertVolumeFromY(e.touches[0].clientY);
    }, { passive: true });
}

window.addEventListener('mousemove', (e) => {
    if (isDraggingVertVol) {
        updateVertVolumeFromY(e.clientY);
    }
});
window.addEventListener('touchmove', (e) => {
    if (isDraggingVertVol && e.touches && e.touches[0]) {
        updateVertVolumeFromY(e.touches[0].clientY);
    }
}, { passive: true });

window.addEventListener('mouseup', () => {
    if (isDraggingVertVol) {
        isDraggingVertVol = false;
        triggerHaptic('SELECTION_END');
    }
    if (vertVolumeWrap) vertVolumeWrap.classList.remove('open');
});
window.addEventListener('touchend', () => {
    if (isDraggingVertVol) {
        isDraggingVertVol = false;
        triggerHaptic('SELECTION_END');
    }
    if (vertVolumeWrap) vertVolumeWrap.classList.remove('open');
});

if (vertVolumeWrap) {
    vertVolumeWrap.addEventListener('wheel', (e) => {
        e.preventDefault();
        const cur = parseInt(vertVolumeSlider ? vertVolumeSlider.value : localStorage.getItem('music_vol') || '80', 10);
        const delta = e.deltaY > 0 ? -5 : 5;
        setVolume(Math.max(0, Math.min(100, cur + delta)));
    }, { passive: false });
}
if (vertVolumeBtn) vertVolumeBtn.addEventListener('click', toggleMute);

if (expHeartBtn) {
    expHeartBtn.onclick = () => {
        window.toggleStarCurrent();
    };
}
if (vertStarBtn) {
    vertStarBtn.onclick = () => {
        window.toggleStarCurrent();
    };
}

const ctxFavorite = document.getElementById('ctx-favorite');
const ctxUnfavorite = document.getElementById('ctx-unfavorite');

if (ctxFavorite) {
    ctxFavorite.onclick = async () => {
        if (!ctxTrack) return;
        const t = ctxTrack;
        closeCtxMenu();
        t.starred = true;

        const currentTrack = queue[qIdx];
        if (currentTrack && currentTrack.id === t.id) {
            updateHeartUI(true);
            syncStarredStateNatively(true);
        }

        try {
            const ok = await Navidrome.starTrack(t.id, true);
            if (ok) {
                showToast('Added to Favorites');
                if (currentPlaylist && currentPlaylist.id === 'smart:favorites') {
                    const tracksList = await Navidrome.getFavorites();
                    currentPlaylist.tracks = tracksList.map(x => ({ trackId: x.id, title: x.title, artist: x.artist, album: x.album }));
                    renderPlaylistDetail(currentPlaylist);
                }
            } else {
                t.starred = false;
                if (currentTrack && currentTrack.id === t.id) {
                    updateHeartUI(false);
                    syncStarredStateNatively(false);
                }
                showToast('Failed to update favorite status');
            }
        } catch (e) {
            console.error(e);
            t.starred = false;
            if (currentTrack && currentTrack.id === t.id) {
                updateHeartUI(false);
                syncStarredStateNatively(false);
            }
            showToast('Error updating favorite status');
        }
    };
}

if (ctxUnfavorite) {
    ctxUnfavorite.onclick = async () => {
        if (!ctxTrack) return;
        const t = ctxTrack;
        closeCtxMenu();
        t.starred = false;

        const currentTrack = queue[qIdx];
        if (currentTrack && currentTrack.id === t.id) {
            updateHeartUI(false);
            syncStarredStateNatively(false);
        }

        try {
            const ok = await Navidrome.starTrack(t.id, false);
            if (ok) {
                showToast('Removed from Favorites');
                if (currentPlaylist && currentPlaylist.id === 'smart:favorites') {
                    const tracksList = await Navidrome.getFavorites();
                    currentPlaylist.tracks = tracksList.map(x => ({ trackId: x.id, title: x.title, artist: x.artist, album: x.album }));
                    renderPlaylistDetail(currentPlaylist);
                }
            } else {
                t.starred = true;
                if (currentTrack && currentTrack.id === t.id) {
                    updateHeartUI(true);
                    syncStarredStateNatively(true);
                }
                showToast('Failed to update favorite status');
            }
        } catch (e) {
            console.error(e);
            t.starred = true;
            if (currentTrack && currentTrack.id === t.id) {
                updateHeartUI(true);
                syncStarredStateNatively(true);
            }
            showToast('Error updating favorite status');
        }
    };
}

window.toggleStarCurrent = async function () {
    const t = queue[qIdx];
    if (!t) return;
    triggerHaptic('IMPACT_MEDIUM');

    const isInLibrary = isTrackInLibrary(t);
    const isPreview = t && !isInLibrary && (String(t.id).startsWith('deezer:') || String(t.id).startsWith('http') || !!t.link || !!t.streamUrl);

    if (isPreview) {
        let wishlist = [];
        try { wishlist = JSON.parse(localStorage.getItem('jam_wishlist_items') || '[]'); } catch (_) { }
        const isWishlisted = wishlist.some(x => String(x.id) === String(t.id));

        if (isWishlisted) {
            wishlist = wishlist.filter(x => String(x.id) !== String(t.id));
            localStorage.setItem('jam_wishlist_items', JSON.stringify(wishlist));
            refreshHomeCollectionCard();
            renderPlaylists();
            showToast('Removed from Wishlist');
            updateHeartUI(t);
            syncStarredStateNatively(false, true);
            if (currentPlaylist && currentPlaylist.id === 'smart:wishlist') {
                const tracksList = wishlist.map(item => {
                    trackMap.set(item.id, item);
                    return { trackId: item.id, title: item.title, artist: item.artist, album: item.album };
                });
                currentPlaylist = { ...currentPlaylist, tracks: tracksList };
                renderPlaylistDetail(currentPlaylist);
            }
            fetch('/api/wishlist', {
                method: 'DELETE',
                headers: { ...hget(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: t.id })
            }).catch(() => { });
        } else {
            const item = {
                id: t.id,
                title: t.title || '',
                artist: t.artist || '',
                album: t.album || '',
                coverUrl: t.coverUrl || '',
                streamUrl: t.streamUrl || '',
                link: t.link || t.streamUrl || ''
            };
            if (!wishlist.some(x => String(x.id) === String(t.id))) {
                wishlist.push(item);
                localStorage.setItem('jam_wishlist_items', JSON.stringify(wishlist));
                refreshHomeCollectionCard();
                renderPlaylists();
            }
            showToast('Saved to Wishlist');
            updateHeartUI(t);
            syncStarredStateNatively(true, true);
            if (currentPlaylist && currentPlaylist.id === 'smart:wishlist') {
                const tracksList = wishlist.map(item => {
                    trackMap.set(item.id, item);
                    return { trackId: item.id, title: item.title, artist: item.artist, album: item.album };
                });
                currentPlaylist = { ...currentPlaylist, tracks: tracksList };
                renderPlaylistDetail(currentPlaylist);
            }
            fetch('/api/wishlist', {
                method: 'POST',
                headers: { ...hget(), 'Content-Type': 'application/json' },
                body: JSON.stringify(item)
            }).catch(() => { });
        }
        return;
    }

    const nextStarredState = !t.starred;
    t.starred = nextStarredState;
    updateHeartUI(nextStarredState);
    syncStarredStateNatively(nextStarredState, false);

    try {
        const ok = await Navidrome.starTrack(t.id, nextStarredState);
        if (ok) {
            showToast(nextStarredState ? 'Added to Favorites' : 'Removed from Favorites');
            if (currentPlaylist && currentPlaylist.id === 'smart:favorites') {
                const tracksList = await Navidrome.getFavorites();
                currentPlaylist.tracks = tracksList.map(x => ({ trackId: x.id, title: x.title, artist: x.artist, album: x.album }));
                renderPlaylistDetail(currentPlaylist);
            }
        } else {
            t.starred = !nextStarredState;
            updateHeartUI(!nextStarredState);
            syncStarredStateNatively(!nextStarredState, false);
            showToast('Failed to update favorite status');
        }
    } catch (e) {
        console.error(e);
        t.starred = !nextStarredState;
        updateHeartUI(!nextStarredState);
        syncStarredStateNatively(!nextStarredState, false);
        showToast('Error updating favorite status');
    }
};

function togglePlayPause() {
    if (!audio) return;
    if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => { });
    }
    if (!audio.paused) {
        audio.pause();
        if (typeof jamParty !== 'undefined' && jamParty.isConnected() && !jamParty.isApplyingRemote) {
            jamParty.sendPause(audio.currentTime || 0);
        }
        return;
    }
    audio._isRestoreInit = false;
    const activeTrack = (qIdx >= 0 && queue[qIdx]) ? queue[qIdx] : null;
    if (!audio.src && activeTrack) {
        const streamUrl = activeTrack.streamUrl || Navidrome.getStreamUrl(activeTrack.id);
        if (streamUrl) {
            audio.preload = 'auto';
            setAudioMetadata(activeTrack);
            audio.src = streamUrl;
            audio.load();
        }
    }
    const playPromise = audio.play();
    if (typeof jamParty !== 'undefined' && jamParty.isConnected() && !jamParty.isApplyingRemote) {
        jamParty.sendPlay(audio.currentTime || 0);
    }
    if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(err => {
            if (err && err.name === 'AbortError') return;
            console.warn('[Audio] play() rejected, attempting stream recovery:', err);
            if (!activeTrack) return;
            const baseUrl = activeTrack.streamUrl || Navidrome.getStreamUrl(activeTrack.id);
            if (!baseUrl) return;
            const resumeAt = audio.currentTime || 0;
            const retryUrl = baseUrl.includes('?') ? `${baseUrl}&_r=${Date.now()}` : `${baseUrl}?_r=${Date.now()}`;
            audio.src = retryUrl;
            audio.load();
            if (resumeAt > 1) {
                audio.addEventListener('loadedmetadata', () => {
                    try { audio.currentTime = resumeAt; } catch (_) { }
                }, { once: true });
            }
            audio.play().catch(e => console.error('[Audio] Recovery play() failed:', e));
        });
    }
}

if (btnPlay) btnPlay.onclick = () => { triggerHaptic('IMPACT_MEDIUM'); togglePlayPause(); };
if (btnPrev) btnPrev.onclick = () => { triggerHaptic('IMPACT_LIGHT'); prevTrack(); };
if (btnNext) btnNext.onclick = () => { triggerHaptic('IMPACT_LIGHT'); nextTrack(); };

function applyShuffle() {
    [btnShuffle, expShuffle, vertShuffle].forEach(btn => {
        if (!btn) return;
        btn.classList.toggle('active', !!shuffle);
        btn.style.color = shuffle ? 'var(--accent)' : 'var(--muted)';
        btn.title = shuffle ? 'Shuffle: On' : 'Shuffle: Off';
    });
    notifyNativePlaybackState();
}

if (btnShuffle) {
    btnShuffle.onclick = () => {
        triggerHaptic('IMPACT_LIGHT');
        shuffle = !shuffle;
        localStorage.setItem('music_shuffle', shuffle);
        applyShuffle();
        if (shuffle && queue.length > 1 && qIdx < queue.length - 1) {
            let rest = queue.slice(qIdx + 1);
            for (let i = rest.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [rest[i], rest[j]] = [rest[j], rest[i]];
            }
            queue = [...queue.slice(0, qIdx + 1), ...rest];
            saveQueueState();
            if (queueOpen) renderQueue();
            renderVertQueue();
        }
    };
}
if (vertShuffle) vertShuffle.onclick = () => btnShuffle && btnShuffle.onclick();
if (vertPlay) vertPlay.onclick = () => btnPlay && btnPlay.click();
if (vertPrev) vertPrev.onclick = () => btnPrev && btnPrev.click();
if (vertNext) vertNext.onclick = () => btnNext && btnNext.click();

const btnRepeat = document.getElementById('btn-repeat');

const repeatIcons = {
    off: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg>`,
    all: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg>`,
    one: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/><text x="12" y="15.5" text-anchor="middle" font-size="9" font-weight="bold" fill="currentColor">1</text></svg>`
};

const volIcons = {
    muted: `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27l4.73 4.73H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"/></svg>`,
    low: `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M18.5 12c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM5 9v6h4l5 5V4L9 9H5z"/></svg>`,
    high: `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>`
};

function applyRepeat() {
    [btnRepeat, expRepeat, vertRepeat].forEach(btn => {
        if (!btn) return;
        btn.dataset.mode = repeatMode;
        btn.innerHTML = repeatIcons[repeatMode];
        btn.title = 'Repeat: ' + repeatMode.charAt(0).toUpperCase() + repeatMode.slice(1);
        btn.classList.toggle('active', repeatMode !== 'off');
        btn.classList.toggle('data-mode-one', repeatMode === 'one');
        btn.style.color = repeatMode !== 'off' ? 'var(--accent)' : 'var(--muted)';
    });
    notifyNativePlaybackState();
}

applyRepeat();

if (btnRepeat) {
    btnRepeat.onclick = () => {
        triggerHaptic('IMPACT_LIGHT');
        const modes = ['off', 'all', 'one'];
        repeatMode = modes[(modes.indexOf(repeatMode) + 1) % 3];
        localStorage.setItem('music_repeat', repeatMode);
        applyRepeat();
        if (audio?.src) preloadNextTrack();
        if (typeof jamParty !== 'undefined' && jamParty.isConnected() && !jamParty.isApplyingRemote) {
            jamParty.sendState('repeat_change');
        }
    };
}
if (expRepeat) expRepeat.onclick = () => btnRepeat && btnRepeat.onclick();
if (vertRepeat) vertRepeat.onclick = () => btnRepeat && btnRepeat.onclick();

function nextTrack(isAuto = false) {
    if (!queue.length) return;
    if (isAuto && typeof jamParty !== 'undefined' && jamParty.isConnected() && !jamParty.isApplyingRemote) {
        jamParty.sendTrackEnded();
        return;
    }
    if (isAuto && qIdx >= 0 && queue[qIdx]) {
        const finishedTrack = queue[qIdx];
        if (repeatMode === 'one') {
            recordRecentlyPlayed(finishedTrack);
            play(queue[qIdx], qIdx);
            return;
        }
        const isLast = qIdx >= queue.length - 1;
        if (repeatMode === 'off' && isLast) {
            _activelyPlayingTrackId = null;
            recordRecentlyPlayed(finishedTrack);
            if (typeof syncPlayPause === 'function') syncPlayPause(false);
            if (audio && window.Capacitor && window.Capacitor.getPlatform() === 'ios' && queue[qIdx]) {
                const t = queue[qIdx];
                setAudioMetadata(t);
                audio.src = t.streamUrl || Navidrome.getStreamUrl(t.id);
                schedulePreloadNext();
            }
            return;
        }
        qIdx = (qIdx + 1) % queue.length;
        _activelyPlayingTrackId = queue[qIdx]?.id || null;
        recordRecentlyPlayed(finishedTrack);
        play(queue[qIdx], qIdx); updateActive(); renderQueue(); renderVertQueue();
        return;
    }
    const isLast = qIdx >= queue.length - 1;
    if (repeatMode === 'off' && isLast) {
        return;
    }
    qIdx = (qIdx + 1) % queue.length;
    play(queue[qIdx], qIdx); updateActive(); renderQueue(); renderVertQueue();
}

function prevTrack(force = false) {
    if (!queue.length) return;
    if (!force && audio && audio.currentTime > 3) {
        audio.currentTime = 0;
        if (typeof jamParty !== 'undefined' && jamParty.isConnected() && !jamParty.isApplyingRemote) {
            jamParty.sendSeek(0, !audio.paused);
        }
        return;
    }
    if (repeatMode === 'off' && qIdx === 0) {
        if (audio) {
            audio.currentTime = 0;
            if (typeof jamParty !== 'undefined' && jamParty.isConnected() && !jamParty.isApplyingRemote) {
                jamParty.sendSeek(0, !audio.paused);
            }
        }
        return;
    }
    qIdx = (qIdx - 1 + queue.length) % queue.length;
    play(queue[qIdx], qIdx); updateActive(); renderQueue(); renderVertQueue();
}

function updateActive() {
    document.querySelectorAll('.track.active').forEach(e => e.classList.remove('active'));
    if (qIdx >= 0 && queue[qIdx]?.id) {
        document.querySelectorAll(`.track[data-id="${queue[qIdx].id}"]`).forEach(row => row.classList.add('active'));
    }
    if (queueOpen) renderQueue();
    if (isVertQueueActive()) renderVertQueue(); else _vertQueueDirty = true;
}

document.addEventListener('keydown', e => {
    if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
    if (e.key === ' ') { e.preventDefault(); togglePlayPause(); }
    if (e.key === 'ArrowRight') nextTrack();
    if (e.key === 'ArrowLeft') prevTrack();
});

if (expPlay) expPlay.onclick = () => { triggerHaptic('IMPACT_MEDIUM'); togglePlayPause(); };
if (expPrev) expPrev.onclick = () => { triggerHaptic('IMPACT_LIGHT'); prevTrack(); };
if (expNext) expNext.onclick = () => { triggerHaptic('IMPACT_LIGHT'); nextTrack(); };
if (expShuffle) expShuffle.onclick = () => btnShuffle && btnShuffle.onclick();

function scrollExpandedPlayerTo(top, behavior = 'smooth') {
    if (!expPlayer) return;
    expPlayer.scrollTo({ top, behavior });
}

let _savedScrollY = 0;

function openExpandedPlayer(options = {}) {
    const { revealLyrics = false } = options;
    playerExpanded = true;
    invalidateLyricScrollCache();

    _savedScrollY = window.scrollY;
    document.body.style.position = 'fixed';
    document.body.style.width = '100%';
    document.body.style.top = `-${_savedScrollY}px`;

    document.body.classList.add('player-open');
    document.documentElement.classList.add('player-open');
    if (expPlayer) expPlayer.classList.add('open');
    if (vertPlayer) vertPlayer.classList.add('hidden');
    if (lyricsPanel) lyricsPanel.classList.remove('open');
    if (lyricsBtn) lyricsBtn.classList.remove('active');
    lyricsOpen = false;
    if (queueOpen) {
        if (queuePanel) queuePanel.classList.remove('open');
        if (queueBtn) queueBtn.classList.remove('active');
        if (expQueueBtn) expQueueBtn.classList.remove('active');
        queueOpen = false;
    }
    if (qIdx >= 0 && queue[qIdx]) {
        updateExpandedNowPlaying(queue[qIdx]);
        updateAdaptiveBackground();
    }
    requestAnimationFrame(() => adjustExpTitleMarquee());
    setTimeout(() => adjustExpTitleMarquee(), 420);

    if (!isMobile()) {
        setDesktopExpandedLyricsOpen(revealLyrics);
    }

    if (revealLyrics) {
        if (!isMobile()) {
            updateSyncedLyricsState(true);
            return;
        }
        openLyricsCard();
        updateSyncedLyricsState(true);
        return;
    }

    closeLyricsCard();
    requestAnimationFrame(() => scrollExpandedPlayerTo(0, 'auto'));
    updateSyncedLyricsState(true);
}

function closeExpandedPlayer() {
    playerExpanded = false;
    invalidateLyricScrollCache();

    document.body.classList.remove('player-open');
    document.documentElement.classList.remove('player-open');
    document.body.style.position = '';
    document.body.style.width = '';
    document.body.style.top = '';
    window.scrollTo(0, _savedScrollY);

    if (expPlayer) { expPlayer.classList.remove('open'); expPlayer.style.background = ''; }
    closeLyricsCard();
    setDesktopExpandedLyricsOpen(false);
    setDesktopExpandedQueueOpen(false);
    updateStatusBar();
    updateDesktopPlayerVisibility();
}

if (expCollapse) expCollapse.onclick = closeExpandedPlayer;
if (expDesktopCollapse) expDesktopCollapse.onclick = closeExpandedPlayer;
let _expBackdropPressStarted = false;
if (expPlayer) {
    expPlayer.addEventListener('pointerdown', e => {
        _expBackdropPressStarted = (e.target === expPlayer);
    });
    expPlayer.addEventListener('click', e => {
        const shouldClose = _expBackdropPressStarted && e.target === expPlayer;
        _expBackdropPressStarted = false;
        if (shouldClose) closeExpandedPlayer();
    });
}

let desktopExpandedQueueOpen = false;
let expDesktopQueueObserver = null;

function setDesktopExpandedLyricsOpen(open) {
    desktopExpandedLyricsOpen = !!open;
    if (desktopExpandedLyricsOpen && desktopExpandedQueueOpen) {
        setDesktopExpandedQueueOpen(false);
    }
    invalidateLyricScrollCache();
    if (expPlayer) expPlayer.classList.toggle('desktop-lyrics-open', desktopExpandedLyricsOpen);
    if (expContent) expContent.classList.toggle('desktop-lyrics-open', desktopExpandedLyricsOpen);
    if (expLyricsToggle) expLyricsToggle.classList.toggle('active', desktopExpandedLyricsOpen);
    if (desktopExpandedLyricsOpen) {
        if (audio) syncAmLyricsTime(audio.currentTime);
        updateSyncedLyricsState(true);
        requestAnimationFrame(() => scrollExpandedPlayerTo(0, 'auto'));
    }
    setTimeout(() => adjustExpTitleMarquee(), 400);
}

function setDesktopExpandedQueueOpen(open) {
    desktopExpandedQueueOpen = !!open;
    if (desktopExpandedQueueOpen && desktopExpandedLyricsOpen) {
        setDesktopExpandedLyricsOpen(false);
    }
    if (expPlayer) expPlayer.classList.toggle('desktop-queue-open', desktopExpandedQueueOpen);
    if (expContent) expContent.classList.toggle('desktop-queue-open', desktopExpandedQueueOpen);
    if (expQueueBtn) expQueueBtn.classList.toggle('active', desktopExpandedQueueOpen);
    if (desktopExpandedQueueOpen) {
        renderExpDesktopQueue();
        requestAnimationFrame(() => scrollExpandedPlayerTo(0, 'auto'));
    }
    setTimeout(() => adjustExpTitleMarquee(), 400);
}

let swipeStartX = 0, swipeStartY = 0, swipeDeltaY = 0, swipeStartTime = 0, isPanelSwiping = false, swipeTarget = null;
const SWIPE_THRESHOLD = 50;

if (player) {
    player.addEventListener('touchstart', e => {
        if (e.target.tagName === 'INPUT' || !isMobile()) return;
        if (window.innerHeight - e.touches[0].clientY < 30) return;
        swipeStartX = e.touches[0].clientX;
        swipeStartY = e.touches[0].clientY;
        swipeStartTime = Date.now();
        swipeDeltaY = 0;
        isPanelSwiping = true;
        swipeTarget = 'expand';
    }, { passive: true });
}

if (expPlayer) {
    expPlayer.addEventListener('touchstart', e => {
        if (e.target.tagName === 'INPUT' || !isMobile()) return;
        if (expPlayer.scrollTop > 5) { swipeTarget = null; isPanelSwiping = false; return; }
        swipeStartX = e.touches[0].clientX;
        swipeStartY = e.touches[0].clientY;
        swipeStartTime = Date.now();
        swipeDeltaY = 0;
        isPanelSwiping = true;
        swipeTarget = 'collapse';
    }, { passive: true });
}

document.addEventListener('touchmove', e => {
    if (!isPanelSwiping) return;
    const deltaX = e.touches[0].clientX - swipeStartX;
    swipeDeltaY = e.touches[0].clientY - swipeStartY;

    if (Math.abs(deltaX) > 20 && Math.abs(deltaX) > Math.abs(swipeDeltaY)) {
        isPanelSwiping = false;
        swipeTarget = null;
        if (expPlayer) { expPlayer.classList.remove('swiping'); expPlayer.style.transform = ''; }
        if (queuePanel) { queuePanel.classList.remove('swiping'); queuePanel.style.transform = ''; }
        return;
    }

    if (swipeTarget === 'expand' && swipeDeltaY < 0) {
        const translate = Math.max(0, 100 + (swipeDeltaY / window.innerHeight) * 100);
        expPlayer.classList.add('swiping');
        expPlayer.style.transform = `translateY(${translate}%)`;
    } else if (swipeTarget === 'collapse' && swipeDeltaY > 0) {
        const translate = Math.min(100, (swipeDeltaY / window.innerHeight) * 100);
        expPlayer.classList.add('swiping');
        expPlayer.style.transform = `translateY(${translate}%)`;
    } else if (swipeTarget === 'queue-swipe' && swipeDeltaY > 0) {
        const translate = Math.max(0, Math.min(100, 40 + (swipeDeltaY / window.innerHeight) * 100));
        queuePanel.classList.add('swiping');
        queuePanel.style.transform = `translateY(${translate}%)`;
    }
}, { passive: true });

document.addEventListener('touchend', () => {
    if (!isPanelSwiping) return;
    const duration = Date.now() - swipeStartTime;
    const velocity = Math.abs(swipeDeltaY) / duration;
    isPanelSwiping = false;

    if (!isMobile()) { swipeTarget = null; return; }

    const isFlick = velocity > 0.5;
    const isPastThreshold = Math.abs(swipeDeltaY) > SWIPE_THRESHOLD;

    if (swipeTarget === 'expand') {
        expPlayer.classList.remove('swiping');
        expPlayer.style.transform = '';
        if ((isFlick && swipeDeltaY < 0) || (isPastThreshold && swipeDeltaY < -SWIPE_THRESHOLD)) openExpandedPlayer();
    } else if (swipeTarget === 'collapse') {
        expPlayer.classList.remove('swiping');
        expPlayer.style.transform = '';
        if ((isFlick && swipeDeltaY > 0) || (isPastThreshold && swipeDeltaY > SWIPE_THRESHOLD)) closeExpandedPlayer();
    } else if (swipeTarget === 'queue-swipe') {
        queuePanel.classList.remove('swiping');
        queuePanel.style.transform = '';
        const finalTranslate = 40 + (swipeDeltaY / window.innerHeight) * 100;
        if ((isFlick && swipeDeltaY > 0 && finalTranslate > 55) || finalTranslate > 70) closeQueuePanel();
    }
    swipeTarget = null;
}, { passive: true });

document.addEventListener('touchcancel', () => {
    if (!isPanelSwiping) return;
    isPanelSwiping = false;
    if (swipeTarget === 'expand' && expPlayer) { expPlayer.classList.remove('swiping'); expPlayer.style.transform = ''; }
    else if (swipeTarget === 'collapse' && expPlayer) { expPlayer.classList.remove('swiping'); expPlayer.style.transform = ''; }
    else if (swipeTarget === 'queue-swipe' && queuePanel) { queuePanel.classList.remove('swiping'); queuePanel.style.transform = ''; }
    swipeTarget = null;
}, { passive: true });

function bindBackSwipe(el, onBack, shouldStart) {
    if (!el) return;
    let startX = null, startY = null, deltaX = 0, active = false;
    let samples = [];

    function velocity() {
        if (samples.length < 2) return 0;
        const recent = samples.slice(-4);
        const dt = recent[recent.length - 1].t - recent[0].t;
        const dx = recent[recent.length - 1].x - recent[0].x;
        return dt > 0 ? dx / dt : 0;
    }

    el.addEventListener('touchstart', e => {
        if (!isMobile()) return;
        if (shouldStart && !shouldStart()) return;
        if (e.touches[0].clientX > 30) return;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        deltaX = 0; active = false;
        samples = [{ x: startX, t: Date.now() }];
    }, { passive: true });

    el.addEventListener('touchmove', e => {
        if (startX === null) return;
        if (shouldStart && !shouldStart()) { startX = null; return; }
        const currentX = e.touches[0].clientX;
        const currentY = e.touches[0].clientY;
        deltaX = currentX - startX;
        const deltaY = currentY - startY;
        samples.push({ x: currentX, t: Date.now() });
        if (samples.length > 6) samples.shift();
        if (!active) {
            if (Math.abs(deltaY) > 15 && Math.abs(deltaY) > Math.abs(deltaX)) { startX = null; return; }
            if (deltaX > 10) { active = true; el.style.transition = 'none'; }
        }
        if (active && deltaX > 0) { if (e.cancelable) e.preventDefault(); el.style.transform = `translate3d(${deltaX}px,0,0)`; }
    }, { passive: false });

    el.addEventListener('touchend', () => {
        if (!active) { startX = null; return; }
        active = false;
        const vel = velocity();
        if (deltaX > 90 || vel > 0.4) {
            el.style.transition = 'transform 0.25s cubic-bezier(0.4, 0, 1, 1)';
            el.style.transform = 'translate3d(100vw,0,0)';
            setTimeout(() => { onBack(); el.style.transform = ''; el.style.transition = ''; }, 260);
        } else {
            el.style.transition = 'transform 0.38s cubic-bezier(0.175, 0.885, 0.32, 1.075)';
            el.style.transform = 'translate3d(0,0,0)';
            setTimeout(() => { el.style.transition = ''; el.style.transform = ''; }, 400);
        }
        startX = null;
    }, { passive: true });

    el.addEventListener('touchcancel', () => {
        if (active) {
            el.style.transition = 'transform 0.38s cubic-bezier(0.175, 0.885, 0.32, 1.075)';
            el.style.transform = 'translate3d(0,0,0)';
            setTimeout(() => { el.style.transform = ''; el.style.transition = ''; }, 400);
        }
        active = false; startX = null;
    }, { passive: true });
}

bindBackSwipe(playlistDetail, closePlaylistDetail, () => !!currentPlaylist);
bindBackSwipe(trackList, closeDetailView, () => !!currentDetailView);

function closeQueuePanel() {
    queueOpen = false;
    if (queuePanel) { queuePanel.classList.remove('open'); queuePanel.style.transform = ''; }
    if (queueBtn) queueBtn.classList.remove('active');
    if (expQueueBtn) expQueueBtn.classList.remove('active');
}

function removeFromQueue(idx) {
    const wasPlayingCurrent = (idx === qIdx);
    const wasPaused = audio ? audio.paused : true;
    queue.splice(idx, 1);
    if (!queue.length) {
        qIdx = -1;
        if (audio) {
            audio.pause();
            audio.src = '';
        }
        if (player) player.classList.add('hidden');
        updateDesktopPlayerVisibility();
        updateActive();
        renderQueue();
        saveQueueState();
        return;
    }
    if (idx < qIdx) {
        qIdx--;
    } else if (wasPlayingCurrent) {
        if (qIdx >= queue.length) qIdx = 0;
        if (!wasPaused) {
            play(queue[qIdx], qIdx);
            return;
        } else {
            const t = queue[qIdx];
            setAudioMetadata(t);
            if (audio) {
                audio.src = t.streamUrl || Navidrome.getStreamUrl(t.id);
                audio.load();
            }
            updatePlayerMetadata(t);
            updateExpandedNowPlaying(t);
            updateMediaSession(t);
            loadLyrics(t);
            updateActive();
        }
    }
    renderQueue();
    saveQueueState();
}

const handle = document.getElementById('expand-handle');
if (handle) {
    handle.addEventListener('click', e => {
        e.preventDefault();
        if (!playerExpanded) openExpandedPlayer();
    });
}

[document.getElementById('player-left'), document.getElementById('player-meta-mobile')].forEach(el => {
    if (el) el.addEventListener('click', (e) => {
        if (!e.target.closest('button') && !e.target.closest('input') && isMobile()) openExpandedPlayer();
    });
});

const queuePanel = document.getElementById('queue-panel');
const queueScrollArea = document.getElementById('queue-scroll-area');
const queueBtn = document.getElementById('queue-btn');
const queueResizer = document.getElementById('queue-resizer');

let isQueueResizing = false;
let queueH = parseInt(localStorage.getItem('queue_h') || '220');

if (queueResizer) {
    queueResizer.onmousedown = e => {
        if (!isMobile()) {
            isQueueResizing = true;
            document.body.classList.add('is-resizing');
            document.addEventListener('mousemove', onQueueResize);
            document.addEventListener('mouseup', endQueueResize);
        }
    };
}

function onQueueResize(e) {
    if (!isQueueResizing || !queuePanel) return;
    const playerStyle = window.getComputedStyle(document.getElementById('player'));
    const playerHeight = parseInt(playerStyle.height) || 0;
    const newH = window.innerHeight - e.clientY - playerHeight;
    queueH = Math.min(window.innerHeight * 0.7, Math.max(100, newH));
    queuePanel.style.height = queueH + 'px';
}

function endQueueResize() {
    isQueueResizing = false;
    document.body.classList.remove('is-resizing');
    localStorage.setItem('queue_h', queueH);
    document.removeEventListener('mousemove', onQueueResize);
    document.removeEventListener('mouseup', endQueueResize);
}

if (queuePanel) queuePanel.style.height = isMobile() ? '' : queueH + 'px';

if (queueBtn) {
    queueBtn.onclick = () => {
        queueOpen = !queueOpen;
        if (queueOpen) {
            if (queuePanel) queuePanel.classList.add('open');
            if (queueBtn) queueBtn.classList.add('active');
            if (expQueueBtn) expQueueBtn.classList.add('active');
            renderQueue();
        } else {
            closeQueuePanel();
        }
    };
}

const expQueueBtn = document.getElementById('exp-queue-btn');
if (expQueueBtn) {
    expQueueBtn.onclick = () => {
        if (!isMobile()) {
            setDesktopExpandedQueueOpen(!desktopExpandedQueueOpen);
            return;
        }
        queueOpen = !queueOpen;
        if (queueOpen) {
            if (queuePanel) queuePanel.classList.add('open');
            if (queueBtn) queueBtn.classList.add('active');
            expQueueBtn.classList.add('active');
            renderQueue();
        } else {
            closeQueuePanel();
        }
    };
}

document.addEventListener('click', e => {
    if (isMobile() && queueOpen && queuePanel && !queuePanel.contains(e.target) && !e.target.closest('#queue-btn') && !e.target.closest('#exp-queue-btn') && !e.target.closest('.track') && !e.target.closest('.ctx-item')) {
        closeQueuePanel();
    }
});

if (queuePanel) {
    queuePanel.addEventListener('touchstart', e => {
        if (!isMobile()) return;
        if (e.target.tagName === 'INPUT' || e.target.closest('.queue-handle')) return;
        if (queueScrollArea && queueScrollArea.scrollTop > 20 && !e.target.closest('#queue-panel-mobile-handle')) return;
        swipeStartX = e.touches[0].clientX;
        swipeStartY = e.touches[0].clientY;
        swipeStartTime = Date.now();
        swipeDeltaY = 0;
        isPanelSwiping = true;
        swipeTarget = 'queue-swipe';
    }, { passive: true });
}

function renderQueue(skipScroll = false) {
    if (typeof window._refreshUpNextSection === 'function') window._refreshUpNextSection();
    if (window.Capacitor?.Plugins?.AudioPlayerPlugin) {
        window.Capacitor.Plugins.AudioPlayerPlugin.updateQueue({ queue: queue, queueIndex: qIdx });
    }
    if (isVertQueueActive()) renderVertQueue(skipScroll); else _vertQueueDirty = true;
    if (desktopExpandedQueueOpen) renderExpDesktopQueue(skipScroll);
    if (!queueOpen || !queueScrollArea) return;
    queueScrollArea.innerHTML = '';

    if (!queue.length) {
        const emptyDiv = document.createElement('div');
        emptyDiv.style.cssText = 'padding:40px 20px;text-align:center;color:var(--muted);font-size:13px';
        emptyDiv.textContent = 'Queue is empty';
        queueScrollArea.appendChild(emptyDiv);
        return;
    }

    queue.forEach((t, i) => {
        const item = document.createElement('div');
        item.className = 'queue-item' + (i === qIdx ? ' active' : '');
        item.dataset.idx = i;
        item._trackData = t;
        item._queueIdx = i;

        const actionsBg = document.createElement('div');
        actionsBg.className = 'track-actions';
        item.appendChild(actionsBg);

        const content = document.createElement('div');
        content.className = 'queue-item-content';
        content.innerHTML = `<span class="queue-handle">\u283f</span><div class="queue-thumb-wrap"><img class="queue-thumb" alt="" /><div class="queue-thumb-bars"><span></span><span></span><span></span></div></div><div class="queue-info"><div class="queue-title">${escHtml(t.title || 'Unknown')}</div><div class="queue-sub"></div></div><button class="queue-remove" title="remove">\u2715</button>`;
        const qThumb = content.querySelector('.queue-thumb');
        if (qThumb) {
            qThumb.src = FALLBACK;
            qThumb.dataset.coverId = t.id;
            const cacheKey = `${t.id}_100`;
            if (coverCacheHas(cacheKey)) {
                const cachedUrl = coverCacheGet(cacheKey);
                if (cachedUrl) qThumb.src = cachedUrl;
            } else if (t.coverUrl && !isTrackInLibrary(t)) {
                qThumb.src = t.coverUrl;
            } else {
                trackCoverObserver.observe(qThumb);
            }
        }
        const qSub = content.querySelector('.queue-sub');
        renderArtistAlbumSub(qSub, t, 'queue');
        item.appendChild(content);

        const handle = content.querySelector('.queue-handle');
        if (handle) handle.onpointerdown = e => startQueueDrag(e, item);

        content.querySelector('.queue-remove').onclick = e => { e.stopPropagation(); removeFromQueue(i); };

        if (isMobile() || coarseQuery.matches) {
            if (isMobile()) {
                attachSwipeHandlers(item, content, actionsBg, {
                    left: {
                        action: () => { item.style.opacity = '0.5'; setTimeout(() => removeFromQueue(i), 200); },
                        icon: SWIPE_ICONS.trash
                    }
                });
            }
            bindTapActivation(item, (e) => {
                if (e && (e.target?.closest('.queue-handle, .queue-remove, .interactable') || item.style.opacity === '0.5')) return;
                qIdx = i; play(queue[qIdx], i); updateActive(); renderQueue();
            }, {
                onLongPress: (ev) => openCtxMenu({ clientX: ev.clientX, clientY: ev.clientY, stopPropagation() { } }, t, { queueIndex: i, rowEl: item })
            });
        } else {
            item.ondblclick = (e) => {
                if (e.target.closest('.queue-handle, .queue-remove, .interactable') || item.style.opacity === '0.5') return;
                qIdx = i; play(queue[qIdx], i); updateActive(); renderQueue();
            };
        }
        queueScrollArea.appendChild(item);
    });

    if (!skipScroll) {
        const scrollToActive = () => {
            const activeEl = queueScrollArea.querySelector('.queue-item.active');
            if (activeEl && queueScrollArea.clientHeight > 0) {
                const top = activeEl.offsetTop - queueScrollArea.clientHeight / 2 + activeEl.offsetHeight / 2;
                queueScrollArea.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
            }
        };
        setTimeout(scrollToActive, 350);
    }
}

let dragItem = null, dragIdx = -1;
function startQueueDrag(e, item) {
    e.preventDefault();
    document.body.classList.add('is-dragging');
    dragItem = item;
    dragIdx = parseInt(item.dataset.idx);
    item.classList.add('dragging');
    item.setPointerCapture(e.pointerId);

    item.onpointermove = e => {
        if (!dragItem) return;
        const items = [...queueScrollArea.querySelectorAll('.queue-item')];
        const over = items.find(it => {
            if (it === dragItem) return false;
            const r = it.getBoundingClientRect();
            return e.clientY > r.top && e.clientY < r.bottom;
        });
        items.forEach(it => it.classList.remove('drag-over'));
        if (over) over.classList.add('drag-over');
    };

    item.onpointerup = e => {
        if (!dragItem) return;
        document.body.classList.remove('is-dragging');
        const items = [...queueScrollArea.querySelectorAll('.queue-item')];
        const over = items.find(it => it.classList.contains('drag-over'));
        if (over) {
            const newIdx = parseInt(over.dataset.idx);
            const [moved] = queue.splice(dragIdx, 1);
            queue.splice(newIdx, 0, moved);
            if (qIdx === dragIdx) qIdx = newIdx;
            else if (dragIdx < qIdx && newIdx >= qIdx) qIdx--;
            else if (dragIdx > qIdx && newIdx <= qIdx) qIdx++;
            saveQueueState();
        }
        dragItem.classList.remove('dragging');
        items.forEach(it => it.classList.remove('drag-over'));
        dragItem.onpointermove = null;
        dragItem.onpointerup = null;
        dragItem.releasePointerCapture(e.pointerId);
        dragItem = null;
        renderQueue(true);
    };
}

const clearQueueBtn = document.getElementById('clear-queue-btn');
if (clearQueueBtn) {
    clearQueueBtn.onclick = e => {
        e.stopPropagation();
        if (!queue.length) return;
        const current = queue[qIdx];
        queue = current ? [current] : [];
        qIdx = 0;
        renderQueue();
        saveQueueState();
    };
}

let vertQueueObserver = null;
let _vertQueueDirty = false;

function isVertQueueActive() {
    if (!vertPlayer || vertPlayer.classList.contains('hidden')) return false;
    const tab = localStorage.getItem('jam_vert_tab') || 'artwork';
    return tab === 'queue';
}

function renderVertQueueInto(listEl, setObserver, getObserver, skipScroll = false) {
    if (!listEl) return;
    const prevObs = getObserver();
    if (prevObs) prevObs.disconnect();

    const obs = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (!entry.isIntersecting) return;
            const img = entry.target;
            const id = img.dataset.trackId;
            if (id) loadCover(id, img, 100);
            obs.unobserve(img);
        });
    }, {
        root: listEl,
        rootMargin: '120px 0px'
    });
    setObserver(obs);

    listEl.innerHTML = '';

    if (!queue.length) {
        const emptyDiv = document.createElement('div');
        emptyDiv.style.cssText = 'padding:40px 16px;text-align:center;color:rgba(255,255,255,0.5);font-size:13px';
        emptyDiv.textContent = 'Queue is empty';
        listEl.appendChild(emptyDiv);
        return;
    }

    queue.forEach((t, i) => {
        const item = document.createElement('div');
        item.className = 'vert-queue-item' + (i === qIdx ? ' active' : '');
        item.dataset.idx = i;
        item._trackData = t;
        item._queueIdx = i;

        const thumb = document.createElement('img');
        thumb.className = 'vert-q-thumb';
        thumb.src = FALLBACK;
        thumb.alt = '';
        thumb.dataset.trackId = t.id;

        const cacheKey = `${t.id}_100`;
        if (coverCacheHas(cacheKey)) {
            const cachedUrl = coverCacheGet(cacheKey);
            if (cachedUrl) thumb.src = cachedUrl;
        } else if (t.coverUrl && !isTrackInLibrary(t)) {
            thumb.src = t.coverUrl;
        } else {
            obs.observe(thumb);
        }

        const info = document.createElement('div');
        info.className = 'vert-q-info';

        const title = document.createElement('div');
        title.className = 'vert-q-title';
        title.textContent = t.title || 'Unknown';

        const sub = document.createElement('div');
        sub.className = 'vert-q-sub';
        renderArtistAlbumSub(sub, t, 'queue');

        info.appendChild(title);
        info.appendChild(sub);

        const removeBtn = document.createElement('button');
        removeBtn.className = 'vert-q-remove';
        removeBtn.title = 'Remove';
        removeBtn.textContent = '✕';
        removeBtn.onclick = (e) => {
            e.stopPropagation();
            removeFromQueue(i);
            renderVertQueue(true);
            if (desktopExpandedQueueOpen) renderExpDesktopQueue(true);
        };

        const handle = document.createElement('span');
        handle.className = 'queue-handle vert-queue-handle';
        handle.textContent = '\u283F';
        handle.title = 'Drag to reorder';
        handle.onpointerdown = e => startVertQueueDrag(e, item, listEl);

        item.appendChild(handle);
        item.appendChild(thumb);
        item.appendChild(info);
        item.appendChild(removeBtn);

        const playQueueItem = (e) => {
            if (e && (e.target?.closest('.vert-q-remove, .queue-handle, .interactable') || item.classList.contains('dragging'))) return;
            qIdx = i;
            play(queue[qIdx], i);
            updateActive();
            renderQueue();
            renderVertQueue();
            if (desktopExpandedQueueOpen) renderExpDesktopQueue();
        };

        if (isMobile() || coarseQuery.matches) {
            bindTapActivation(item, playQueueItem, {
                onLongPress: (ev) => openCtxMenu({ clientX: ev.clientX, clientY: ev.clientY, stopPropagation() { } }, t, { queueIndex: i, rowEl: item })
            });
        } else {
            item.ondblclick = playQueueItem;
        }

        listEl.appendChild(item);
    });

    if (!skipScroll) {
        setTimeout(() => {
            const activeEl = listEl.querySelector('.vert-queue-item.active');
            if (activeEl && listEl.clientHeight > 0) {
                const top = activeEl.offsetTop - listEl.clientHeight / 2 + activeEl.offsetHeight / 2;
                listEl.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
            }
        }, 150);
    }
}

function renderVertQueue(skipScroll = false) {
    if (!vertQueueList) return;
    if (!isVertQueueActive()) {
        _vertQueueDirty = true;
        return;
    }
    _vertQueueDirty = false;
    renderVertQueueInto(vertQueueList, (o) => { vertQueueObserver = o; }, () => vertQueueObserver, skipScroll);
}

function renderExpDesktopQueue(skipScroll = false) {
    if (!expDesktopQueueList || !desktopExpandedQueueOpen) return;
    renderVertQueueInto(expDesktopQueueList, (o) => { expDesktopQueueObserver = o; }, () => expDesktopQueueObserver, skipScroll);
}

function startVertQueueDrag(e, item, containerEl = vertQueueList) {
    const targetList = containerEl || vertQueueList;
    if (!targetList) return;
    e.preventDefault();
    document.body.classList.add('is-dragging');
    dragItem = item;
    dragIdx = parseInt(item.dataset.idx);
    item.classList.add('dragging');
    item.setPointerCapture(e.pointerId);

    item.onpointermove = ev => {
        if (!dragItem || !targetList) return;
        const items = [...targetList.querySelectorAll('.vert-queue-item')];
        const over = items.find(it => {
            if (it === dragItem) return false;
            const r = it.getBoundingClientRect();
            return ev.clientY > r.top && ev.clientY < r.bottom;
        });
        items.forEach(it => it.classList.remove('drag-over'));
        if (over) over.classList.add('drag-over');
    };

    item.onpointerup = ev => {
        if (!dragItem || !targetList) return;
        document.body.classList.remove('is-dragging');
        const items = [...targetList.querySelectorAll('.vert-queue-item')];
        const over = items.find(it => it.classList.contains('drag-over'));
        if (over) {
            const newIdx = parseInt(over.dataset.idx);
            const [moved] = queue.splice(dragIdx, 1);
            queue.splice(newIdx, 0, moved);
            if (qIdx === dragIdx) qIdx = newIdx;
            else if (dragIdx < qIdx && newIdx >= qIdx) qIdx--;
            else if (dragIdx > qIdx && newIdx <= qIdx) qIdx++;
            saveQueueState();
        }
        dragItem.classList.remove('dragging');
        items.forEach(it => it.classList.remove('drag-over'));
        dragItem.onpointermove = null;
        dragItem.onpointerup = null;
        try { dragItem.releasePointerCapture(ev.pointerId); } catch (_) { }
        dragItem = null;
        renderQueue(true);
        renderVertQueue(true);
        if (desktopExpandedQueueOpen) renderExpDesktopQueue(true);
    };
}

if (expDesktopClearQueueBtn) {
    expDesktopClearQueueBtn.onclick = e => {
        e.stopPropagation();
        if (!queue.length) return;
        const current = queue[qIdx];
        queue = current ? [current] : [];
        qIdx = 0;
        renderQueue();
        renderVertQueue();
        renderExpDesktopQueue();
        saveQueueState();
    };
}

if (vertClearQueueBtn) {
    vertClearQueueBtn.onclick = e => {
        e.stopPropagation();
        if (!queue.length) return;
        const current = queue[qIdx];
        queue = current ? [current] : [];
        qIdx = 0;
        renderQueue();
        renderVertQueue();
        saveQueueState();
    };
}

function switchVertTab(tabName) {
    if (!vertTabs || !vertPanels) return;
    vertTabs.forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    vertPanels.forEach(panel => {
        panel.classList.toggle('active', panel.id === `vert-panel-${tabName}`);
    });
    localStorage.setItem('jam_vert_tab', tabName);
    if (vertPlayer) {
        const hasCanvas = vertPanelArtwork && vertPanelArtwork.classList.contains('has-canvas');
        vertPlayer.classList.toggle('has-canvas-playing', hasCanvas && tabName === 'artwork');
    }
    if (tabName === 'queue') {
        renderVertQueue();
    } else if (tabName === 'lyrics') {
        if (audio) syncAmLyricsTime(audio.currentTime);
        const vertAm = document.getElementById('vert-am-lyrics');
        if (vertAm) {
            if (audio) vertAm.currentTime = Math.round(audio.currentTime * 1000);
            if (typeof vertAm.requestUpdate === 'function') vertAm.requestUpdate();
        }
    } else if (tabName === 'artwork') {
        if (vertCanvas && vertCanvas.src && !canvasDisabled && audio && !audio.paused) {
            vertCanvas.play().catch(() => { });
        }
    }
}

if (vertTabs) {
    vertTabs.forEach(btn => {
        btn.onclick = () => switchVertTab(btn.dataset.tab);
    });
}

if (vertBtnMinimize) {
    vertBtnMinimize.onclick = () => {
        desktopPlayerMode = 'bottom';
        localStorage.setItem('jam_desktop_player_mode', 'bottom');
        updateDesktopPlayerVisibility();
    };
}

if (sidebarPlayerBtn) {
    sidebarPlayerBtn.onclick = () => {
        desktopPlayerMode = 'vertical';
        localStorage.setItem('jam_desktop_player_mode', 'vertical');
        updateDesktopPlayerVisibility();
    };
}

if (vertBtnFullscreen) {
    vertBtnFullscreen.onclick = () => {
        openExpandedPlayer();
    };
}

const savedVertTab = localStorage.getItem('jam_vert_tab') || 'artwork';
switchVertTab(savedVertTab);

let _lastMetadataId = null;
function updateMediaSession(t) {
    if (!('mediaSession' in navigator) || !t) return;
    try {
        if (_lastMetadataId !== t.id) {
            _lastMetadataId = t.id;
            let coverUrl = t.coverUrl || Navidrome.getCoverUrl(t.id);
            navigator.mediaSession.metadata = new MediaMetadata({
                title: t.title || 'Unknown',
                artist: t.artist || 'Unknown',
                album: t.album || 'Unknown',
                artwork: [{ src: coverUrl, sizes: '512x512', type: 'image/jpeg' }]
            });
        }
        navigator.mediaSession.setActionHandler('play', async () => {
            if (!audio) return;
            if (audioCtx?.state === 'suspended') await audioCtx.resume();
            _pendingBackgroundPlay = true;
            audio.play().catch(() => { });
        });
        navigator.mediaSession.setActionHandler('pause', () => { if (audio) audio.pause(); });
        navigator.mediaSession.setActionHandler('previoustrack', () => prevTrack());
        navigator.mediaSession.setActionHandler('nexttrack', () => nextTrack());
        const dur = t.duration || 0;
        if (dur > 0 && navigator.mediaSession.setPositionState) {
            try {
                const pos = (audio && isFinite(audio.currentTime)) ? Math.min(audio.currentTime, dur) : 0;
                navigator.mediaSession.setPositionState({ duration: dur, playbackRate: audio ? audio.playbackRate : 1, position: pos });
            } catch (e) { }
        }
    } catch (e) { console.error('Failed to update MediaSession:', e); }
}

function escXml(str) {
    return (str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function lrcToTtml(lines, totalDurSec) {
    if (!lines || !lines.length) return '';
    let pTags = '';
    for (let i = 0; i < lines.length; i++) {
        const cur = lines[i];
        const next = lines[i + 1];
        const beginMs = Math.max(0, Math.round(cur.time * 1000));
        let endMs;
        if (next && next.time > cur.time) {
            endMs = Math.round(next.time * 1000);
        } else if (totalDurSec && totalDurSec * 1000 > beginMs) {
            endMs = Math.min(beginMs + 5000, Math.round(totalDurSec * 1000));
        } else {
            endMs = beginMs + 4000;
        }
        pTags += `      <p begin="${beginMs}ms" end="${endMs}ms">${escXml(cur.text || '·')}</p>\n`;
    }
    return `<?xml version="1.0" encoding="utf-8"?>
<tt xmlns="http://www.w3.org/ns/ttml">
  <body>
    <div>
${pTags}    </div>
  </body>
</tt>`;
}

function plainToTtml(plainText, totalDurSec) {
    if (!plainText) return '';
    const lines = plainText.split('\n').map(l => l.trim()).filter(Boolean);
    if (!lines.length) return '';
    let pTags = '';
    for (let i = 0; i < lines.length; i++) {
        pTags += `      <p>${escXml(lines[i])}</p>\n`;
    }
    return `<?xml version="1.0" encoding="utf-8"?>
<tt xmlns="http://www.w3.org/ns/ttml">
  <body>
    <div>
${pTags}    </div>
  </body>
</tt>`;
}

function formatSyncedLyrics(lines) {
    if (!Array.isArray(lines)) return [];
    return lines.map(l => {
        if (!l) return null;
        let rawText = '';
        if (Array.isArray(l.text)) {
            rawText = l.text.map(s => s.text || '').join('').trim();
        } else {
            rawText = (l.text || '').trim();
        }

        const beginSec = (l.timestamp !== undefined ? l.timestamp : (l.time !== undefined ? l.time * 1000 : 0)) / 1000;
        const endSec = l.endtime ? (l.endtime / 1000) : (l.endTime ? l.endTime : beginSec + 4.0);

        return {
            time: beginSec,
            endTime: endSec,
            text: rawText
        };
    }).filter(l => l && l.text);
}

function syncAmLyricsTime(sec) {
    const timeMs = Math.round((sec || 0) * 1000);
    const cardAm = document.getElementById('exp-card-am-lyrics');
    const desktopAm = document.getElementById('exp-desktop-am-lyrics');
    const vertAm = document.getElementById('vert-am-lyrics');
    if (cardAm) cardAm.currentTime = timeMs;
    if (desktopAm) desktopAm.currentTime = timeMs;
    if (vertAm) vertAm.currentTime = timeMs;
}

function loadAmLyricsForTrack(t) {
    if (window.Capacitor && window.Capacitor.getPlatform() === 'ios') return;
    const cardAm = document.getElementById('exp-card-am-lyrics');
    const desktopAm = document.getElementById('exp-desktop-am-lyrics');
    const vertAm = document.getElementById('vert-am-lyrics');
    const ams = [cardAm, desktopAm, vertAm].filter(Boolean);
    if (!t) {
        ams.forEach(am => {
            am.songTitle = '';
            am.songArtist = '';
            am.songAlbum = '';
            am.query = '';
            am.duration = -1;
            am.ttml = '';
            clearAmElement(am, false);
        });
        return;
    }

    clearLyricsStatusOverlay();

    const title = (t.title || '').trim();
    const artist = (t.artist || '').trim();
    const album = (t.album || '').trim();
    const durMs = Math.round((t.duration || 0) * 1000);
    const query = [title, artist].filter(Boolean).join(' ');

    ams.forEach(am => {
        am.ttml = '';
        am.songTitle = title;
        am.songArtist = artist;
        am.songAlbum = album;
        am.songDurationMs = durMs > 0 ? durMs : undefined;
        am.query = query;
        am.duration = durMs > 0 ? durMs : -1;
        am.currentTime = (audio?.currentTime || 0) * 1000;
        am.highlightColor = '#ffffff';
        am.fontFamily = "'SF Pro Display', -apple-system, BlinkMacSystemFont, sans-serif";
    });
}

let currentLyricsSources = {
    word: null,
    lrc: null,
    active: 'word'
};
let amsErrored = false;
let lrcFetchDone = false;

/**
 * Verifies an am-lyrics line array actually contains genuine per-word/syllable timing
 * rather than line-synced/plain entries or words all stamped with the same timestamp.
 * Matches iOS WordSyncedLyrics.isTrulyWordSynced().
 */
function isTrulyWordSyncedAmLines(lines) {
    if (!Array.isArray(lines) || lines.length === 0) return false;

    let multiWordLineCount = 0;
    let genuineWordSyncedLines = 0;

    for (const line of lines) {
        if (!line) continue;
        const tokens = Array.isArray(line.text) ? line.text : [];
        const fullText = tokens.length
            ? tokens.map(s => (s && typeof s.text === 'string' ? s.text : '')).join('').trim()
            : (typeof line.text === 'string' ? line.text.trim() : '');
        if (!fullText) continue;

        const spaceWordCount = fullText.split(/\s+/).filter(Boolean).length;
        if (spaceWordCount >= 2) {
            multiWordLineCount += 1;
        }

        if (line.isWordSynced === false) continue;

        const timedTokens = tokens.filter(s => {
            if (!s || s.lineSynced) return false;
            const txt = typeof s.text === 'string' ? s.text.trim() : '';
            if (!txt) return false;
            const ts = Number(s.timestamp);
            const end = Number(s.endtime);
            return Number.isFinite(ts) && (ts > 0 || (Number.isFinite(end) && end > 0));
        });

        if (timedTokens.length < 2) continue;

        // Require at least 2 distinct start times (>15ms apart) within the line
        const distinctBuckets = new Set();
        for (const tok of timedTokens) {
            distinctBuckets.add(Math.round(Number(tok.timestamp) / 15));
        }
        if (distinctBuckets.size >= 2) {
            genuineWordSyncedLines += 1;
        }
    }

    if (genuineWordSyncedLines === 0) return false;
    if (multiWordLineCount >= 4) {
        const ratio = genuineWordSyncedLines / multiWordLineCount;
        return genuineWordSyncedLines >= 3 && ratio >= 0.35;
    }
    return genuineWordSyncedLines >= 1;
}

function clearAmElement(am, stillLoading = false) {
    if (!am) return;
    am.lyrics = undefined;
    am.lyricsSource = null;
    am.availableSources = [];
    am.currentSourceIndex = 0;
    am.isLoading = !!stillLoading;
    if (typeof am.requestUpdate === 'function') am.requestUpdate();
}

function syncAmElementToSource(am, src) {
    if (!am || !src) return;
    clearLyricsStatusOverlay();
    const sources = [];
    if (currentLyricsSources.word) {
        sources.push({
            lines: currentLyricsSources.word.lines,
            source: currentLyricsSources.word.source,
            originalTTML: currentLyricsSources.word.originalTTML
        });
    }
    if (currentLyricsSources.lrc) {
        sources.push({
            lines: currentLyricsSources.lrc.lines,
            source: currentLyricsSources.lrc.source,
            originalTTML: currentLyricsSources.lrc.originalTTML
        });
    }
    am.availableSources = sources;
    am.currentSourceIndex = Math.max(0, sources.findIndex(s => s.source === src.source));
    am.lyrics = src.lines;
    am.lyricsSource = src.source;
    am.isLoading = false;
    if (typeof am.onLyricsLoaded === 'function') {
        am.onLyricsLoaded();
    } else if (typeof am.requestUpdate === 'function') {
        am.requestUpdate();
    }
    if (audio) syncAmLyricsTime(audio.currentTime);
}

function canSwitchLyrics() {
    if (window.Capacitor && window.Capacitor.getPlatform() === 'ios') return false;
    if (currentLyricsSources.word && currentLyricsSources.lrc) return true;
    const cardAm = document.getElementById('exp-card-am-lyrics');
    const desktopAm = document.getElementById('exp-desktop-am-lyrics');
    const vertAm = document.getElementById('vert-am-lyrics');
    if ((cardAm?.availableSources?.length || 0) > 1) return true;
    if ((desktopAm?.availableSources?.length || 0) > 1) return true;
    if ((vertAm?.availableSources?.length || 0) > 1) return true;
    return false;
}

function updateLyricsHeaderUI() {
    const cardTitle = document.getElementById('exp-lyrics-card-title');
    const desktopTitle = document.getElementById('exp-desktop-lyrics-title');
    const plTitle = document.getElementById('lyrics-panel-title');

    const isWord = currentLyricsSources.active === 'word';

    let titleText = 'Lyrics';
    if (isWord) {
        if (currentLyricsSources.word) {
            titleText = 'Lyrics · External';
        } else if (amsErrored && currentLyricsSources.lrc) {
            titleText = 'Lyrics · Local';
        }
    } else {
        if (currentLyricsSources.lrc) {
            titleText = 'Lyrics · Local';
        } else if (currentLyricsSources.word) {
            titleText = 'Lyrics · External';
        }
    }

    [cardTitle, desktopTitle, plTitle].forEach(titleEl => {
        if (!titleEl) return;
        titleEl.textContent = titleText;
    });

    const hasMultiple = canSwitchLyrics();

    const toggleDesktop = document.getElementById('lyrics-source-toggle-desktop');
    const toggleCard = document.getElementById('lyrics-source-toggle-card');
    const toggleVert = document.getElementById('lyrics-source-toggle-vert');

    [toggleDesktop, toggleCard, toggleVert].forEach(btn => {
        if (!btn) return;
        btn.style.display = hasMultiple ? 'inline-flex' : 'none';
        if (hasMultiple) {
            if (currentLyricsSources.word && currentLyricsSources.lrc) {
                btn.title = isWord ? 'Switch to Local' : 'Switch to External';
            } else if (isWord) {
                btn.title = 'Switch external version';
            } else {
                btn.title = 'Switch lyrics version';
            }
        }
    });
}

function applyLyricsSource(type) {
    if (!type || !currentLyricsSources[type]) return;
    currentLyricsSources.active = type;
    const src = currentLyricsSources[type];

    const cardAm = document.getElementById('exp-card-am-lyrics');
    const desktopAm = document.getElementById('exp-desktop-am-lyrics');
    const vertAm = document.getElementById('vert-am-lyrics');
    const ams = [cardAm, desktopAm, vertAm].filter(Boolean);

    if (src.instrumental) {
        ams.forEach(am => clearAmElement(am, false));
        syncedLyrics = [];
        plainLyrics = '';
        invalidateLyricScrollCache();
        showLyricsStatusOverlay('Instrumental');
        getLyricScrollEls().forEach(scroll => {
            if (scroll && !scroll.querySelector('am-lyrics')) {
                scroll.innerHTML = '<div style="height:100%;display:flex;align-items:center;justify-content:center;padding:24px 14px;text-align:center;color:var(--muted);font-size:12px">Instrumental</div>';
            }
        });
        if (expLyricCur) expLyricCur.innerHTML = '<span style="font-size:11px;font-weight:400;color:var(--muted);text-transform:uppercase;letter-spacing:0.08em">Instrumental</span>';
        if (expLyricNext) expLyricNext.textContent = '';
        updateLyricsHeaderUI();
        return;
    }

    clearLyricsStatusOverlay();

    ams.forEach(am => {
        if (amsErrored && !currentLyricsSources.word && am.fetchAbortController) {
            try { am.fetchAbortController.abort(); } catch (_) { }
        }
        syncAmElementToSource(am, src);
    });

    updateLyricsHeaderUI();

    if (type === 'word') {
        if (Array.isArray(src.lines)) {
            syncedLyrics = formatSyncedLyrics(src.lines);
            plainLyrics = '';
        }
    } else if (type === 'lrc') {
        syncedLyrics = formatSyncedLyrics(src.lines || src.syncedLyrics);
        plainLyrics = src.plainLyrics || '';
    }

    renderSyncedLyrics();
    renderPlainLyrics();
    if (syncedLyrics.length && expLyricsWrap) {
        expLyricsWrap.style.display = 'flex';
        expLyricsWrap.style.flex = '';
        updateSyncedLyricsState(true);
    }
}

function switchLyricsSource(targetType) {
    if (currentLyricsSources.word && currentLyricsSources.lrc) {
        const next = targetType || (currentLyricsSources.active === 'word' ? 'lrc' : 'word');
        if (!currentLyricsSources[next]) return;

        applyLyricsSource(next);

        if (next === 'word' && lyricsTrackId) {
            saveLyricsPick(lyricsTrackId, null);
        }
        return;
    }

    const cardAm = document.getElementById('exp-card-am-lyrics');
    const desktopAm = document.getElementById('exp-desktop-am-lyrics');
    const vertAm = document.getElementById('vert-am-lyrics');
    const ams = [cardAm, desktopAm, vertAm].filter(Boolean);
    ams.forEach(am => {
        if (typeof am.switchSource === 'function') am.switchSource();
    });
}

function setupAmLyrics() {
    if (window.AmLyrics) {
        window.AmLyrics.fetchLyricsFromLrclib = async () => null;
        window.AmLyrics.fetchLyricsFromGenius = async () => null;
        window.AmLyrics.fetchLyricsFromUnison = async () => null;
        window.AmLyrics.hasWordSyncedLyrics = isTrulyWordSyncedAmLines;
    }

    const cardAm = document.getElementById('exp-card-am-lyrics');
    const desktopAm = document.getElementById('exp-desktop-am-lyrics');
    const vertAm = document.getElementById('vert-am-lyrics');
    const ams = [cardAm, desktopAm, vertAm].filter(Boolean);

    const toggleDesktop = document.getElementById('lyrics-source-toggle-desktop');
    if (toggleDesktop) {
        toggleDesktop.onclick = (e) => {
            e.stopPropagation();
            switchLyricsSource();
        };
    }

    const toggleCard = document.getElementById('lyrics-source-toggle-card');
    if (toggleCard) {
        toggleCard.onclick = (e) => {
            e.stopPropagation();
            switchLyricsSource();
        };
    }

    const toggleVert = document.getElementById('lyrics-source-toggle-vert');
    if (toggleVert) {
        toggleVert.onclick = (e) => {
            e.stopPropagation();
            switchLyricsSource();
        };
    }

    ams.forEach(am => {
        const injectHideHeaderStyle = () => {
            if (am.shadowRoot && !am.shadowRoot.querySelector('#hide-am-header-style')) {
                const s = document.createElement('style');
                s.id = 'hide-am-header-style';
                s.textContent = '.lyrics-header { display: none !important; } .lyrics-container { --lyrics-scroll-padding-top: 44% !important; padding-bottom: 45vh !important; }';
                am.shadowRoot.appendChild(s);
            }
        };
        injectHideHeaderStyle();
        am.addEventListener('lyrics-loaded', () => {
            injectHideHeaderStyle();
        });

        am.addEventListener('line-click', e => {
            const ms = e.detail?.timestamp;
            if (typeof ms === 'number' && audio) {
                const sec = ms / 1000;
                seeking = true;
                audio.currentTime = sec;
                syncAmLyricsTime(sec);
                updateSyncedLyricsState(true, sec);
                seeking = false;
                if (typeof jamParty !== 'undefined' && jamParty.isConnected() && !jamParty.isApplyingRemote) {
                    jamParty.sendSeek(sec, !audio.paused);
                }
            }
        });

        am.addEventListener('lyrics-loaded', e => {
            if (window.Capacitor && window.Capacitor.getPlatform() === 'ios') return;
            const lines = e.detail?.lyrics;
            const source = e.detail?.source || '';

            const isExternal = source && source !== 'Local' && source !== 'LRCLIB'
                && (!currentLyricsSources.lrc || source !== currentLyricsSources.lrc.source);

            if (isExternal) {
                const rawSources = Array.isArray(am.availableSources) ? am.availableSources : [];
                const validExternalSources = rawSources.filter(
                    s => s && s.source !== 'LRCLIB' && s.source !== 'Local' && isTrulyWordSyncedAmLines(s.lines)
                );

                let chosenWord = null;
                if (isTrulyWordSyncedAmLines(lines)) {
                    chosenWord = {
                        lines: lines,
                        source: source,
                        originalTTML: rawSources[am.currentSourceIndex]?.originalTTML || null
                    };
                } else if (validExternalSources.length > 0) {
                    const alt = validExternalSources[0];
                    chosenWord = {
                        lines: alt.lines,
                        source: alt.source,
                        originalTTML: alt.originalTTML || null
                    };
                }

                if (chosenWord) {
                    const keptSources = rawSources.filter(
                        s => s && (s.source === 'LRCLIB' || s.source === 'Local' || isTrulyWordSyncedAmLines(s.lines))
                    );
                    if (keptSources.length > 0) am.availableSources = keptSources;

                    currentLyricsSources.word = chosenWord;
                    amsErrored = false;

                    if (currentLyricsSources.active === 'word') {
                        clearLyricsStatusOverlay();
                        if (chosenWord.lines !== lines) {
                            syncAmElementToSource(am, chosenWord);
                        }
                        if (Array.isArray(chosenWord.lines) && chosenWord.lines.length > 0) {
                            syncedLyrics = formatSyncedLyrics(chosenWord.lines);
                            if (syncedLyrics.length && expLyricsWrap) {
                                expLyricsWrap.style.display = 'flex';
                                expLyricsWrap.style.flex = '';
                                updateSyncedLyricsState(true);
                            }
                        }
                    } else if (currentLyricsSources.active === 'lrc' && currentLyricsSources.lrc) {
                        if (currentLyricsSources.lrc.instrumental) {
                            clearAmElement(am, false);
                        } else {
                            syncAmElementToSource(am, currentLyricsSources.lrc);
                        }
                    }
                } else {
                    // Reject non-word-synced external sources so LRCLIB/curated takes over cleanly
                    amsErrored = true;
                    currentLyricsSources.word = null;

                    if (currentLyricsSources.lrc) {
                        if (currentLyricsSources.lrc.instrumental) {
                            clearAmElement(am, false);
                            currentLyricsSources.active = 'lrc';
                        } else if (currentLyricsSources.active !== 'lrc') {
                            applyLyricsSource('lrc');
                        } else {
                            syncAmElementToSource(am, currentLyricsSources.lrc);
                        }
                    } else {
                        clearAmElement(am, !lrcFetchDone);
                        if (lrcFetchDone && !syncedLyrics.length && !plainLyrics) {
                            if (expLyricsWrap) { expLyricsWrap.style.display = 'none'; expLyricsWrap.style.flex = '0'; }
                            setLyricsMessage("No lyrics found", "");
                        }
                    }
                }
            } else if ((source === 'Local' || source === 'LRCLIB') && !currentLyricsSources.lrc && Array.isArray(lines) && lines.length > 0) {
                currentLyricsSources.lrc = {
                    lines: lines,
                    source: 'LRCLIB',
                    originalTTML: am.availableSources?.[am.currentSourceIndex]?.originalTTML || null,
                    syncedLyrics: formatSyncedLyrics(lines)
                };
            }

            if (Array.isArray(am.availableSources) && am.availableSources.length > 1) {
                const wordCandidate = am.availableSources.find(
                    s => s && s.source !== 'LRCLIB' && s.source !== 'Local' && isTrulyWordSyncedAmLines(s.lines)
                );
                if (wordCandidate && !currentLyricsSources.word) {
                    currentLyricsSources.word = {
                        lines: wordCandidate.lines,
                        source: wordCandidate.source,
                        originalTTML: wordCandidate.originalTTML || null
                    };
                }
                const lrcCandidate = am.availableSources.find(s => s && (s.source === 'LRCLIB' || s.source === 'Local'));
                if (lrcCandidate && !currentLyricsSources.lrc) {
                    currentLyricsSources.lrc = {
                        lines: lrcCandidate.lines,
                        source: 'LRCLIB',
                        originalTTML: lrcCandidate.originalTTML || null,
                        syncedLyrics: formatSyncedLyrics(lrcCandidate.lines)
                    };
                }
            }

            updateLyricsHeaderUI();
        });

        am.addEventListener('lyrics-error', () => {
            if (window.Capacitor && window.Capacitor.getPlatform() === 'ios') return;
            amsErrored = true;
            currentLyricsSources.word = null;
            if (currentLyricsSources.lrc) {
                applyLyricsSource('lrc');
            } else if (syncedLyrics && syncedLyrics.length) {
                const t = trackMap.get(lyricsTrackId);
                am.ttml = lrcToTtml(syncedLyrics, t?.duration);
            } else if (plainLyrics) {
                const t = trackMap.get(lyricsTrackId);
                am.ttml = plainToTtml(plainLyrics, t?.duration);
            } else if (lrcFetchDone) {
                clearAmElement(am, false);
                if (expLyricsWrap) { expLyricsWrap.style.display = 'none'; expLyricsWrap.style.flex = '0'; }
                setLyricsMessage("No lyrics found", "");
            } else {
                clearAmElement(am, true);
            }
            updateLyricsHeaderUI();
        });
    });

    applyLyricsFontSize();
}

const lyricsPanel = document.getElementById('lyrics-panel');
const lyricsBtn = document.getElementById('lyrics-btn');
let syncedLyrics = [], plainLyrics = '';
let lyricsFailed = new Set();
let lyricsFontSize = parseInt(localStorage.getItem('lyrics_font') || '30');
let lyricsRequestSeq = 0;
const LYRICS_OFFSET_STEP = 0.2;

let _lyricScrollEls = null;

function getLyricScrollEls() {
    if (!_lyricScrollEls) {
        _lyricScrollEls = [
            lyricsOpen ? document.getElementById('lyrics-scroll') : null,
        ].filter(Boolean);
    }
    return _lyricScrollEls;
}

function invalidateLyricScrollCache() { _lyricScrollEls = null; }

function applyLyricsFontSize() {
    const val = lyricsFontSize + 'px';
    getLyricScrollEls().forEach(el => { el.style.fontSize = val; });
    document.querySelectorAll('am-lyrics').forEach(am => {
        am.style.setProperty('--lyplus-font-size-base', val);
        am.style.setProperty('--am-lyrics-compact-font-size', Math.round(lyricsFontSize * 0.85) + 'px');
        am.style.setProperty('--am-lyrics-wide-font-size', val);
    });
}

function bindLyricsFontChange(btnId, delta) {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    btn.onclick = e => {
        e.stopPropagation();
        lyricsFontSize = delta > 0 ? Math.min(40, lyricsFontSize + delta) : Math.max(16, lyricsFontSize + delta);
        localStorage.setItem('lyrics_font', lyricsFontSize);
        applyLyricsFontSize();
    };
}

bindLyricsFontChange('lyrics-font-up', 1);
bindLyricsFontChange('lyrics-font-down', -1);
bindLyricsFontChange('lyrics-font-up-desktop', 1);
bindLyricsFontChange('lyrics-font-down-desktop', -1);

const expLyricsCard = document.getElementById('exp-lyrics-card');
const expLyricsCardHeader = document.getElementById('exp-lyrics-card-header');
const expLyricsCardControls = document.getElementById('exp-lyrics-card-controls');
let lyricsCardOpen = false;

function openLyricsCard(open) {
    lyricsCardOpen = open !== undefined ? !!open : true;
    invalidateLyricScrollCache();
    if (expLyricsCard) expLyricsCard.classList.toggle('open', lyricsCardOpen);
    if (expPlayer) expPlayer.classList.toggle('lyrics-card-open', lyricsCardOpen);
    if (expLyricsCardControls) expLyricsCardControls.style.display = lyricsCardOpen ? 'flex' : 'none';
    if (expLyricsWrap) {
        expLyricsWrap.style.display = lyricsCardOpen ? 'none' : '';
        if (!lyricsCardOpen && (syncedLyrics.length || plainLyrics)) expLyricsWrap.style.flex = '';
    }

    if (lyricsCardOpen) {
        if (audio) syncAmLyricsTime(audio.currentTime);
        updateSyncedLyricsState(true);
        requestAnimationFrame(() => {
            if (expPlayer && expLyricsCard) {
                const top = expLyricsCard.offsetTop - 16;
                expPlayer.scrollTo({ top, behavior: isMobile() ? 'smooth' : 'auto' });
            }
        });
    }
}

function closeLyricsCard() {
    if (!expLyricsCard) return;
    lyricsCardOpen = false;
    invalidateLyricScrollCache();
    expLyricsCard.classList.remove('open');
    if (expPlayer) expPlayer.classList.remove('lyrics-card-open');
    if (expLyricsCardControls) expLyricsCardControls.style.display = 'none';
    if (expLyricsWrap) {
        if (syncedLyrics.length || plainLyrics) {
            expLyricsWrap.style.display = 'flex';
            expLyricsWrap.style.flex = '';
        } else {
            expLyricsWrap.style.display = 'none';
            expLyricsWrap.style.flex = '0';
        }
    }
}

function toggleLyricsCard() { lyricsCardOpen ? closeLyricsCard() : openLyricsCard(); }

if (expLyricsCardHeader) {
    expLyricsCardHeader.addEventListener('click', e => {
        if (e.target.closest('button, #exp-lyrics-card-controls')) return;
        toggleLyricsCard();
    });
}

if (expLyricsCardControls) expLyricsCardControls.addEventListener('click', e => e.stopPropagation());

const LYRIC_SNIPPET_DISABLED_KEY = 'jam_lyric_snippet_disabled';
let lyricSnippetDisabled = localStorage.getItem(LYRIC_SNIPPET_DISABLED_KEY) === 'true';

function syncSnippetToggleUI() {
    if (expPlayer) expPlayer.classList.toggle('snippet-hidden', lyricSnippetDisabled);
    if (expSnippetToggle) {
        const enabled = !lyricSnippetDisabled;
        expSnippetToggle.classList.toggle('snippet-on', enabled);
        expSnippetToggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
        expSnippetToggle.title = enabled
            ? 'Hide lyric snippet (hold for full lyrics)'
            : 'Show lyric snippet (hold for full lyrics)';
    }
}

function toggleLyricSnippet() {
    lyricSnippetDisabled = !lyricSnippetDisabled;
    try { localStorage.setItem(LYRIC_SNIPPET_DISABLED_KEY, String(lyricSnippetDisabled)); } catch (_) { }
    syncSnippetToggleUI();
}

syncSnippetToggleUI();

if (expSnippetToggle) {
    let snippetHoldTimer = null;
    let snippetLongPressed = false;
    let snippetStartX = 0;
    let snippetStartY = 0;

    const clearSnippetHold = () => {
        if (snippetHoldTimer) {
            clearTimeout(snippetHoldTimer);
            snippetHoldTimer = null;
        }
        if (snippetLongPressed) {
            setTimeout(() => { snippetLongPressed = false; }, 80);
        }
    };

    expSnippetToggle.addEventListener('pointerdown', e => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        snippetLongPressed = false;
        snippetStartX = e.clientX;
        snippetStartY = e.clientY;
        clearSnippetHold();
        snippetHoldTimer = setTimeout(() => {
            snippetHoldTimer = null;
            snippetLongPressed = true;
            isPanelSwiping = false;
            swipeTarget = null;
            if (navigator.vibrate) {
                try { navigator.vibrate(15); } catch (_) { }
            }
            if (isMobile()) {
                openLyricsCard(true);
            } else {
                setDesktopExpandedLyricsOpen(true);
            }
        }, 400);
    });

    expSnippetToggle.addEventListener('pointermove', e => {
        if (!snippetHoldTimer) return;
        if (Math.hypot(e.clientX - snippetStartX, e.clientY - snippetStartY) > 10) {
            clearSnippetHold();
        }
    });

    ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => {
        expSnippetToggle.addEventListener(ev, clearSnippetHold);
    });

    expSnippetToggle.addEventListener('contextmenu', e => e.preventDefault());

    expSnippetToggle.addEventListener('click', e => {
        e.stopPropagation();
        if (snippetLongPressed) {
            snippetLongPressed = false;
            return;
        }
        toggleLyricSnippet();
    });
}

if (expLyricsToggle) {
    expLyricsToggle.onclick = () => {
        if (isMobile()) { openLyricsCard(); return; }
        setDesktopExpandedLyricsOpen(!desktopExpandedLyricsOpen);
    };
}

if (lyricsBtn) {
    lyricsBtn.onclick = () => {
        if (mobileQuery.matches) {
            openExpandedPlayer({ revealLyrics: true });
        } else {
            openExpandedPlayer({ revealLyrics: !desktopExpandedLyricsOpen });
        }
    };
}

setupAmLyrics();

const lyricsHeader = document.getElementById('lyrics-panel-header');
if (lyricsHeader && lyricsPanel) {
    let isDragging = false;
    let startX, startY, initialLeft, initialTop;

    lyricsHeader.onmousedown = e => {
        isDragging = true;
        startX = e.clientX; startY = e.clientY;
        const rect = lyricsPanel.getBoundingClientRect();
        initialLeft = rect.left; initialTop = rect.top;
        lyricsPanel.style.bottom = 'auto'; lyricsPanel.style.right = 'auto';
        lyricsPanel.style.left = initialLeft + 'px'; lyricsPanel.style.top = initialTop + 'px';
        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);
    };

    function onMouseMove(e) {
        if (!isDragging) return;
        lyricsPanel.style.left = (initialLeft + e.clientX - startX) + 'px';
        lyricsPanel.style.top = (initialTop + e.clientY - startY) + 'px';
    }

    function onMouseUp() {
        isDragging = false;
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
    }
}

const lyricsCloseBtn = document.getElementById('lyrics-close-btn');
if (lyricsCloseBtn) {
    lyricsCloseBtn.onclick = () => {
        lyricsOpen = false;
        invalidateLyricScrollCache();
        if (lyricsPanel) lyricsPanel.classList.remove('open');
        if (lyricsBtn) lyricsBtn.classList.remove('active');
    };
}

async function loadLyrics(t) {
    if (!t) {
        lyricsTrackId = null;
        syncedLyrics = []; plainLyrics = '';
        currentLyricsSources = { word: null, lrc: null, active: 'word' };
        amsErrored = false;
        lrcFetchDone = true;
        lastExpLyricIdx = -1;
        invalidateLyricScrollCache();
        if (expLyricsWrap) { expLyricsWrap.style.display = 'none'; expLyricsWrap.style.flex = '0'; }
        setLyricsMessage("No track selected", "");
        loadAmLyricsForTrack(null);
        updateLyricsHeaderUI();
        return;
    }

    if (lyricsTrackId === t.id && !lyricsFailed.has(t.id)) return;
    lyricsFailed.delete(t.id);

    const isInLibrary = isTrackInLibrary(t);
    const isPreviewTrack = t && !isInLibrary && (String(t.id).startsWith('deezer:') || String(t.id).startsWith('http') || !!t.link || !!t.streamUrl);

    if (isPreviewTrack) {
        lyricsTrackId = t.id;
        syncedLyrics = []; plainLyrics = '';
        currentLyricsSources = { word: null, lrc: null, active: 'word' };
        amsErrored = false;
        lrcFetchDone = true;
        lastExpLyricIdx = -1;
        invalidateLyricScrollCache();
        if (expLyricsWrap) { expLyricsWrap.style.display = 'none'; expLyricsWrap.style.flex = '0'; }
        setLyricsMessage("Lyrics disabled for preview songs", "");
        loadAmLyricsForTrack(null);
        updateLyricsHeaderUI();
        return;
    }

    const requestSeq = ++lyricsRequestSeq;
    lyricsTrackId = t.id;
    syncedLyrics = []; plainLyrics = '';
    const isIOSApp = window.Capacitor && window.Capacitor.getPlatform() === 'ios';
    const savedPick = getSavedLyricsPick(t.id);
    currentLyricsSources = {
        word: null,
        lrc: null,
        active: isIOSApp ? 'lrc' : (savedPick ? 'lrc' : 'word')
    };
    amsErrored = false;
    lrcFetchDone = false;
    lastExpLyricIdx = -1;
    invalidateLyricScrollCache();

    setLyricsMessage("Loading lyrics\u2026", "\u2026");
    if (expLyricsWrap) { expLyricsWrap.style.display = 'flex'; expLyricsWrap.style.flex = ''; }
    if (!isIOSApp) {
        loadAmLyricsForTrack(t);
    }
    updateLyricsHeaderUI();

    try {
        const rawTitle = (t.title || '').trim();
        let lrcItem = null;

        if (savedPick) {
            const sq = new URLSearchParams({ title: rawTitle, artist: t.artist || '' });
            const sr = await fetch(`/api/lyrics/search?${sq}`, { headers: token ? { 'x-auth-token': token } : {} });
            if (sr.ok) {
                const sItems = await sr.json();
                if (requestSeq !== lyricsRequestSeq || lyricsTrackId !== t.id) return;
                const match = sItems.find(i => i.id === savedPick.id);
                if (match) lrcItem = match;
            }
        }

        if (!lrcItem) {
            const cq = new URLSearchParams({ title: rawTitle, artist: t.artist || '' });
            const cr = await fetch(`/api/lyrics/curated?${cq}`, { headers: token ? { 'x-auth-token': token } : {} });
            if (cr.ok) {
                const cData = await cr.json();
                if (cData.exists) {
                    if (cData.data) {
                        lrcItem = cData.data;
                    } else if (cData.lrclibId) {
                        const sq = new URLSearchParams({ id: cData.lrclibId });
                        const sr = await fetch(`/api/lyrics/search?${sq}`, { headers: token ? { 'x-auth-token': token } : {} });
                        if (sr.ok) {
                            const sItems = await sr.json();
                            if (requestSeq !== lyricsRequestSeq || lyricsTrackId !== t.id) return;
                            const match = sItems.find(i => i.id === cData.lrclibId);
                            if (match) lrcItem = match;
                        }
                    }
                }
            }
        }

        if (!lrcItem) {
            const q = new URLSearchParams({ title: rawTitle, artist: t.artist || '', album: t.album || '' });
            const r = await fetch(`/api/lyrics?${q}`, { headers: token ? { 'x-auth-token': token } : {} });
            if (r.ok) {
                const d = await r.json();
                if (requestSeq !== lyricsRequestSeq || lyricsTrackId !== t.id) return;
                if ((d.type === 'synced' && d.lyrics) || (d.type === 'plain' && d.lyrics) || d.instrumental) {
                    lrcItem = {
                        source: d.source === 'lrclib' ? 'LRCLIB' : (d.source || 'LRCLIB'),
                        syncedLyrics: d.type === 'synced' ? d.lyrics : null,
                        plainLyrics: d.type === 'plain' ? d.lyrics : null,
                        instrumental: !!d.instrumental
                    };
                }
            }
        }

        if (requestSeq !== lyricsRequestSeq || lyricsTrackId !== t.id) return;
        lrcFetchDone = true;

        if (lrcItem) {
            let lrcSynced = [];
            let lrcPlain = '';
            let ttml = '';
            let parsedLines = [];

            if (lrcItem.syncedLyrics) {
                lrcSynced = parseLRC(lrcItem.syncedLyrics);
                lrcPlain = lrcItem.plainLyrics || '';
                ttml = lrcToTtml(lrcSynced, t?.duration);
                parsedLines = window.AmLyrics?.parseTTML(ttml)?.lines || [];
            } else if (lrcItem.plainLyrics) {
                lrcSynced = [];
                lrcPlain = lrcItem.plainLyrics;
                ttml = plainToTtml(lrcPlain, t?.duration);
                parsedLines = window.AmLyrics?.parseTTML(ttml)?.lines || [];
            }

            currentLyricsSources.lrc = {
                source: lrcItem.source || 'LRCLIB',
                lines: parsedLines,
                originalTTML: ttml,
                syncedLyrics: formatSyncedLyrics(parsedLines.length ? parsedLines : lrcSynced),
                plainLyrics: lrcPlain,
                instrumental: !!lrcItem.instrumental
            };

            if (lrcItem.instrumental) {
                currentLyricsSources.active = 'lrc';
                syncedLyrics = [];
                plainLyrics = '';
                invalidateLyricScrollCache();
                ['exp-card-am-lyrics', 'exp-desktop-am-lyrics', 'vert-am-lyrics'].forEach(id => {
                    clearAmElement(document.getElementById(id), false);
                });
                getLyricScrollEls().forEach(scroll => { if (scroll && !scroll.querySelector('am-lyrics')) scroll.innerHTML = '<div style="height:100%;display:flex;align-items:center;justify-content:center;padding:24px 14px;text-align:center;color:var(--muted);font-size:12px">Instrumental</div>'; });
                if (expLyricCur) expLyricCur.innerHTML = '<span style="font-size:11px;font-weight:400;color:var(--muted);text-transform:uppercase;letter-spacing:0.08em">Instrumental</span>';
                if (expLyricNext) expLyricNext.textContent = '';
                updateLyricsHeaderUI();
                const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
                if (plugin && typeof plugin.updateLyrics === 'function') {
                    plugin.updateLyrics({ current: 'Instrumental', next: '', all: [] });
                }
            } else if (isIOSApp || currentLyricsSources.active === 'lrc' || (!currentLyricsSources.word && amsErrored)) {
                applyLyricsSource('lrc');
            } else {
                updateLyricsHeaderUI();
            }
        } else if (isIOSApp || (!currentLyricsSources.word && amsErrored)) {
            ['exp-card-am-lyrics', 'exp-desktop-am-lyrics', 'vert-am-lyrics'].forEach(id => {
                clearAmElement(document.getElementById(id), false);
            });
            if (expLyricsWrap) { expLyricsWrap.style.display = 'none'; expLyricsWrap.style.flex = '0'; }
            setLyricsMessage("No lyrics found", "");
            updateLyricsHeaderUI();
        }
    } catch (_) {
        if (requestSeq !== lyricsRequestSeq || lyricsTrackId !== t.id) return;
        lrcFetchDone = true;
        if (isIOSApp || (!currentLyricsSources.word && amsErrored)) {
            lyricsFailed.add(t.id);
            ['exp-card-am-lyrics', 'exp-desktop-am-lyrics', 'vert-am-lyrics'].forEach(id => {
                clearAmElement(document.getElementById(id), false);
            });
            if (expLyricsWrap) { expLyricsWrap.style.display = 'none'; expLyricsWrap.style.flex = '0'; }
            setLyricsMessage("No lyrics found", "");
            updateLyricsHeaderUI();
        }
    }
}

const LYRICS_PICK_KEY = 'lyrics_pick';
const lyricsPickerBtn = document.getElementById('lyrics-picker-btn');
const lyricsPickerDropdown = document.getElementById('lyrics-picker-dropdown');
let lyricsPickerOpen = false;

function getSavedLyricsPick(trackId) {
    try { const picks = JSON.parse(localStorage.getItem(LYRICS_PICK_KEY) || '{}'); return picks[trackId] || null; }
    catch (_) { return null; }
}

function saveLyricsPick(trackId, pick) {
    try {
        const picks = JSON.parse(localStorage.getItem(LYRICS_PICK_KEY) || '{}');
        if (pick) picks[trackId] = pick; else delete picks[trackId];
        localStorage.setItem(LYRICS_PICK_KEY, JSON.stringify(picks));
    } catch (_) { }
}

async function saveCuratedPick(artist, title, item) {
    try {
        console.log('[curated] Saving pick:', { artist, title, item });
        const q = new URLSearchParams({ artist, title });
        const lrclibId = typeof item === 'object' ? item?.id : item;
        const lyricsData = typeof item === 'object' ? item : null;
        const r = await fetch(`/api/lyrics/curated?${q}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(token ? { 'x-auth-token': token } : {}) },
            body: JSON.stringify({ lrclibId, lyricsData })
        });
        console.log('[curated] Response:', r.status, r.ok);
        return r.ok;
    } catch (e) { console.error('[curated] Error:', e); return false; }
}

function applyLyricsPick(item, manual = false) {
    if (!audio) return;
    const t = trackMap.get(lyricsTrackId);
    if (!t) return;

    let srcSynced = [];
    let srcPlain = '';
    let ttml = '';
    let parsedLines = [];

    if (item.syncedLyrics) {
        srcSynced = parseLRC(item.syncedLyrics);
        srcPlain = item.plainLyrics || '';
        ttml = lrcToTtml(srcSynced, t?.duration);
        parsedLines = window.AmLyrics?.parseTTML(ttml)?.lines || [];
    } else if (item.plainLyrics) {
        srcSynced = [];
        srcPlain = item.plainLyrics;
        ttml = plainToTtml(srcPlain, t?.duration);
        parsedLines = window.AmLyrics?.parseTTML(ttml)?.lines || [];
    } else if (item.instrumental) {
        srcSynced = [];
        srcPlain = '';
        ttml = '';
        parsedLines = [];
    }

    currentLyricsSources.lrc = {
        source: item.source || 'LRCLIB',
        lines: parsedLines,
        originalTTML: ttml,
        syncedLyrics: srcSynced,
        plainLyrics: srcPlain,
        instrumental: !!item.instrumental
    };

    if (item.instrumental) {
        currentLyricsSources.active = 'lrc';
        syncedLyrics = [];
        plainLyrics = '';
        invalidateLyricScrollCache();
        getLyricScrollEls().forEach(scroll => { if (scroll && !scroll.querySelector('am-lyrics')) scroll.innerHTML = '<div style="height:100%;display:flex;align-items:center;justify-content:center;padding:24px 14px;text-align:center;color:var(--muted);font-size:12px">Instrumental</div>'; });
        if (expLyricCur) expLyricCur.innerHTML = '<span style="font-size:11px;font-weight:400;color:var(--muted);text-transform:uppercase;letter-spacing:0.08em">Instrumental</span>';
        if (expLyricNext) expLyricNext.textContent = '';
        updateLyricsHeaderUI();
    } else {
        applyLyricsSource('lrc');
    }

    if (item.syncedLyrics || item.plainLyrics || item.instrumental) {
        if (lyricsTrackId) lyricsFailed.delete(lyricsTrackId);
        if (t?.id) lyricsFailed.delete(t.id);
        if (expLyricsWrap) {
            expLyricsWrap.style.flex = '';
            expLyricsWrap.style.display = lyricsCardOpen ? 'none' : 'flex';
        }
    }

    if (manual) {
        saveLyricsPick(lyricsTrackId, { id: item.id, trackName: item.trackName, artistName: item.artistName, albumName: item.albumName });
        saveCuratedPick(t.artist || '', t.title || '', item);
    }
}

function closeLyricsPicker() {
    lyricsPickerOpen = false;
    if (lyricsPickerBtn) lyricsPickerBtn.classList.remove('open');
    if (lyricsPickerDropdown) { lyricsPickerDropdown.classList.remove('open'); lyricsPickerDropdown.innerHTML = ''; }
}

async function openLyricsPicker() {
    if (lyricsPickerOpen) { closeLyricsPicker(); return; }
    lyricsPickerOpen = true;
    if (lyricsPickerBtn) lyricsPickerBtn.classList.add('open');
    if (!lyricsPickerDropdown) return;

    lyricsPickerDropdown.innerHTML = '<div class="lyrics-picker-loading">Searching\u2026</div>';
    lyricsPickerDropdown.classList.add('open');

    const t = trackMap.get(lyricsTrackId);
    if (!t) { closeLyricsPicker(); return; }

    try {
        const rawTitle = (t.title || '').trim();
        const q = new URLSearchParams({ title: rawTitle, artist: t.artist || '' });
        const r = await fetch(`/api/lyrics/search?${q}`, { headers: token ? { 'x-auth-token': token } : {} });
        if (!r.ok) throw new Error('search failed');
        const items = await r.json();
        if (!lyricsPickerOpen) return;

        const savedPick = getSavedLyricsPick(lyricsTrackId);
        let wordOptionHtml = '';
        if (currentLyricsSources.word) {
            const isWordSelected = currentLyricsSources.active === 'word';
            wordOptionHtml = `
                <div class="lyrics-picker-item${isWordSelected ? ' selected' : ''}" data-pick-type="word">
                    <div class="lyrics-picker-item-name">External</div>
                    <div class="lyrics-picker-item-meta">
                        <span class="lyrics-picker-item-badge synced">synced</span>
                    </div>
                </div>
            `;
        }

        if (!items.length && !currentLyricsSources.word) {
            lyricsPickerDropdown.innerHTML = '<div class="lyrics-picker-empty">No results found</div>';
            return;
        }

        const itemsHtml = items.map(item => {
            const badges = [];
            if (item.hasSynced) badges.push('<span class="lyrics-picker-item-badge synced">synced</span>');
            else if (item.hasPlain) badges.push('<span class="lyrics-picker-item-badge">plain</span>');
            else badges.push('<span class="lyrics-picker-item-badge">none</span>');
            if (item.instrumental) badges.push('<span class="lyrics-picker-item-badge">instr.</span>');
            const duration = item.duration ? `${Math.floor(item.duration / 60)}:${String(Math.floor(item.duration % 60)).padStart(2, '0')}` : '';
            const isSelected = currentLyricsSources.active === 'lrc' && savedPick && savedPick.id === item.id;
            const name = `${item.trackName || ''} \u00B7 ${item.artistName || 'Unknown'}`;
            return `<div class="lyrics-picker-item${isSelected ? ' selected' : ''}" data-pick-id="${item.id}">
                <div class="lyrics-picker-item-name">${escHtml(name)}</div>
                <div class="lyrics-picker-item-meta">
                    ${item.albumName ? `<span>${escHtml(item.albumName)}</span>` : ''}
                    ${duration ? `<span>${duration}</span>` : ''}
                    ${badges.join('')}
                </div>
            </div>`;
        }).join('');

        lyricsPickerDropdown.innerHTML = wordOptionHtml + itemsHtml;

        lyricsPickerDropdown.querySelectorAll('.lyrics-picker-item').forEach(el => {
            el.addEventListener('click', () => {
                if (el.dataset.pickType === 'word') {
                    switchLyricsSource('word');
                    closeLyricsPicker();
                    return;
                }
                const id = parseInt(el.dataset.pickId);
                const item = items.find(i => i.id === id);
                if (item) applyLyricsPick(item, true);
                closeLyricsPicker();
            });
        });
    } catch (_) {
        if (lyricsPickerOpen) lyricsPickerDropdown.innerHTML = '<div class="lyrics-picker-empty">Search failed</div>';
    }
}

function escHtml(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

if (lyricsPickerBtn) lyricsPickerBtn.addEventListener('click', (e) => { e.stopPropagation(); openLyricsPicker(); });

document.addEventListener('click', (e) => {
    if (lyricsPickerOpen && !lyricsPickerDropdown?.contains(e.target)) closeLyricsPicker();
});

function parseLRC(lrc) {
    if (!lrc) return [];
    const results = [];
    const tagRegex = /\[(\d{1,2}):(\d{2})(?:\.(\d+))?\]/g;
    const lines = lrc.split('\n');
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const times = [];
        let match;
        tagRegex.lastIndex = 0;
        while ((match = tagRegex.exec(line)) !== null) {
            const min = parseInt(match[1], 10);
            const sec = parseInt(match[2], 10);
            const frac = match[3] ? parseFloat('0.' + match[3]) : 0;
            times.push(min * 60 + sec + frac);
        }
        if (!times.length) continue;
        const text = line.replace(/\[\d{1,2}:\d{2}(?:\.\d+)?\]/g, '').trim();
        for (const t of times) {
            results.push({ time: t, text });
        }
    }
    results.sort((a, b) => a.time - b.time);
    return results;
}

function renderSyncedLyrics() {
    invalidateLyricScrollCache();
    const targets = getLyricScrollEls();
    for (var i = 0; i < targets.length; i++) {
        var scroll = targets[i];
        if (!scroll || scroll.querySelector('am-lyrics')) continue;
        scroll.innerHTML = '';
        for (var j = 0; j < syncedLyrics.length; j++) {
            var l = syncedLyrics[j];
            var div = document.createElement('div');
            div.className = 'lyric-line';
            div.textContent = l.text || '\u00b7';
            div.dataset.idx = j;
            div.onclick = (function (t) { return function () { if (audio) { seeking = true; audio.currentTime = t; updateSyncedLyricsState(true, t); syncAmLyricsTime(t); seeking = false; if (typeof jamParty !== 'undefined' && jamParty.isConnected() && !jamParty.isApplyingRemote) jamParty.sendSeek(t, !audio.paused); } }; })(l.time);
            scroll.appendChild(div);
        }
    }
    applyLyricsFontSize();
}

function renderPlainLyrics() {
    invalidateLyricScrollCache();
    const targets = getLyricScrollEls();
    for (var i = 0; i < targets.length; i++) {
        var scroll = targets[i];
        if (!scroll || scroll.querySelector('am-lyrics')) continue;
        scroll.innerHTML = '';
        var lines = plainLyrics.split('\n');
        for (var j = 0; j < lines.length; j++) {
            var div = document.createElement('div');
            div.className = 'lyric-line';
            div.textContent = lines[j] || ' ';
            scroll.appendChild(div);
        }
    }
    applyLyricsFontSize();
    const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
    if (plugin && typeof plugin.updateLyrics === 'function') {
        const lines = plainLyrics ? plainLyrics.split('\n').map((text, idx) => ({ time: -1, text })) : [];
        plugin.updateLyrics({ current: 'No synced lyrics available', next: '', all: lines });
    }
}

let lastExpLyricIdx = -1;

function updateSyncedLyricsState(force = false, atTime = null) {
    if (!audio) return;
    if (!syncedLyrics.length && !plainLyrics && !force) return;

    const anyVisible = playerExpanded || lyricsOpen;

    if (!anyVisible && !force && syncedLyrics.length) {
        const baseTime = atTime !== null ? atTime : (audio?.currentTime || 0);
        const t = baseTime;
        lastExpLyricIdx = syncedLyrics.findIndex((l, i) => {
            const n = syncedLyrics[i + 1];
            return t >= l.time && (!n || t < n.time);
        });
        return;
    }

    if (!syncedLyrics.length) {
        if (plainLyrics) return;
        const isLoading = expLyricCur && expLyricCur.querySelector('.loading-ring, .loading-dots');
        if (expLyricCur && !isLoading) {
            clearTimeout(lyricUpdateTimers.cur);
            expLyricCur.style.opacity = '0';
            lyricUpdateTimers.cur = setTimeout(() => { expLyricCur.innerHTML = '<span class="loading-dots"></span>'; expLyricCur.style.opacity = '1' }, 100);
        }
        if (expLyricNext) {
            clearTimeout(lyricUpdateTimers.next);
            expLyricNext.style.opacity = '0';
            lyricUpdateTimers.next = setTimeout(() => { expLyricNext.textContent = ''; expLyricNext.style.opacity = '1' }, 100);
        }
        return;
    }

    const FADE_LOOKAHEAD = force ? 0 : 0.10;
    const baseTime = atTime !== null ? atTime : (audio?.currentTime || 0);
    const t = baseTime + FADE_LOOKAHEAD;
    const idx = syncedLyrics.findIndex((l, i) => { const n = syncedLyrics[i + 1]; return t >= l.time && (!n || t < n.time) });
    if (!force && idx === lastExpLyricIdx) return;
    lastExpLyricIdx = idx;

    const curText = idx >= 0 ? (syncedLyrics[idx].text || '<span class="loading-dots"></span>') : '<span class="loading-dots"></span>';
    const nextText = idx >= 0 && syncedLyrics[idx + 1] ? (syncedLyrics[idx + 1].text || '·') : '';

    const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
    if (plugin && typeof plugin.updateLyrics === 'function') {
        let plainCur = idx >= 0 ? (syncedLyrics[idx].text || '') : '';
        let plainNext = idx >= 0 && syncedLyrics[idx + 1] ? (syncedLyrics[idx + 1].text || '') : '';
        if (!syncedLyrics.length && plainLyrics) {
            plainCur = "No synced lyrics available";
            plainNext = "";
        }
        plugin.updateLyrics({ current: plainCur, next: plainNext, all: syncedLyrics });
    }

    if (expLyricCur) {
        clearTimeout(lyricUpdateTimers.cur);
        if (force) {
            expLyricCur.innerHTML = curText; expLyricCur.style.opacity = '1'; expLyricCur.style.transform = 'translateY(0)';
        } else {
            expLyricCur.style.opacity = '0'; expLyricCur.style.transform = 'translateY(6px)';
            lyricUpdateTimers.cur = setTimeout(() => { expLyricCur.innerHTML = curText; expLyricCur.style.opacity = '1'; expLyricCur.style.transform = 'translateY(0)' }, 100);
        }
    }
    if (expLyricNext) {
        clearTimeout(lyricUpdateTimers.next);
        if (force) {
            expLyricNext.textContent = nextText; expLyricNext.style.opacity = '1'; expLyricNext.style.transform = 'translateY(0)';
        } else {
            expLyricNext.style.opacity = '0'; expLyricNext.style.transform = 'translateY(6px)';
            lyricUpdateTimers.next = setTimeout(() => { expLyricNext.textContent = nextText; expLyricNext.style.opacity = '1'; expLyricNext.style.transform = 'translateY(0)' }, 100);
        }
    }

    getLyricScrollEls().forEach(scroll => {
        const oldActive = scroll.querySelector('.lyric-line.active');
        let shouldScroll = force;
        if (!force && oldActive) {
            const elTop = oldActive.offsetTop;
            const elBottom = elTop + oldActive.offsetHeight;
            const scrollTop = scroll.scrollTop;
            const scrollBottom = scrollTop + scroll.clientHeight;
            if (elBottom >= scrollTop && elTop <= scrollBottom) shouldScroll = true;
        } else if (!force && !oldActive) {
            shouldScroll = true;
        }
        if (oldActive) oldActive.classList.remove('active');
        if (idx >= 0) {
            const el = scroll.querySelector(`[data-idx="${idx}"]`);
            if (el) {
                el.classList.add('active');
                if (shouldScroll) {
                    const top = el.offsetTop - scroll.clientHeight / 2 + el.offsetHeight / 2;
                    scroll.scrollTo({ top: Math.max(0, top), behavior: force ? 'auto' : 'smooth' });
                }
            }
        }
    });
}

let _lastPersistedPos = -1;
let _lastPersistedTrackId = '';

function persistPlaybackPosition(force = false, explicitTime = null, explicitTrack = null) {
    const activeTrack = explicitTrack || (queue && qIdx >= 0 ? queue[qIdx] : null);
    const trackId = activeTrack?.id ? String(activeTrack.id) : '';
    if (!trackId) return;
    if (explicitTime === null && typeof _cleanupInitRestorePos === 'function') {
        return;
    }
    const rawTime = explicitTime !== null ? explicitTime : (audio ? audio.currentTime : 0);
    if (!isFinite(rawTime) || rawTime < 0) return;
    if (!force && trackId === _lastPersistedTrackId && Math.abs(rawTime - _lastPersistedPos) < 2.0) {
        return;
    }
    _lastPersistedTrackId = trackId;
    _lastPersistedPos = rawTime;
    localStorage.setItem('music_pos', String(rawTime));
    localStorage.setItem('music_pos_track_id', trackId);
    const dur = getRealDuration() || activeTrack?.duration || 0;
    if (isFinite(dur) && dur > 0) {
        localStorage.setItem('music_pos_duration', String(dur));
    }
}

if (audio) {
    audio.addEventListener('timeupdate', () => {
        persistPlaybackPosition(false);
        const d = getRealDuration();
        const remoteScrubbing = typeof jamParty !== 'undefined' && jamParty.isRemoteScrubbing();
        if (!seeking && !remoteScrubbing && d) {
            if (timeCur) timeCur.textContent = fmt(audio.currentTime);
            if (expTimeCur) expTimeCur.textContent = fmt(audio.currentTime);
            if (vertTimeCur) vertTimeCur.textContent = fmt(audio.currentTime);
        }
        updateSyncedLyricsState();
        syncAmLyricsTime(audio.currentTime);
    });

    audio.addEventListener('pause', () => {
        persistPlaybackPosition(true);
    });

    audio.addEventListener('seeked', () => {
        persistPlaybackPosition(true);
    });

    let rafId = null;
    let _lastRafTime = 0;
    const tickProgress = (timestamp) => {
        if (timestamp - _lastRafTime >= 33) {
            _lastRafTime = timestamp;
            const d = getRealDuration();
            const remoteScrubbing = typeof jamParty !== 'undefined' && jamParty.isRemoteScrubbing();
            if (!seeking && !remoteScrubbing && d && !audio.paused) {
                const pct = (audio.currentTime / d) * 100;
                if (progress) progress.value = pct;
                if (expProgress) expProgress.value = pct;
                if (vertProgress) vertProgress.value = pct;
                syncAmLyricsTime(audio.currentTime);
            }
        }
        rafId = requestAnimationFrame(tickProgress);
    };

    audio.addEventListener('trackAdvancedNatively', () => {
        if (_trackTransition) return;
        syncGaplessNextTrack();
    });

    audio.addEventListener('play', () => {
        cancelAnimationFrame(rafId);
        _lastRafTime = 0;
        rafId = requestAnimationFrame(tickProgress);
    });
    audio.addEventListener('pause', () => cancelAnimationFrame(rafId));
    audio.addEventListener('ended', () => cancelAnimationFrame(rafId));
}

function escAttr(s) { return (s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }


const MAX_DOMINANT_COLOR_CACHE = 50;
const _dominantColorCache = new Map();
let _dominantColorCanvas = null;
let _dominantColorCtx = null;

function getDominantColor(img) {
    const key = img.src || img.currentSrc;
    if (key && _dominantColorCache.has(key)) return _dominantColorCache.get(key);

    if (!_dominantColorCanvas) {
        _dominantColorCanvas = document.createElement('canvas');
        _dominantColorCanvas.width = 64;
        _dominantColorCanvas.height = 64;
        _dominantColorCtx = _dominantColorCanvas.getContext('2d', { willReadFrequently: true });
    }
    const canvas = _dominantColorCanvas;
    const ctx = _dominantColorCtx;
    const size = 64;
    ctx.drawImage(img, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;

    const BUCKETS = 12;
    const buckets = Array.from({ length: BUCKETS }, () => ({ r: 0, g: 0, b: 0, count: 0 }));
    let fallR = 0, fallG = 0, fallB = 0, fallCount = 0;

    for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const delta = max - min;
        const lightness = (max + min) / 2;
        if (lightness < 20 || lightness > 240 || delta < 25) continue;
        let hue = 0;
        if (delta > 0) {
            if (max === r) hue = ((g - b) / delta + 6) % 6;
            else if (max === g) hue = (b - r) / delta + 2;
            else hue = (r - g) / delta + 4;
        }
        const bucketIdx = Math.min(Math.floor(hue / 6 * BUCKETS), BUCKETS - 1);
        buckets[bucketIdx].r += r; buckets[bucketIdx].g += g; buckets[bucketIdx].b += b; buckets[bucketIdx].count++;
        fallR += r; fallG += g; fallB += b; fallCount++;
    }

    let bestR, bestG, bestB;
    const best = buckets.reduce((a, b) => b.count > a.count ? b : a, buckets[0]);
    if (best.count > 0) {
        bestR = Math.round(best.r / best.count);
        bestG = Math.round(best.g / best.count);
        bestB = Math.round(best.b / best.count);
    } else if (fallCount > 0) {
        bestR = Math.round(fallR / fallCount);
        bestG = Math.round(fallG / fallCount);
        bestB = Math.round(fallB / fallCount);
    } else {
        let tr = 0, tg = 0, tb = 0, tc = data.length / 4;
        for (let i = 0; i < data.length; i += 4) { tr += data[i]; tg += data[i + 1]; tb += data[i + 2]; }
        bestR = Math.round(tr / tc); bestG = Math.round(tg / tc); bestB = Math.round(tb / tc);
    }

    const lum = (0.299 * bestR + 0.587 * bestG + 0.114 * bestB) / 255;
    const factor = 0.25 + lum * 0.25;
    const result = `rgb(${Math.round(bestR * factor)}, ${Math.round(bestG * factor)}, ${Math.round(bestB * factor)})`;

    if (key) {
        if (_dominantColorCache.size >= MAX_DOMINANT_COLOR_CACHE) {
            _dominantColorCache.delete(_dominantColorCache.keys().next().value);
        }
        _dominantColorCache.set(key, result);
    }
    return result;
}

function clearDetailAdaptiveBackground() {
    document.querySelectorAll('#playlist-detail.adaptive-detail').forEach(el => {
        el.classList.remove('adaptive-detail');
        el.style.removeProperty('--detail-adaptive-color');
        el.style.background = '';
    });
}

function isAdaptiveDetailEligible() {
    if (!currentDetailView) return false;
    if (currentDetailView.type === 'artist' || currentDetailView.type === 'album') return true;
    if (currentDetailView.type === 'playlist') {
        const plId = String(currentDetailView.id || currentPlaylist?.id || '');
        return !!plId && !plId.startsWith('smart:');
    }
    return false;
}

function applyDetailAdaptiveBackground(imgEl) {
    if (!isAdaptiveDetailEligible()) {
        clearDetailAdaptiveBackground();
        return;
    }
    if (!imgEl) return;
    const apply = () => {
        if (!isAdaptiveDetailEligible()) return;
        if (!imgEl.isConnected) return;
        try {
            const color = getDominantColor(imgEl);
            const detailEl = imgEl.closest('#playlist-detail');
            if (detailEl) {
                detailEl.style.setProperty('--detail-adaptive-color', color);
                const fadeStop = currentDetailView?.type === 'playlist' ? '400px' : '50%';
                detailEl.style.background = `linear-gradient(${color} 0%, var(--bg) ${fadeStop})`;
                detailEl.classList.add('adaptive-detail');
            }
        } catch (e) { }
    };
    if (imgEl.complete && imgEl.naturalWidth !== 0) apply();
    else imgEl.addEventListener('load', apply, { once: true });
}

async function updateAdaptiveBackground() {
    if (!adaptiveMode || !playerExpanded || !expCover || expCover.style.display === 'none') {
        if (expPlayer) { expPlayer.classList.remove('adaptive'); expPlayer.style.background = ''; }
        updateStatusBar();
        return;
    }
    const imgEl = expCover.tagName === 'IMG' ? expCover : expCover.querySelector('img');
    if (!imgEl) return;
    const apply = () => {
        if (!adaptiveMode) return;
        try {
            const color = getDominantColor(imgEl);
            expPlayer.style.setProperty('--adaptive-color', color);
            expPlayer.style.background = `linear-gradient(${color} 0%, var(--bg) 100%)`;
            expPlayer.classList.add('adaptive');
            updateStatusBar(color);
        } catch (e) { }
    };
    if (imgEl.complete && imgEl.naturalWidth !== 0) apply();
    else imgEl.addEventListener('load', apply, { once: true });
}

if (expAdaptiveBtn) {
    expAdaptiveBtn.classList.toggle('active', adaptiveMode);
    expAdaptiveBtn.onclick = () => {
        const currentTrack = qIdx >= 0 ? queue[qIdx] : null;
        const canvasUrl = currentTrack ? getCanvasForTrack(currentTrack) : null;
        if (canvasUrl) {
            canvasDisabled = !canvasDisabled;
            localStorage.setItem('canvas_disabled', canvasDisabled);
            expAdaptiveBtn.classList.toggle('active', !canvasDisabled);
            if (vertCanvasToggle) vertCanvasToggle.classList.toggle('active', !canvasDisabled);
            updateExpandedNowPlaying(currentTrack);
            updateAdaptiveBackground();
            notifyNativePlaybackState();
        } else {
            adaptiveMode = !adaptiveMode;
            localStorage.setItem('adaptive_mode', adaptiveMode);
            expAdaptiveBtn.classList.toggle('active', adaptiveMode);
            updateAdaptiveBackground();
        }
    };
}

if (vertCanvasToggle) {
    vertCanvasToggle.classList.toggle('active', !canvasDisabled);
    vertCanvasToggle.onclick = () => {
        const currentTrack = qIdx >= 0 ? queue[qIdx] : null;
        const canvasUrl = currentTrack ? getCanvasForTrack(currentTrack) : null;
        if (canvasUrl) {
            canvasDisabled = !canvasDisabled;
            localStorage.setItem('canvas_disabled', canvasDisabled);
            if (expAdaptiveBtn) expAdaptiveBtn.classList.toggle('active', !canvasDisabled);
            vertCanvasToggle.classList.toggle('active', !canvasDisabled);
            updateExpandedNowPlaying(currentTrack);
            updateAdaptiveBackground();
            notifyNativePlaybackState();
        }
    };
}

async function init() {

    const authToken = token || localStorage.getItem(TOKEN_KEY) || '';
    if (authToken && window.Capacitor?.Plugins?.AudioPlayerPlugin?.setAuthToken) {
        window.Capacitor.Plugins.AudioPlayerPlugin.setAuthToken({ token: authToken });
    }

    if (navigator.audioSession) {
        try { navigator.audioSession.type = 'playback'; }
        catch (e) { console.error('[AudioSession] Failed to set type:', e); }
    }

    cleanup();
    if (searchEl && !searchListener) {
        searchListener = debounce(applyFilter, 120);
        searchEl.addEventListener('input', searchListener);
    }
    const sidebarSearchEl = document.getElementById('sidebar-search');
    if (sidebarSearchEl && !sidebarSearchEl._listenerAttached) {
        sidebarSearchEl._listenerAttached = true;
        sidebarSearchEl.addEventListener('input', debounce(() => {
            if (searchEl) searchEl.value = sidebarSearchEl.value;
            applyFilter();
        }, 120));
    }

    if (isMobile()) {
        const dockSearch = document.getElementById('dock-search');
        const floatingSearchWrap = document.getElementById('floating-search-wrap');
        const floatingSearchClose = document.getElementById('floating-search-close');
        if (dockSearch) {
            dockSearch.onclick = (e) => {
                e.stopPropagation();
                floatingSearchWrap.style.display = 'flex';
                if (searchEl) searchEl.focus();
            };
        }
        if (floatingSearchClose) {
            floatingSearchClose.onclick = (e) => {
                e.stopPropagation();
                floatingSearchWrap.style.display = 'none';
                if (searchEl && searchEl.value !== '') { searchEl.value = ''; applyFilter(); }
            };
        }
    }

    setTokenCookie(token);
    if (queuePanel && !isMobile()) queuePanel.style.height = queueH + 'px';
    if (queuePanel) queuePanel.classList.remove('open');
    applyRepeat();
    applyShuffle();
    if (volumeSlider) volumeSlider.value = SAVED_VOL;
    if (expVolumeSlider) expVolumeSlider.value = SAVED_VOL;
    if (vertVolumeSlider) vertVolumeSlider.value = SAVED_VOL;
    const sv = SAVED_VOL / 100;
    if (audio) applyVolume(Math.pow(sv, 3));
    const initVolIcon = sv === 0 ? volIcons.muted : sv < 0.5 ? volIcons.low : volIcons.high;
    if (volumeIcon) volumeIcon.innerHTML = initVolIcon;
    if (expVolumeIcon) expVolumeIcon.innerHTML = initVolIcon;
    if (vertVolumeBtnIcon) vertVolumeBtnIcon.innerHTML = initVolIcon;

    const lastTrackData = JSON.parse(localStorage.getItem('music_last') || 'null');

    // Start buffering the last track immediately in parallel with library/playlist fetch
    if (lastTrackData?.id && audio && audio.paused && !_activelyPlayingTrackId) {
        const earlyStreamUrl = lastTrackData.streamUrl || Navidrome.getStreamUrl(lastTrackData.id);
        if (earlyStreamUrl && !audio.src?.includes(lastTrackData.id)) {
            audio.preload = 'auto';
            setAudioMetadata(lastTrackData);
            audio._isRestoreInit = true;
            audio.src = earlyStreamUrl;
            audio.load();
        }
    }

    await Promise.all([loadTracks(), loadPlaylists(), loadCanvasMap()]);
    refreshWishlistCache();
    if (typeof jamParty !== 'undefined') jamParty.checkInviteFromUrl();

    const userStartedPlaybackDuringInit = !!_activelyPlayingTrackId || (audio && !audio.paused);

    if (!userStartedPlaybackDuringInit && lastTrackData?.id) {
        ensureCoverUrl(lastTrackData.id);
    }

    if (!userStartedPlaybackDuringInit) {
        try {
            const last = JSON.parse(localStorage.getItem('music_last') || 'null');
            const rawPos = parseFloat(localStorage.getItem('music_pos') || '0');
            const savedPosTrackId = localStorage.getItem('music_pos_track_id') || '';
            const savedPosDur = parseFloat(localStorage.getItem('music_pos_duration') || '0');
            const savedQueueIds = JSON.parse(localStorage.getItem('music_queue') || '[]');
            const savedQIdx = parseInt(localStorage.getItem('music_qidx') || '0');

            if (last && last.id) {
                const t = trackMap.get(last.id) || last;
                const posMatchesTrack = !savedPosTrackId || savedPosTrackId === String(t.id);
                const savedDur = t.duration || (posMatchesTrack && isFinite(savedPosDur) ? savedPosDur : 0) || 0;
                let pos = (posMatchesTrack && isFinite(rawPos) && rawPos >= 1.0) ? rawPos : 0;
                if (pos > 0 && savedDur > 5) {
                    pos = pos < savedDur - 1.5 ? Math.min(pos, savedDur - 1.0) : 0;
                }
                if (savedQueueIds.length) {
                    queue = savedQueueIds.map(id => trackMap.get(id)).filter(Boolean);
                    qIdx = Math.min(savedQIdx, queue.length - 1);
                    if (!queue.length) { queue = [t]; qIdx = 0; }
                } else {
                    queue = [t]; qIdx = 0;
                }
                applyAudioDSP(t);
                if (player) { player.classList.remove('hidden'); updatePlayerHeight(); }
                updateDesktopPlayerVisibility();
                updatePlayerMetadata(t);
                updateHeartUI(t.starred);
                const pt = document.getElementById('player-thumb');
                if (pt) { pt.src = FALLBACK; loadCover(t.id, pt); }
                document.title = (t.title || '?') + ' \u00B7 ' + (t.artist || '?');

                if (savedDur > 0) {
                    if (timeTot) timeTot.textContent = fmt(savedDur);
                    if (expTimeTot) expTimeTot.textContent = fmt(savedDur);
                    if (vertTimeTot) vertTimeTot.textContent = fmt(savedDur);
                    if (pos > 0 && pos < savedDur) {
                        const pct = (pos / savedDur) * 100;
                        if (progress) progress.value = pct;
                        if (expProgress) expProgress.value = pct;
                        if (vertProgress) vertProgress.value = pct;
                        if (timeCur) timeCur.textContent = fmt(pos);
                        if (expTimeCur) expTimeCur.textContent = fmt(pos);
                        if (vertTimeCur) vertTimeCur.textContent = fmt(pos);
                    }
                }

                updateExpandedNowPlaying(t);
                loadLyrics(t);
                if (pos > 0) {
                    setTimeout(() => {
                        updateSyncedLyricsState(true, pos);
                        syncAmLyricsTime(pos);
                    }, 120);
                }

                if (audio) {
                    const alreadyBuffering = audio.src && audio.src.includes(t.id);
                    if (!alreadyBuffering) {
                        audio.preload = 'auto';
                        setAudioMetadata(t);
                        audio._isRestoreInit = true;
                        audio.src = t.streamUrl || Navidrome.getStreamUrl(t.id);
                        audio.load();
                    }
                    updateMediaSession(t);
                    if (pos > 0) {
                        let restored = false;
                        const restorePos = () => {
                            if (restored) return;
                            if (!audio.src.includes(t.id)) { cleanupRestore(); return; }
                            if (audio.seeking) return;
                            const d = (audio.duration && isFinite(audio.duration)) ? audio.duration : savedDur;
                            const target = (d > 5 && pos >= d - 1.5) ? 0 : (d > 0 ? Math.min(pos, Math.max(0, d - 1.0)) : pos);
                            if (target > 0) {
                                try {
                                    audio.currentTime = target;
                                    const hasSeekable = !!(audio.seekable && audio.seekable.length > 0);
                                    if (audio.seeking || hasSeekable || Math.abs((audio.currentTime || 0) - target) < 2.0) {
                                        restored = true;
                                        cleanupRestore();
                                    }
                                    updateSyncedLyricsState(true, target);
                                    syncAmLyricsTime(target);
                                } catch (e) { }
                            } else {
                                restored = true;
                                cleanupRestore();
                            }
                        };
                        const cleanupRestore = () => {
                            audio.removeEventListener('loadedmetadata', restorePos);
                            audio.removeEventListener('canplay', restorePos);
                            if (_cleanupInitRestorePos === cleanupRestore) _cleanupInitRestorePos = null;
                        };
                        _cleanupInitRestorePos = cleanupRestore;
                        if (audio.readyState >= 1) {
                            restorePos();
                        }
                        if (!restored) {
                            audio.addEventListener('loadedmetadata', restorePos);
                            audio.addEventListener('canplay', restorePos);
                        }
                    }
                    schedulePreloadNext();
                } else {
                    updateMediaSession(t);
                }
            }
        } catch (_) { }
    }

    renderQueue(true);
    notifyNativePlaybackState();
}

document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const queueRow = e.target.closest('.queue-item, .vert-queue-item');
    const trackRow = e.target.closest('.track');
    const playlistCard = e.target.closest('.playlist-card');
    const suggestedCard = e.target.closest('.suggested-card');
    if (queueRow) {
        const idx = typeof queueRow._queueIdx === 'number' ? queueRow._queueIdx : parseInt(queueRow.dataset.idx, 10);
        const trackData = queueRow._trackData || (!isNaN(idx) ? queue[idx] : null);
        if (trackData) openCtxMenu(e, trackData, { queueIndex: isNaN(idx) ? undefined : idx, rowEl: queueRow });
    } else if (trackRow) {
        const trackId = trackRow.dataset.id;
        const trackData = trackRow._trackData || trackMap.get(trackId);
        if (trackData) openCtxMenu(e, trackData, { rowEl: trackRow });
    } else if (suggestedCard) {
        const trackId = suggestedCard.dataset.id;
        const trackData = trackMap.get(trackId);
        if (trackData) openCtxMenu(e, trackData, { rowEl: suggestedCard });
    } else if (playlistCard) {
        const plId = playlistCard.dataset.id;
        const plData = playlists.find(x => x.id === plId);
        if (plData && !(plData.id && plData.id.startsWith('smart:'))) openPlaylistCtxMenu(e, plData);
    } else {
        closeCtxMenu();
    }
});

document.addEventListener('mouseup', () => { isSelecting = false; });
window.addEventListener('beforeunload', () => {
    persistPlaybackPosition(true);
    cleanup();
});
window.addEventListener('pagehide', () => {
    persistPlaybackPosition(true);
});

let wasPlayingBeforeHidden = false;
let _pendingBackgroundPlay = false;

document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        persistPlaybackPosition(true);
        wasPlayingBeforeHidden = audio && !audio.paused;
        return;
    }

    if (_pendingBackgroundPlay && audio && audio.paused && audio.src) {
        const pos = parseFloat(localStorage.getItem('music_pos') || '0');
        audio.play().catch(() => {
            const src = audio.src;
            audio.src = src; audio.load();
            if (pos > 0) audio.addEventListener('loadedmetadata', () => { audio.currentTime = pos; }, { once: true });
            audio.play().catch(e => console.error('Recovery after foreground failed:', e));
        });
    }
    _pendingBackgroundPlay = false;

    if (wasPlayingBeforeHidden && audio && audio.paused && audio.src) {
        audio.play().catch(e => console.error('Resume after visibility change failed:', e));
    }
    wasPlayingBeforeHidden = false;

    if ('mediaSession' in navigator && audio) navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';

    const ep = document.getElementById('expanded-player');
    if (ep && !ep.classList.contains('open')) {
        ep.style.transition = 'none';
        ep.style.transform = 'translateY(110%)';
        ep.style.visibility = 'hidden';
        requestAnimationFrame(() => { requestAnimationFrame(() => { ep.style.transition = ''; ep.style.transform = ''; ep.style.visibility = ''; }); });
    }
});

document.addEventListener('freeze', () => { wasPlayingBeforeHidden = audio && !audio.paused; });

document.addEventListener('resume', () => {
    if (wasPlayingBeforeHidden && audio && audio.paused && audio.src) audio.play().catch(e => console.error('Resume after freeze failed:', e));
    wasPlayingBeforeHidden = false;
});

window.addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    if (wasPlayingBeforeHidden && audio && audio.paused && audio.src) audio.play().catch(e => console.error('Resume after BFCache restore failed:', e));
});

let swRegistration = null;

function activateUpdate() {
    if (!swRegistration?.waiting) { console.log('[SW] No update waiting'); return; }
    console.log('[SW] Activating update...');
    swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
}

window.getSWStatus = function () {
    if (!swRegistration) return { error: 'No SW registration' };
    return {
        swScope: swRegistration.scope,
        installing: swRegistration.installing ? true : false,
        waiting: swRegistration.waiting ? true : false,
        active: swRegistration.active ? true : false,
        updatePending: !!swRegistration.waiting
    };
};



function showUpdateUI() {
    const sidebarUpdate = document.getElementById('sidebar-update');
    if (sidebarUpdate) sidebarUpdate.style.display = 'flex';
    if (isMobile()) {
        showToast('tap to update ↻', {
            id: 'sw-update',
            persistent: true,
            clickable: true,
            onClick: () => activateUpdate()
        });
    }
}

function hideUpdateUI() {
    const sidebarUpdate = document.getElementById('sidebar-update');
    if (sidebarUpdate) sidebarUpdate.style.display = 'none';
}

async function checkForUpdate() {
    if (!swRegistration) {
        console.log('[SW] No active service worker registration found');
        return;
    }
    console.log('[SW] Checking for service worker updates...');
    try {
        await swRegistration.update();
        if (swRegistration.waiting) {
            console.log('[SW] Update found and is waiting. Showing update UI.');
            showUpdateUI();
        } else {
            console.log('[SW] No updates found. Already running the latest version.');
            showToast('No updates available');
        }
    } catch (e) {
        console.error('[SW] Manual update check failed:', e);
    }
}

if ('serviceWorker' in navigator) {
    if (window.Capacitor && window.Capacitor.getPlatform() === 'ios') {
        navigator.serviceWorker.getRegistrations().then(regs => {
            for (let reg of regs) {
                reg.unregister();
                console.log('[SW] Unregistered active service worker for Capacitor');
            }
        });
    } else {
        setTimeout(() => {
            navigator.serviceWorker.register('/sw.js').then(reg => {
                swRegistration = reg;
                console.log('[SW] Registered, scope:', reg.scope);
                console.log('[SW] Status:', window.getSWStatus());
                const checkUpdate = () => {
                    if (document.visibilityState === 'visible') {
                        console.log('[SW] Checking for updates...');
                        reg.update().catch(() => { });
                    }
                };
                document.addEventListener('visibilitychange', checkUpdate);
                setTimeout(checkUpdate, 10000);
                reg.addEventListener('updatefound', () => {
                    const newWorker = reg.installing;
                    console.log('[SW] Update found, installing...');
                    newWorker.addEventListener('statechange', () => {
                        console.log('[SW] Worker state:', newWorker.state);
                        if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                            console.log('[SW] Update ready — showing UI');
                            showUpdateUI();
                        }
                    });
                });
                if (reg.waiting && navigator.serviceWorker.controller) { console.log('[SW] Update was already waiting'); showUpdateUI(); }
            }).catch(err => console.error('[SW] Registration failed:', err));
            let hadController = !!navigator.serviceWorker.controller;
            navigator.serviceWorker.addEventListener('controllerchange', () => {
                if (!hadController) {
                    hadController = true;
                    return;
                }
                console.log('[SW] New controller, reloading...');
                window.location.reload();
            });
        }, 2000);
    }
}

window.nextTrack = nextTrack;
window.showThemeMenu = showThemeMenu;
window.toggleThemeMenu = toggleThemeMenu;
window.prevTrack = prevTrack;
window.openArtistDetail = openArtistDetail;
window.openAlbumDetail = openAlbumDetail;
window.removeFromQueue = removeFromQueue;
window.checkForUpdate = checkForUpdate;

window.applyFilter = applyFilter;
Object.defineProperty(window, 'audio', {
    get: function () { return audio; }
});

window.playQueueIndex = function (idx) {
    if (idx < 0 || idx >= queue.length) return;
    qIdx = idx;
    play(queue[qIdx], qIdx);
    updateActive();
    renderQueue();
};

window.moveQueueItem = function (from, to) {
    if (from === to) return;
    const item = queue.splice(from, 1)[0];
    queue.splice(to, 0, item);
    if (qIdx === from) qIdx = to;
    else if (qIdx > from && qIdx <= to) qIdx--;
    else if (qIdx < from && qIdx >= to) qIdx++;
    saveQueueState();
    if (queueOpen) renderQueue();
    schedulePreloadNext();
};

function notifyNativePlaybackState() {
    const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
    if (plugin && typeof plugin.setPlaybackState === 'function') {
        syncStarredStateNatively();
    }
}

window.toggleShuffle = function () {
    if (btnShuffle) btnShuffle.onclick();
    notifyNativePlaybackState();
};

window.toggleRepeat = function () {
    if (btnRepeat) btnRepeat.onclick();
    notifyNativePlaybackState();
};

function notifyNativeDetailView(isActive, title, type = '') {
    const plugin = window.Capacitor?.Plugins?.AudioPlayerPlugin;
    if (plugin && typeof plugin.updateDetailView === 'function') {
        plugin.updateDetailView({ isActive: !!isActive, title: title || '', type: type || '' });
    }
}

window.navigateBack = function () {
    if (currentDetailView) {
        closeDetailView();
    } else if (currentPlaylist) {
        closePlaylistDetail();
    }
};

window.playNativeTrackList = function (trackId, queueIds, shuffled) {
    if (!trackId) return;
    const list = (Array.isArray(queueIds) ? queueIds : [])
        .map(id => trackMap.get(id))
        .filter(Boolean);
    const target = trackMap.get(trackId) || list[0];
    if (!target) return;
    let playList = list.length ? list : [target];
    if (shuffled && playList.length > 1) {
        const rest = playList.filter(x => x.id !== target.id);
        for (let i = rest.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [rest[i], rest[j]] = [rest[j], rest[i]];
        }
        playList = [target, ...rest];
    }
    const prevShuffle = shuffle;
    if (shuffled) shuffle = false;
    playTrack(target, playList);
    if (shuffled) shuffle = prevShuffle;
};

window.playNativePreviewList = function (rawTracks, startId) {
    if (!Array.isArray(rawTracks) || !rawTracks.length) return;
    const target = rawTracks.find(t => t.id === startId) || rawTracks[0];
    if (!target) return;
    playTrack(target, rawTracks);
};

window.queueNativeTrack = function (trackId) {
    const t = trackMap.get(trackId);
    if (!t) return;
    const insertAt = (qIdx >= 0 && qIdx < queue.length) ? qIdx + 1 : queue.length;
    queue.splice(insertAt, 0, tagTrackForParty(t));
    saveQueueState();
    renderQueue();
    schedulePreloadNext();
    if (typeof showToast === 'function') showToast(`Added "${t.title}" to play next`);
};

window.openSmartPlaylistById = function (playlistId) {
    const pl = playlists.find(p => p.id === playlistId) || SMART_PLAYLISTS.find(p => p.id === playlistId);
    if (pl) openPlaylistDetail(pl);
};

window.refreshPlaylistsFromNative = function () {
    loadPlaylists();
};

// ============================================================
// Listening Party (Cloudflare Durable Object WebSocket Sync)
// ============================================================
const jamParty = (() => {
    const STORAGE_NAME_KEY = 'jam_party_name';

    const modalEl = document.getElementById('modal-party');
    const closeBtn = document.getElementById('party-modal-close');
    const sidebarPartyItem = document.getElementById('sidebar-party-item');
    const sidebarPartyBadge = document.getElementById('sidebar-party-badge');
    const mobilePartyBtn = document.getElementById('mobile-party-btn');
    const mobilePartyDot = document.getElementById('mobile-party-dot');

    const setupView = document.getElementById('party-setup-view');
    const activeView = document.getElementById('party-active-view');
    const statusBadge = document.getElementById('party-status-badge');
    const nameInput = document.getElementById('party-name-input');
    const createBtn = document.getElementById('party-create-btn');
    const codeInput = document.getElementById('party-code-input');
    const joinBtn = document.getElementById('party-join-btn');
    const errorEl = document.getElementById('party-error-msg');

    const codeDisplay = document.getElementById('party-code-display');
    const copyLinkBtn = document.getElementById('party-copy-link-btn');
    const codeTextEl = document.getElementById('party-code-text');
    const memberCountEl = document.getElementById('party-member-count');
    const membersListEl = document.getElementById('party-members-list');
    const syncBtn = document.getElementById('party-sync-btn');
    const leaveBtn = document.getElementById('party-leave-btn');

    let ws = null;
    let roomId = '';
    let peerId = '';
    let displayName = localStorage.getItem(STORAGE_NAME_KEY) || '';
    let connected = false;
    let manualLeave = false;
    let seedOnConnect = false;
    let hasAnnouncedJoin = false;
    let isReconnecting = false;
    let reconnectAttempt = 0;
    let reconnectTimer = null;
    let disconnectBadgeTimer = null;
    let pingTimer = null;
    let driftTimer = null;
    let queueBroadcastTimer = null;
    let lastScrubSentAt = 0;
    let pendingScrubPos = null;
    let scrubThrottleTimer = null;
    let remoteScrubUntil = 0;
    let clockOffsetMs = 0;
    let bestRttMs = Infinity;
    let lastRttMs = null;
    let members = [];
    let roomState = null;
    let stateVersion = 0;
    let copyCodeFeedbackTimer = null;
    let isApplyingRemote = false;

    function getCleanName() {
        const raw = (nameInput ? nameInput.value : displayName) || displayName || '';
        const clean = raw.trim().replace(/\s+/g, ' ').slice(0, 28);
        return clean || 'Listener';
    }

    function saveName(val) {
        displayName = (val || '').trim().replace(/\s+/g, ' ').slice(0, 28);
        if (displayName) localStorage.setItem(STORAGE_NAME_KEY, displayName);
    }

    function setError(msg) {
        if (!errorEl) return;
        if (!msg) {
            errorEl.style.display = 'none';
            errorEl.textContent = '';
        } else {
            errorEl.style.display = 'block';
            errorEl.textContent = msg;
        }
    }

    function serializeQueueForParty() {
        return (queue || []).slice(0, 500).map(t => {
            if (!t) return null;
            const out = {
                id: String(t.id),
                title: t.title || 'Unknown',
                artist: t.artist || '',
                album: t.album || '',
                duration: Number(t.duration) || 0
            };
            if (t.suffix) out.suffix = t.suffix;
            if (t.coverUrl) out.coverUrl = t.coverUrl;
            if (t.streamUrl) out.streamUrl = t.streamUrl;
            if (t.addedBy) out.addedBy = t.addedBy;
            return out;
        }).filter(Boolean);
    }

    function hydrateQueueFromParty(rawQueue) {
        if (!Array.isArray(rawQueue)) return [];
        return rawQueue.map(pt => {
            if (!pt || !pt.id) return null;
            const local = trackMap.get(pt.id);
            if (local) {
                return { ...local, addedBy: pt.addedBy || '' };
            }
            const fallback = {
                id: pt.id,
                title: pt.title || 'Unknown',
                artist: pt.artist || '',
                album: pt.album || '',
                duration: Number(pt.duration) || 0,
                suffix: pt.suffix || 'flac',
                coverUrl: pt.coverUrl || '',
                streamUrl: pt.streamUrl || '',
                addedBy: pt.addedBy || ''
            };
            trackMap.set(fallback.id, fallback);
            return fallback;
        }).filter(Boolean);
    }

    function computeExpectedPosition(st) {
        if (!st) return 0;
        let pos = Number(st.position) || 0;
        if (st.isPlaying) {
            const serverNow = Date.now() + clockOffsetMs;
            const elapsed = Math.max(0, (serverNow - (st.updatedAt || serverNow)) / 1000);
            pos += elapsed;
        }
        const active = st.qIdx >= 0 && st.queue && st.queue[st.qIdx] ? st.queue[st.qIdx] : null;
        const dur = (audio && isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (active?.duration || 0);
        if (dur > 0) pos = Math.min(pos, Math.max(0, dur - 0.1));
        return Math.max(0, pos);
    }

    function sendRaw(payload) {
        if (!ws || ws.readyState !== WebSocket.OPEN) return false;
        try {
            ws.send(JSON.stringify(payload));
            return true;
        } catch (_) {
            return false;
        }
    }

    function sendClockBurst() {
        bestRttMs = Infinity;
        for (let i = 0; i < 3; i++) {
            setTimeout(() => {
                sendRaw({ type: 'ping', clientTime: Date.now() });
            }, i * 150);
        }
    }

    function hideScrubPill() {
        remoteScrubUntil = 0;
    }

    function showRemoteScrubPreview(name, position) {
        remoteScrubUntil = Date.now() + 900;
        const d = (audio && isFinite(audio.duration) && audio.duration > 0) ? audio.duration : getRealDuration();
        if (d > 0) {
            const pct = Math.max(0, Math.min(100, (position / d) * 100));
            if (progress) progress.value = pct;
            if (expProgress) expProgress.value = pct;
            if (vertProgress) vertProgress.value = pct;
        }
        if (timeCur) timeCur.textContent = fmt(position);
        if (expTimeCur) expTimeCur.textContent = fmt(position);
        if (vertTimeCur) vertTimeCur.textContent = fmt(position);
    }

    function renderUI() {
        const inRoom = !!roomId;
        if (setupView) setupView.style.display = inRoom ? 'none' : 'flex';
        if (activeView) activeView.style.display = inRoom ? 'flex' : 'none';
        if (statusBadge) {
            statusBadge.style.display = inRoom ? 'inline-flex' : 'none';
            statusBadge.textContent = connected ? 'LIVE' : 'SYNCING';
            statusBadge.classList.toggle('reconnecting', inRoom && !connected);
        }
        if (codeTextEl) codeTextEl.textContent = roomId || '------';
        else if (codeDisplay) codeDisplay.textContent = roomId || '------';
        if (memberCountEl) memberCountEl.textContent = String(members.length);
        if (membersListEl) {
            membersListEl.innerHTML = '';
            members.forEach(m => {
                const row = document.createElement('div');
                row.className = 'party-member-row';
                const isMe = m.id === peerId;
                row.innerHTML = `
                    <div class="party-member-left">
                        <span class="party-member-dot"></span>
                        <span class="party-member-name">${escHtml(m.name || 'Listener')}${isMe ? ' (You)' : ''}</span>
                    </div>
                    <span class="party-member-tag">${m.platform === 'ios' ? 'iOS' : 'Web'}</span>
                `;
                membersListEl.appendChild(row);
            });
        }

        if (sidebarPartyBadge) {
            if (inRoom) {
                sidebarPartyBadge.style.display = 'inline-flex';
                sidebarPartyBadge.textContent = connected ? 'Live' : 'Syncing';
                sidebarPartyBadge.classList.toggle('reconnecting', !connected);
            } else {
                sidebarPartyBadge.style.display = 'none';
                sidebarPartyBadge.textContent = '';
                sidebarPartyBadge.classList.remove('reconnecting');
            }
        }
        if (mobilePartyBtn) mobilePartyBtn.classList.toggle('party-active', inRoom);
        if (mobilePartyDot) mobilePartyDot.style.display = inRoom ? 'block' : 'none';
    }

    function attemptPlayWithAutoplayFallback() {
        if (!audio) return;
        const p = audio.play();
        if (p && typeof p.catch === 'function') {
            p.catch(err => {
                if (err && err.name === 'AbortError') return;
                if (err && err.name === 'NotAllowedError') {
                    showToast('Tap to sync party audio', {
                        id: 'party-autoplay',
                        persistent: true,
                        clickable: true,
                        onClick: () => {
                            if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => { });
                            forceResync();
                        }
                    });
                }
            });
        }
    }

    function seekAudioCleanly(targetPos) {
        if (!audio) return;
        const safePos = Math.max(0, Number(targetPos) || 0);
        try { audio.playbackRate = 1; } catch (_) { }
        if (audio.readyState >= 1) {
            try { audio.currentTime = safePos; } catch (_) { }
            const d = getRealDuration();
            if (d > 0) {
                const pct = Math.max(0, Math.min(100, (safePos / d) * 100));
                if (progress) progress.value = pct;
                if (expProgress) expProgress.value = pct;
                if (vertProgress) vertProgress.value = pct;
            }
            if (timeCur) timeCur.textContent = fmt(safePos);
            if (expTimeCur) expTimeCur.textContent = fmt(safePos);
            if (vertTimeCur) vertTimeCur.textContent = fmt(safePos);
            updateSyncedLyricsState(true, safePos);
            syncAmLyricsTime(safePos);
        } else {
            const onReady = () => {
                if (!connected || !roomState) return;
                const livePos = computeExpectedPosition(roomState);
                try { audio.currentTime = livePos; } catch (_) { }
                updateSyncedLyricsState(true, livePos);
                syncAmLyricsTime(livePos);
                if (roomState.isPlaying && audio.paused) {
                    attemptPlayWithAutoplayFallback();
                } else if (!roomState.isPlaying && !audio.paused) {
                    audio.pause();
                }
            };
            audio.addEventListener('loadedmetadata', onReady, { once: true });
        }
    }

    function applyRemoteState(st, meta = {}) {
        if (!st) return;
        roomState = st;
        stateVersion = st.version || stateVersion;
        hideScrubPill();

        if (meta.originPeerId && meta.originPeerId === peerId && meta.reason !== 'track_ended' && meta.reason !== 'sync_existing') {
            return;
        }

        isApplyingRemote = true;
        try {
            if (st.repeatMode && st.repeatMode !== repeatMode) {
                repeatMode = st.repeatMode;
                applyRepeat();
            }

            const prevTrackId = (qIdx >= 0 && queue[qIdx]) ? String(queue[qIdx].id) : '';
            const nextQueue = hydrateQueueFromParty(st.queue || []);
            const nextIdx = nextQueue.length ? Math.max(0, Math.min(st.qIdx ?? 0, nextQueue.length - 1)) : -1;

            queue = nextQueue;
            qIdx = nextIdx;

            if (!queue.length || qIdx < 0) {
                if (audio) {
                    try { audio.playbackRate = 1; } catch (_) { }
                    audio.pause();
                    audio.src = '';
                }
                if (player) player.classList.add('hidden');
                updateDesktopPlayerVisibility();
                updateActive();
                renderQueue(true);
                _saveQueueStateLocal();
                return;
            }

            const targetTrack = queue[qIdx];
            const targetPos = computeExpectedPosition(st);
            const trackChanged = String(targetTrack.id) !== prevTrackId || !audio?.src;

            if (trackChanged) {
                if (st.isPlaying) {
                    play(targetTrack, qIdx);
                    if (targetPos > 0.35) {
                        seekAudioCleanly(targetPos);
                    }
                } else {
                    _activelyPlayingTrackId = targetTrack.id;
                    applyAudioDSP(targetTrack);
                    setAudioMetadata(targetTrack);
                    const streamUrl = targetTrack.streamUrl || Navidrome.getStreamUrl(targetTrack.id);
                    if (audio && streamUrl) {
                        audio.pause();
                        audio.src = streamUrl;
                        audio.load();
                    }
                    if (player) { player.classList.remove('hidden'); updatePlayerHeight(); }
                    updateDesktopPlayerVisibility();
                    updatePlayerMetadata(targetTrack);
                    updateHeartUI(targetTrack.starred);
                    const pt = document.getElementById('player-thumb');
                    if (pt) { pt.src = FALLBACK; loadCover(targetTrack.id, pt); }
                    document.title = (targetTrack.title || '?') + ' \u00B7 ' + (targetTrack.artist || '?');
                    loadLyrics(targetTrack);
                    updateExpandedNowPlaying(targetTrack);
                    updateAdaptiveBackground();
                    updateActive();
                    renderQueue(true);
                    seekAudioCleanly(targetPos);
                }
            } else {
                updateActive();
                renderQueue(true);
                if (audio) {
                    const drift = Math.abs(targetPos - (audio.currentTime || 0));
                    if (meta.reason === 'seek' || drift > 0.45) {
                        seekAudioCleanly(targetPos);
                    }
                    if (st.isPlaying) {
                        if (audio.paused) attemptPlayWithAutoplayFallback();
                    } else {
                        try { audio.playbackRate = 1; } catch (_) { }
                        if (!audio.paused) audio.pause();
                    }
                }
            }
            _saveQueueStateLocal();
        } finally {
            isApplyingRemote = false;
        }
    }

    function runDriftCheck() {
        if (!connected || !roomState || !roomState.isPlaying || !audio) return;
        if (seeking || Date.now() < remoteScrubUntil || _trackTransition) return;
        if (audio.paused || audio.readyState < 2) return;
        const expected = computeExpectedPosition(roomState);
        const drift = expected - (audio.currentTime || 0);
        const absDrift = Math.abs(drift);
        if (absDrift < 0.08) {
            if (audio.playbackRate !== 1) audio.playbackRate = 1;
        } else if (absDrift <= 0.50) {
            audio.playbackRate = drift > 0 ? 1.04 : 0.96;
        } else {
            seekAudioCleanly(expected);
        }
    }

    function forceResync() {
        if (!connected || !roomState) return;
        sendClockBurst();
        applyRemoteState(roomState, { originPeerId: 'server', reason: 'seek' });
        showToast('Synced with party');
    }

    function clearTimers() {
        clearTimeout(reconnectTimer);
        clearTimeout(disconnectBadgeTimer);
        clearInterval(pingTimer);
        clearInterval(driftTimer);
        clearTimeout(queueBroadcastTimer);
        clearTimeout(scrubThrottleTimer);
        reconnectTimer = null;
        disconnectBadgeTimer = null;
        pingTimer = null;
        driftTimer = null;
        queueBroadcastTimer = null;
        scrubThrottleTimer = null;
    }

    function connect(targetRoomId, shouldSeed = false, reconnect = false) {
        const cleanCode = String(targetRoomId || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
        if (cleanCode.length < 4) {
            setError('Enter a valid room code (at least 4 characters).');
            return;
        }
        setError('');
        saveName(getCleanName());
        if (ws) {
            manualLeave = true;
            try { ws.close(1000, 'Switching room'); } catch (_) { }
            ws = null;
        }
        clearTimers();

        if (!reconnect || roomId !== cleanCode) {
            hasAnnouncedJoin = false;
        }
        isReconnecting = !!reconnect;
        roomId = cleanCode;
        manualLeave = false;
        seedOnConnect = shouldSeed;
        connected = false;
        renderUI();

        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const qs = new URLSearchParams({
            name: getCleanName(),
            platform: 'web',
            token: token || ''
        });
        if (reconnect) qs.set('reconnect', '1');
        const wsUrl = `${proto}//${location.host}/api/party/${encodeURIComponent(roomId)}?${qs.toString()}`;

        try {
            ws = new WebSocket(wsUrl);
        } catch (err) {
            setError('Could not connect to Listening Party.');
            roomId = '';
            renderUI();
            return;
        }

        ws.onopen = () => {
            clearTimeout(disconnectBadgeTimer);
            disconnectBadgeTimer = null;
            connected = true;
            isReconnecting = false;
            reconnectAttempt = 0;
            setError('');
            sendClockBurst();
            clearInterval(pingTimer);
            pingTimer = setInterval(() => {
                sendRaw({ type: 'ping', clientTime: Date.now() });
            }, 25000);
            clearInterval(driftTimer);
            driftTimer = setInterval(runDriftCheck, 1200);
            renderUI();
        };

        ws.onmessage = (evt) => {
            let msg;
            try { msg = JSON.parse(evt.data); } catch (_) { return; }
            if (!msg || !msg.type) return;

            if (msg.type === 'pong') {
                const now = Date.now();
                const rtt = Math.max(0, now - (msg.clientTime || now));
                lastRttMs = rtt;
                const sampleOffset = (msg.serverTime || now) - (msg.clientTime + rtt / 2);
                if (rtt <= bestRttMs || bestRttMs === Infinity) {
                    bestRttMs = rtt;
                    clockOffsetMs = sampleOffset;
                } else {
                    clockOffsetMs = clockOffsetMs * 0.8 + sampleOffset * 0.2;
                }
                renderUI();
                return;
            }

            if (msg.type === 'welcome') {
                peerId = msg.peerId || '';
                members = Array.isArray(msg.members) ? msg.members : [];
                roomState = msg.state || null;
                stateVersion = roomState?.version || 0;
                if (msg.serverTime) {
                    clockOffsetMs = msg.serverTime - Date.now();
                }
                renderUI();

                if (seedOnConnect && (!roomState || !roomState.queue || roomState.queue.length === 0) && queue.length > 0) {
                    seedOnConnect = false;
                    sendRaw({
                        type: 'sync_state',
                        seedIfEmpty: true,
                        queue: serializeQueueForParty(),
                        qIdx,
                        isPlaying: !!(audio && !audio.paused),
                        position: audio ? (audio.currentTime || 0) : 0,
                        repeatMode,
                        reason: 'seed'
                    });
                } else {
                    seedOnConnect = false;
                    if (roomState && roomState.queue && roomState.queue.length > 0) {
                        applyRemoteState(roomState, { originPeerId: 'server', reason: 'welcome' });
                    }
                }
                if (!hasAnnouncedJoin) {
                    hasAnnouncedJoin = true;
                    showToast(`Joined party ${roomId}`);
                }
                return;
            }

            if (msg.type === 'members') {
                members = Array.isArray(msg.members) ? msg.members : members;
                renderUI();
                if (msg.peerId && msg.peerId !== peerId) {
                    if (msg.event === 'join') showToast(`${msg.peerName || 'Listener'} joined the party`);
                    else if (msg.event === 'leave') showToast(`${msg.peerName || 'Listener'} left the party`);
                }
                return;
            }

            if (msg.type === 'scrub_preview') {
                if (msg.peerId !== peerId) {
                    showRemoteScrubPreview(msg.name, msg.position);
                }
                return;
            }

            if (msg.type === 'state') {
                if (Array.isArray(msg.members)) members = msg.members;
                renderUI();
                applyRemoteState(msg.state, {
                    originPeerId: msg.originPeerId,
                    reason: msg.reason,
                    actorName: msg.actorName
                });
            }
        };

        ws.onclose = (ev) => {
            const wasConnected = connected;
            connected = false;
            clearInterval(pingTimer);
            clearInterval(driftTimer);
            if (audio) {
                try { audio.playbackRate = 1; } catch (_) { }
            }
            if (manualLeave || !roomId) {
                renderUI();
                return;
            }
            console.warn(`[Party] WS closed (code ${ev?.code || 0}, reason "${ev?.reason || ''}", wasClean ${!!ev?.wasClean})`);
            if (!wasConnected && reconnectAttempt === 0) {
                const probeRoom = roomId;
                fetch(`/api/party/${encodeURIComponent(probeRoom)}`, { headers: hdrs() })
                    .then(async (res) => {
                        const body = await res.text().catch(() => '');
                        console.warn(`[Party] HTTP probe ${res.status}:`, body);
                    })
                    .catch((err) => console.warn('[Party] Probe failed:', err));
            }
            clearTimeout(disconnectBadgeTimer);
            if (wasConnected) {
                disconnectBadgeTimer = setTimeout(() => {
                    if (!connected && roomId) renderUI();
                }, 1500);
            } else {
                renderUI();
            }
            const delay = Math.min(8000, 1000 * Math.pow(2, reconnectAttempt++));
            reconnectTimer = setTimeout(() => {
                if (!manualLeave && roomId) connect(roomId, false, true);
            }, delay);
        };

        ws.onerror = () => {
            if (!connected && reconnectAttempt === 0) {
                setError('Could not connect. Make sure the jam-party worker is deployed.');
            }
        };
    }

    async function createRoom() {
        setError('');
        saveName(getCleanName());
        if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => { });
        if (createBtn) createBtn.disabled = true;
        try {
            const res = await fetch('/api/party/create', {
                method: 'POST',
                headers: hdrs()
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            if (!data.roomId) throw new Error('Missing roomId');
            connect(data.roomId, true);
        } catch (err) {
            console.error('[Party] Create room failed:', err);
            setError('Failed to create room. Check that the party worker is deployed.');
        } finally {
            if (createBtn) createBtn.disabled = false;
        }
    }

    function leaveRoom() {
        manualLeave = true;
        clearTimers();
        hideScrubPill();
        if (ws) {
            try { ws.close(1000, 'Left party'); } catch (_) { }
            ws = null;
        }
        if (audio) {
            try { audio.playbackRate = 1; } catch (_) { }
        }
        const prevCode = roomId;
        roomId = '';
        peerId = '';
        connected = false;
        hasAnnouncedJoin = false;
        isReconnecting = false;
        members = [];
        roomState = null;
        stateVersion = 0;
        if (Array.isArray(queue) && queue.length) {
            queue = queue.map(t => {
                if (t && t.addedBy) {
                    const copy = { ...t };
                    delete copy.addedBy;
                    return copy;
                }
                return t;
            });
            renderQueue(true);
            renderVertQueue(true);
            if (desktopExpandedQueueOpen) renderExpDesktopQueue(true);
        }
        renderUI();
        if (prevCode) showToast('You left the party');
    }

    function openModal(prefillCode = '') {
        hideSettingsMenu();
        hideThemeMenu();
        setError('');
        if (nameInput && !nameInput.value) {
            nameInput.value = displayName || '';
        }
        if (codeInput && prefillCode) {
            codeInput.value = prefillCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
        }
        renderUI();
        openSpringModal(modalEl, { focusEl: roomId ? null : (prefillCode ? joinBtn : nameInput) });
    }

    function closeModal() {
        if (modalEl) closeSpringModal(modalEl);
    }

    if (sidebarPartyItem) {
        sidebarPartyItem.onclick = () => {
            triggerHaptic('IMPACT_LIGHT');
            openModal();
        };
    }
    if (mobilePartyBtn) {
        mobilePartyBtn.onclick = () => {
            triggerHaptic('IMPACT_LIGHT');
            openModal();
        };
    }
    if (closeBtn) closeBtn.onclick = closeModal;
    if (createBtn) createBtn.onclick = createRoom;
    if (joinBtn) {
        joinBtn.onclick = () => {
            if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => { });
            connect(codeInput ? codeInput.value : '', false);
        };
    }
    if (codeInput) {
        codeInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && joinBtn) joinBtn.click();
        });
    }
    if (codeDisplay) {
        codeDisplay.onclick = async () => {
            if (!roomId) return;
            try {
                await navigator.clipboard.writeText(roomId);
                codeDisplay.classList.add('copied');
                clearTimeout(copyCodeFeedbackTimer);
                copyCodeFeedbackTimer = setTimeout(() => {
                    codeDisplay.classList.remove('copied');
                }, 1500);
                showToast(`Copied room code ${roomId}`);
            } catch (_) {
                showToast(`Room code: ${roomId}`);
            }
        };
    }
    if (copyLinkBtn) {
        copyLinkBtn.onclick = async () => {
            if (!roomId) return;
            const link = `${location.origin}${location.pathname}?party=${encodeURIComponent(roomId)}`;
            try {
                await navigator.clipboard.writeText(link);
                showToast('Copied party invite link');
            } catch (_) {
                showToast(`Room code: ${roomId}`);
            }
        };
    }
    if (syncBtn) syncBtn.onclick = forceResync;
    if (leaveBtn) leaveBtn.onclick = () => { leaveRoom(); closeModal(); };

    return {
        get isApplyingRemote() { return isApplyingRemote; },
        get displayName() { return getCleanName(); },
        isConnected() { return connected && !!ws && ws.readyState === WebSocket.OPEN; },
        isRemoteScrubbing() { return Date.now() < remoteScrubUntil; },
        openModal,
        sendState(reason = 'sync_state', overrides = {}) {
            if (!this.isConnected() || isApplyingRemote) return;
            clearTimeout(queueBroadcastTimer);
            queueBroadcastTimer = null;
            sendRaw({
                type: 'sync_state',
                queue: serializeQueueForParty(),
                qIdx,
                isPlaying: overrides.isPlaying !== undefined ? overrides.isPlaying : !!(audio && !audio.paused),
                position: overrides.position !== undefined ? overrides.position : (audio ? (audio.currentTime || 0) : 0),
                repeatMode,
                reason
            });
        },
        scheduleQueueBroadcast(reason = 'queue_update') {
            if (!this.isConnected() || isApplyingRemote) return;
            clearTimeout(queueBroadcastTimer);
            queueBroadcastTimer = setTimeout(() => {
                queueBroadcastTimer = null;
                if (!this.isConnected() || isApplyingRemote) return;
                sendRaw({
                    type: 'set_queue',
                    queue: serializeQueueForParty(),
                    qIdx,
                    isPlaying: !!(audio && !audio.paused),
                    position: audio ? (audio.currentTime || 0) : 0,
                    reason
                });
            }, 40);
        },
        sendPlay(pos) {
            if (!this.isConnected() || isApplyingRemote) return;
            sendRaw({ type: 'play', position: Number(pos) || 0 });
        },
        sendPause(pos) {
            if (!this.isConnected() || isApplyingRemote) return;
            sendRaw({ type: 'pause', position: Number(pos) || 0 });
        },
        sendSeek(pos, playing) {
            if (!this.isConnected() || isApplyingRemote) return;
            clearTimeout(scrubThrottleTimer);
            scrubThrottleTimer = null;
            pendingScrubPos = null;
            sendRaw({ type: 'seek', position: Number(pos) || 0, isPlaying: !!playing });
        },
        sendScrubPreview(pos) {
            if (!this.isConnected() || isApplyingRemote) return;
            const now = Date.now();
            if (now - lastScrubSentAt >= 90) {
                lastScrubSentAt = now;
                sendRaw({ type: 'scrub_preview', position: Number(pos) || 0 });
            } else {
                pendingScrubPos = pos;
                if (!scrubThrottleTimer) {
                    scrubThrottleTimer = setTimeout(() => {
                        scrubThrottleTimer = null;
                        if (pendingScrubPos !== null && this.isConnected() && !isApplyingRemote) {
                            lastScrubSentAt = Date.now();
                            sendRaw({ type: 'scrub_preview', position: Number(pendingScrubPos) || 0 });
                            pendingScrubPos = null;
                        }
                    }, 95);
                }
            }
        },
        sendTrackEnded() {
            if (!this.isConnected() || isApplyingRemote) return;
            sendRaw({ type: 'track_ended', expectedVersion: stateVersion });
        },
        checkInviteFromUrl() {
            try {
                const url = new URL(window.location.href);
                const code = (url.searchParams.get('party') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
                if (code.length >= 4) {
                    url.searchParams.delete('party');
                    history.replaceState(null, '', url.pathname + url.search + url.hash);
                    openModal(code);
                }
            } catch (_) { }
        }
    };
})();

(async () => { const ok = await checkAuth(); if (ok) init() })();