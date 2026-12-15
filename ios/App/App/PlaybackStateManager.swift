import SwiftUI
import UIKit
import Capacitor
import Combine
import WebKit
import Observation

typealias KeyPath<Root, Value> = Swift.KeyPath<Root, Value>


struct JamTheme: Identifiable, Hashable {
    let id: String
    let name: String
    let bg: Color
    let surface: Color
    let accent: Color
    let muted: Color
    let isLight: Bool

    static let all: [JamTheme] = [
        JamTheme(
            id: "default",
            name: "Aurion",
            bg: Color(red: 13/255, green: 13/255, blue: 15/255),
            surface: Color(red: 22/255, green: 22/255, blue: 26/255),
            accent: Color(red: 200/255, green: 168/255, blue: 107/255),
            muted: Color(red: 122/255, green: 122/255, blue: 142/255),
            isLight: false
        ),
        JamTheme(
            id: "ember-theme",
            name: "Ember",
            bg: Color(red: 14/255, green: 12/255, blue: 11/255),
            surface: Color(red: 24/255, green: 20/255, blue: 18/255),
            accent: Color(red: 232/255, green: 112/255, blue: 42/255),
            muted: Color(red: 138/255, green: 112/255, blue: 96/255),
            isLight: false
        ),
        JamTheme(
            id: "glacier-theme",
            name: "Glacier",
            bg: Color(red: 10/255, green: 14/255, blue: 16/255),
            surface: Color(red: 17/255, green: 25/255, blue: 32/255),
            accent: Color(red: 77/255, green: 184/255, blue: 204/255),
            muted: Color(red: 96/255, green: 120/255, blue: 136/255),
            isLight: false
        ),
        JamTheme(
            id: "void-theme",
            name: "Void",
            bg: Color(red: 8/255, green: 12/255, blue: 9/255),
            surface: Color(red: 16/255, green: 26/255, blue: 17/255),
            accent: Color(red: 61/255, green: 220/255, blue: 116/255),
            muted: Color(red: 80/255, green: 112/255, blue: 96/255),
            isLight: false
        ),
        JamTheme(
            id: "blind-theme",
            name: "Blind",
            bg: Color(red: 13/255, green: 13/255, blue: 15/255),
            surface: Color(red: 24/255, green: 24/255, blue: 28/255),
            accent: Color(red: 248/255, green: 249/255, blue: 250/255).opacity(0.82),
            muted: Color(red: 95/255, green: 99/255, blue: 104/255),
            isLight: false
        ),
        JamTheme(
            id: "rosecore-theme",
            name: "Rosecore",
            bg: Color(red: 13/255, green: 10/255, blue: 11/255),
            surface: Color(red: 26/255, green: 16/255, blue: 18/255),
            accent: Color(red: 196/255, green: 60/255, blue: 92/255),
            muted: Color(red: 138/255, green: 80/255, blue: 96/255),
            isLight: false
        ),
        JamTheme(
            id: "abyss-theme",
            name: "Abyss",
            bg: Color(red: 9/255, green: 9/255, blue: 15/255),
            surface: Color(red: 16/255, green: 16/255, blue: 30/255),
            accent: Color(red: 99/255, green: 102/255, blue: 241/255),
            muted: Color(red: 96/255, green: 96/255, blue: 128/255),
            isLight: false
        ),
        JamTheme(
            id: "aurielle-theme",
            name: "Aurielle",
            bg: Color(red: 248/255, green: 249/255, blue: 250/255),
            surface: Color.white,
            accent: Color(red: 200/255, green: 168/255, blue: 107/255),
            muted: Color(red: 95/255, green: 99/255, blue: 104/255),
            isLight: true
        ),
    ]

    static func named(_ id: String) -> JamTheme {
        all.first(where: { $0.id == id }) ?? all[0]
    }
}

@Observable
@MainActor
final class PlaybackStateManager {
    static let shared = PlaybackStateManager()

    var isPlaying: Bool = false
    var currentTime: Double = 0
    var duration: Double = 0
    var title: String = ""
    var artist: String = ""
    var album: String = ""
    var coverUrl: String = ""
    var canvasUrl: String = ""
    var canvasDisabled: Bool = false
    var shuffle: Bool = false
    var repeatMode: String = "off"  // "off", "all", "one"
    var starred: Bool = false
    var isPreview: Bool = false

    func toggleShuffle() {
        evaluateJS("if(typeof window.toggleShuffle==='function')window.toggleShuffle()")
    }

    func cycleRepeat() {
        evaluateJS("if(typeof window.toggleRepeat==='function')window.toggleRepeat()")
    }

    func toggleStar() {
        evaluateJS("if(typeof window.toggleStarCurrent==='function')window.toggleStarCurrent()")
    }

    func toggleCanvas() {
        evaluateJS("if(typeof document !== 'undefined' && document.getElementById('exp-adaptive-btn')){document.getElementById('exp-adaptive-btn').click();}")
    }

    var currentTheme: String = UserDefaults.standard.string(forKey: "jam_native_theme") ?? "default" {
        didSet {
            UserDefaults.standard.set(currentTheme, forKey: "jam_native_theme")
        }
    }
    var pendingNativeRoute: JamNativeRoute? = nil

    var activeTheme: JamTheme {
        JamTheme.named(currentTheme)
    }

    var themeAccentColor: Color {
        activeTheme.accent
    }
    var currentQuality: String = "original"
    var isInDetailView: Bool = false
    var detailViewTitle: String = ""
    var detailViewType: String = ""
    var currentLyric: String = ""
    var nextLyric: String = ""
    var fullLyrics: [[String: Any]] = []
    var activeLyricIndex: Int? = nil
    var isFetchingLyrics: Bool = false
    var lyricsFetchFailed: Bool = false

    private func updateActiveLyricIndex(for time: Double) {
        if fullLyrics.isEmpty {
            if activeLyricIndex != nil { activeLyricIndex = nil }
            currentLyric = ""
            nextLyric = ""
            return
        }
        for index in 0..<fullLyrics.count {
            if isActiveLyric(index: index, currentTime: time) {
                if activeLyricIndex != index {
                    activeLyricIndex = index
                    currentLyric = (fullLyrics[index]["text"] as? String) ?? ""
                    if index + 1 < fullLyrics.count {
                        nextLyric = (fullLyrics[index + 1]["text"] as? String) ?? ""
                    } else {
                        nextLyric = ""
                    }
                }
                return
            }
        }
        if activeLyricIndex != nil {
            activeLyricIndex = nil
            currentLyric = ""
            nextLyric = ""
        }
    }

    func updateActiveLyricIndexOnly(_ time: Double) {
        updateActiveLyricIndex(for: time)
    }

    private func isActiveLyric(index: Int, currentTime: Double) -> Bool {
        let currentDict = fullLyrics[index]
        guard let time = currentDict["time"] as? Double else { return false }

        let nextTime: Double
        if index + 1 < fullLyrics.count,
           let nt = fullLyrics[index + 1]["time"] as? Double {
            nextTime = nt
        } else if let end = currentDict["endTime"] as? Double, end > time {
            nextTime = end
        } else {
            nextTime = .infinity
        }

        return currentTime >= time && currentTime < nextTime
    }

    var queue: [[String: Any]] = []
    var queueIndex: Int = -1

    func updateCurrentTime(_ time: Double) {
        self.currentTime = time
        self.updateActiveLyricIndex(for: time)
    }

    func updateFullLyrics(_ lyrics: [[String: Any]]) {
        self.fullLyrics = lyrics
        self.updateActiveLyricIndex(for: self.currentTime)
    }

    @ObservationIgnored weak var webViewController: CAPBridgeViewController?
    @ObservationIgnored weak var audioPlayerPlugin: CAPPlugin?

    var hasSong: Bool {
        !title.isEmpty
    }

    var currentTrackId: String {
        guard queueIndex >= 0 && queueIndex < queue.count else { return "" }
        return (queue[queueIndex]["id"] as? String) ?? ""
    }

    private init() {}

    func switchWebTab(tabName: String) {
        evaluateJS("if(typeof window.onNativeTabSelected==='function'){window.onNativeTabSelected('\(tabName)')}")
    }

    func updateSearchQuery(_ query: String) {
        if let data = try? JSONSerialization.data(withJSONObject: [query]),
           let json = String(data: data, encoding: .utf8) {
            evaluateJS("""
                (function(){
                    var args = \(json);
                    var s=document.getElementById('search');
                    if(s){s.value=args[0];if(typeof applyFilter==='function')applyFilter();}
                })()
            """)
        }
    }

    func clearSearch() {
        evaluateJS("""
            (function(){
                var s=document.getElementById('search');
                if(s){s.value='';if(typeof applyFilter==='function')applyFilter();}
            })()
        """)
    }

    func triggerSort() {
        evaluateJS("if(typeof document !== 'undefined' && document.getElementById('sort-btn')){document.getElementById('sort-btn').click();}")
    }

    func showWebThemeMenu() {
        evaluateJS("if(typeof window.toggleThemeMenu==='function') { window.toggleThemeMenu() } else if(typeof window.showThemeMenu==='function') { window.showThemeMenu() }")
    }

    func setTheme(_ theme: String) {
        let js = """
        (function() {
            var opt = document.querySelector('.theme-option[data-theme="\(theme)"]') || document.querySelector('.sidebar-theme-option[data-theme="\(theme)"]');
            if (opt) {
                opt.click();
            } else {
                if (typeof currentTheme !== 'undefined') currentTheme = '\(theme)';
                localStorage.setItem('music_theme', '\(theme)');
                if (typeof applyTheme === 'function') applyTheme();
            }
        })();
        """
        evaluateJS(js)
        self.currentTheme = theme
    }

    func setQuality(_ quality: String) {
        let js = """
        (function() {
            var opt = document.querySelector('.quality-option[data-quality="\(quality)"]');
            if (opt) {
                opt.click();
            } else {
                if (typeof currentQuality !== 'undefined') currentQuality = '\(quality)';
                localStorage.setItem('jam_bitrate', '\(quality)');
                if (typeof applyQuality === 'function') applyQuality();
            }
        })();
        """
        evaluateJS(js)
        self.currentQuality = quality
    }

    func navigateBack() {
        evaluateJS("if(typeof window.navigateBack==='function')window.navigateBack()")
    }

    func openAlbumDetail() {
        guard !album.isEmpty else { return }
        pendingNativeRoute = .album(JamAlbumRoute(name: album, artist: artist.isEmpty ? nil : artist))
    }

    func openAlbumDetail(named albumName: String, artist: String? = nil) {
        guard !albumName.isEmpty else { return }
        pendingNativeRoute = .album(JamAlbumRoute(name: albumName, artist: artist))
    }

    func openArtistDetail() {
        guard !artist.isEmpty else { return }
        pendingNativeRoute = .artist(JamArtistRoute(name: artist))
    }

    func openArtistDetail(named artistName: String) {
        guard !artistName.isEmpty else { return }
        pendingNativeRoute = .artist(JamArtistRoute(name: artistName))
    }

    func fetchAuthTokenFromWebView() async -> String? {
        guard let webView = webViewController?.webView else { return nil }
        return await withCheckedContinuation { continuation in
            webView.evaluateJavaScript("localStorage.getItem('music_token') || ''") { result, _ in
                let token = (result as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                continuation.resume(returning: (token?.isEmpty == false) ? token : nil)
            }
        }
    }

    func playTrack(id: String, queueIds: [String], shuffled: Bool = false) {
        let payload: [String: Any] = [
            "id": id,
            "queueIds": queueIds,
            "shuffled": shuffled,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        evaluateJS("""
            (function(){
                var p = \(json);
                if(typeof window.playNativeTrackList==='function'){
                    window.playNativeTrackList(p.id, p.queueIds, p.shuffled);
                }
            })()
        """)
    }

    func playPreviewTracks(_ tracks: [JamTrack], startingAt id: String) {
        let dicts: [[String: Any]] = tracks.map { t in
            [
                "id": t.id,
                "title": t.title,
                "artist": t.artist,
                "album": t.album,
                "duration": t.duration,
                "suffix": t.suffix,
                "coverUrl": t.customCoverUrl ?? "",
                "streamUrl": t.streamUrl ?? "",
                "link": t.streamUrl ?? "",
            ]
        }
        let payload: [String: Any] = ["id": id, "tracks": dicts]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        evaluateJS("""
            (function(){
                var p = \(json);
                if(typeof window.playNativePreviewList==='function'){
                    window.playNativePreviewList(p.tracks, p.id);
                }
            })()
        """)
    }

    func addTrackToQueue(id: String) {
        guard let data = try? JSONSerialization.data(withJSONObject: [id]),
              let json = String(data: data, encoding: .utf8) else { return }
        evaluateJS("""
            (function(){
                var args = \(json);
                if(typeof window.queueNativeTrack==='function')window.queueNativeTrack(args[0]);
            })()
        """)
    }

    func openWebSmartPlaylist(id: String) {
        guard let data = try? JSONSerialization.data(withJSONObject: [id]),
              let json = String(data: data, encoding: .utf8) else { return }
        evaluateJS("""
            (function(){
                var args = \(json);
                if(typeof window.openSmartPlaylistById==='function')window.openSmartPlaylistById(args[0]);
            })()
        """)
    }

    func refreshWebPlaylists() {
        evaluateJS("if(typeof window.refreshPlaylistsFromNative==='function')window.refreshPlaylistsFromNative()")
    }

    func fetchRecentlyPlayedIdsFromWebView() async -> [String] {
        guard let webView = webViewController?.webView else { return [] }
        let js = "localStorage.getItem('jam_recently_played') || '[]'"
        return await withCheckedContinuation { continuation in
            webView.evaluateJavaScript(js) { result, _ in
                guard let str = result as? String,
                      let data = str.data(using: .utf8),
                      let ids = try? JSONDecoder().decode([String].self, from: data) else {
                    continuation.resume(returning: [])
                    return
                }
                continuation.resume(returning: ids)
            }
        }
    }

    func fetchSmartMixCoversFromWebView() async -> [String: String] {
        guard let webView = webViewController?.webView else { return [:] }
        let js = """
        (function(){
            var out = {};
            var map = {
                'random': 'smart:random',
                'upbeat': 'smart:genre:upbeat',
                'chill': 'smart:genre:chill',
                'flow': 'smart:genre:flow'
            };
            var cache = {};
            try { cache = JSON.parse(localStorage.getItem('jam_artist_image_cache') || '{}'); } catch(e) {}
            var cards = document.querySelectorAll('#smart-mixes-container .suggested-card[data-mix-id]');
            cards.forEach(function(card){
                var key = card.getAttribute('data-mix-id');
                var plId = map[key];
                if (!plId) return;
                var img = card.querySelector('img.suggested-artist-bg');
                if (!img) return;
                var src = img.getAttribute('src') || '';
                if (src && src.indexOf('http') === 0) {
                    out[plId] = src;
                    return;
                }
                var artist = img.getAttribute('data-artist-name') || '';
                if (artist) {
                    if (cache[artist] && cache[artist].url) {
                        out[plId] = cache[artist].url;
                    } else {
                        out[plId] = 'artist:' + artist;
                    }
                }
            });
            return JSON.stringify(out);
        })()
        """
        return await withCheckedContinuation { continuation in
            webView.evaluateJavaScript(js) { result, _ in
                guard let str = result as? String,
                      let data = str.data(using: .utf8),
                      let dict = try? JSONSerialization.jsonObject(with: data) as? [String: String] else {
                    continuation.resume(returning: [:])
                    return
                }
                continuation.resume(returning: dict)
            }
        }
    }

    @ObservationIgnored private var lastKnownInset: CGFloat = 0

    private var insetJS: String {
        "document.documentElement.style.setProperty('--native-bottom-inset', '\(lastKnownInset)px');"
    }

    func updateMiniPlayerHeight(_ height: CGFloat) {
        guard height != lastKnownInset else { return }
        lastKnownInset = height
        evaluateJS(insetJS)
    }

    func reapplyInset() {
        evaluateJS(insetJS)
    }

    func togglePlayPause() {
        if let plugin = audioPlayerPlugin as? AudioPlayerPlugin {
            plugin.togglePlayPauseNatively()
        } else {
            evaluateJS("if(typeof audio!=='undefined'&&audio){audio.paused?audio.play():audio.pause()}")
        }
    }

    func triggerNext() {
        evaluateJS("if(typeof nextTrack==='function')nextTrack()")
    }

    func triggerPrev() {
        if currentTime > 3.0 {
            currentTime = 0
            performSeek(to: 0)
        } else {
            evaluateJS("if(typeof prevTrack==='function')prevTrack(true)")
        }
    }

    func performSeek(to time: Double) {
        if let plugin = audioPlayerPlugin as? AudioPlayerPlugin {
            plugin.seekNatively(to: time)
        } else {
            evaluateJS("if(window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.AudioPlayerPlugin) { window.Capacitor.Plugins.AudioPlayerPlugin.seek({to:\(time)}); } else if(typeof audio!=='undefined'&&audio) { audio.currentTime=\(time); }")
        }
    }

    func playQueueItem(at index: Int) {
        evaluateJS("if(typeof playQueueIndex==='function')playQueueIndex(\(index))")
    }

    func moveQueueItem(from source: IndexSet, to destination: Int) {
        queue.move(fromOffsets: source, toOffset: destination)
        
        if let sourceIdx = source.first {
            let actualDest = sourceIdx < destination ? destination - 1 : destination
            if queueIndex == sourceIdx {
                queueIndex = actualDest
            } else if queueIndex > sourceIdx && queueIndex <= actualDest {
                queueIndex -= 1
            } else if queueIndex < sourceIdx && queueIndex >= actualDest {
                queueIndex += 1
            }
            evaluateJS("if(typeof window.moveQueueItem==='function')window.moveQueueItem(\(sourceIdx), \(actualDest))")
        }
    }

    func removeQueueItem(at index: Int) {
        guard index >= 0 && index < queue.count else { return }
        queue.remove(at: index)
        if index < queueIndex {
            queueIndex -= 1
        } else if index == queueIndex && queueIndex >= queue.count {
            queueIndex = queue.count - 1
        }
        evaluateJS("if(typeof window.removeFromQueue==='function')window.removeFromQueue(\(index))")
    }

    func evaluateJS(_ js: String) {
        webViewController?.webView?.evaluateJavaScript(js, completionHandler: nil)
    }
}
