import SwiftUI
import UIKit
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

    // MARK: - Observable Playback State

    var isPlaying: Bool = false
    var currentTime: Double = 0
    var duration: Double = 0
    var title: String = ""
    var artist: String = ""
    var album: String = ""
    var coverUrl: String = ""
    var canvasUrl: String = ""
    var canvasDisabled: Bool = UserDefaults.standard.bool(forKey: "jam_native_canvas_disabled") {
        didSet {
            UserDefaults.standard.set(canvasDisabled, forKey: "jam_native_canvas_disabled")
        }
    }
    var lyricSnippetDisabled: Bool = UserDefaults.standard.bool(forKey: "jam_native_lyric_snippet_disabled") {
        didSet {
            UserDefaults.standard.set(lyricSnippetDisabled, forKey: "jam_native_lyric_snippet_disabled")
        }
    }
    var shuffle: Bool = UserDefaults.standard.bool(forKey: "jam_native_shuffle") {
        didSet {
            UserDefaults.standard.set(shuffle, forKey: "jam_native_shuffle")
        }
    }
    var repeatMode: String = UserDefaults.standard.string(forKey: "jam_native_repeat") ?? "off" {
        didSet {
            UserDefaults.standard.set(repeatMode, forKey: "jam_native_repeat")
        }
    }
    var starred: Bool = false
    var isPreview: Bool = false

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

    var currentQuality: String = UserDefaults.standard.string(forKey: "jam_native_quality") ?? "original" {
        didSet {
            UserDefaults.standard.set(currentQuality, forKey: "jam_native_quality")
        }
    }

    // MARK: - Equalizer & Volume Normalization Settings

    var eqEnabled: Bool = UserDefaults.standard.bool(forKey: "jam_native_eq_enabled") {
        didSet {
            UserDefaults.standard.set(eqEnabled, forKey: "jam_native_eq_enabled")
            syncDSPSettings()
        }
    }

    var eqPresetId: String = UserDefaults.standard.string(forKey: "jam_native_eq_preset") ?? "flat" {
        didSet {
            UserDefaults.standard.set(eqPresetId, forKey: "jam_native_eq_preset")
        }
    }

    var eqBands: [Double] = {
        if let saved = UserDefaults.standard.array(forKey: "jam_native_eq_bands") as? [Double],
           saved.count == JamEQPreset.bandCount {
            return saved
        }
        return JamEQPreset.flat.gains
    }() {
        didSet {
            UserDefaults.standard.set(eqBands, forKey: "jam_native_eq_bands")
            syncDSPSettings()
        }
    }

    var replayGainModeRaw: String = UserDefaults.standard.string(forKey: "jam_native_rg_mode") ?? ReplayGainMode.off.rawValue {
        didSet {
            UserDefaults.standard.set(replayGainModeRaw, forKey: "jam_native_rg_mode")
            syncDSPSettings()
        }
    }

    var replayGainMode: ReplayGainMode {
        get { ReplayGainMode(rawValue: replayGainModeRaw) ?? .off }
        set { replayGainModeRaw = newValue.rawValue }
    }

    var volumeNormalizationEnabled: Bool {
        get { replayGainMode != .off }
        set { replayGainMode = newValue ? .track : .off }
    }

    var hasActiveAudioDSP: Bool {
        eqEnabled || volumeNormalizationEnabled
    }

    // MARK: - Lyrics State

    var currentLyric: String = ""
    var nextLyric: String = ""
    var fullLyrics: [[String: Any]] = []
    var lyricLines: [LyricLineItem] = []
    var hasWordSyncedLyrics: Bool = false
    var wordSyncedLyricsEnabled: Bool = (UserDefaults.standard.object(forKey: "jam_native_word_synced_lyrics") as? Bool) ?? true {
        didSet {
            UserDefaults.standard.set(wordSyncedLyricsEnabled, forKey: "jam_native_word_synced_lyrics")
        }
    }
    var activeLyricIndex: Int? = nil
    var isFetchingLyrics: Bool = false
    var lyricsFetchFailed: Bool = false

    @ObservationIgnored private var wordLyricsCache: [String: [LyricLineItem]] = [:]
    @ObservationIgnored private var lrcLyricsCache: [String: [LyricLineItem]] = [:]

    // MARK: - Queue State

    var queue: [[String: Any]] = []
    var queueIndex: Int = -1
    var activeTrackId: String = ""

    @ObservationIgnored private var nativeQueue: [JamTrack] = []
    @ObservationIgnored private var lastActiveTrack: JamTrack? = nil
    @ObservationIgnored private var canvasTrackMap: [String: String] = [:]
    @ObservationIgnored private var canvasAlbumMap: [String: String] = [:]
    @ObservationIgnored private var isCurrentTrackReady: Bool = false
    @ObservationIgnored private var retryCount: Int = 0
    @ObservationIgnored private var lyricsRequestSeq: Int = 0
    @ObservationIgnored private var lastPreloadKey: String? = nil
    @ObservationIgnored private var hasRestoredQueue: Bool = false
    @ObservationIgnored private var preloadRetryTask: Task<Void, Never>? = nil
    @ObservationIgnored private var lastPersistedPlaybackTime: Double = -1
    @ObservationIgnored private var lastPersistedTrackId: String = ""

    private static let savedPlaybackTrackIdKey = "jam_native_saved_playback_track_id"
    private static let savedPlaybackTimeKey = "jam_native_saved_playback_time"
    private static let savedPlaybackDurationKey = "jam_native_saved_playback_duration"

    private var engine: NativeAudioEngine { .shared }

    var hasSong: Bool {
        !title.isEmpty
    }

    var currentTrack: JamTrack? {
        guard queueIndex >= 0 && queueIndex < nativeQueue.count else { return nil }
        return nativeQueue[queueIndex]
    }

    var currentTrackId: String {
        if !activeTrackId.isEmpty { return activeTrackId }
        if let track = currentTrack { return track.id }
        guard queueIndex >= 0 && queueIndex < queue.count else { return "" }
        return (queue[queueIndex]["id"] as? String) ?? ""
    }

    private init() {
        syncDSPSettings()
        wireAudioEngineCallbacks()
        setupAppLifecycleObservers()
    }

    private func setupAppLifecycleObservers() {
        let center = NotificationCenter.default
        for name in [
            UIApplication.willResignActiveNotification,
            UIApplication.didEnterBackgroundNotification,
            UIApplication.willTerminateNotification
        ] {
            center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor [weak self] in
                    self?.persistPlaybackPosition(force: true)
                }
            }
        }
    }

    func syncDSPSettings() {
        AudioDSPSettingsStore.shared.update(
            eqEnabled: eqEnabled,
            bandGains: eqBands,
            replayGainMode: volumeNormalizationEnabled ? .track : .off,
            preampDb: 0.0,
            fallbackGainDb: -4.0,
            preventClipping: true
        )
        engine.refreshAudioMixes()
    }

    func selectEQPreset(_ preset: JamEQPreset) {
        eqPresetId = preset.id
        eqBands = preset.gains
    }

    func setEQBand(at index: Int, gainDb: Double) {
        guard index >= 0 && index < eqBands.count else { return }
        let clamped = (min(max(gainDb, -12.0), 12.0) * 2.0).rounded() / 2.0
        var updated = eqBands
        updated[index] = clamped
        eqPresetId = "custom"
        eqBands = updated
    }

    func resetEQ() {
        eqPresetId = JamEQPreset.flat.id
        eqBands = JamEQPreset.flat.gains
    }

    private func wireAudioEngineCallbacks() {
        engine.onReady = { [weak self] dur in
            guard let self else { return }
            self.isCurrentTrackReady = true
            self.retryCount = 0
            if dur > 0 {
                self.duration = dur
            }
            self.persistPlaybackPosition(force: true)
            self.schedulePreloadNext()
        }

        engine.onTimeUpdate = { [weak self] seconds, updateProgress in
            guard let self else { return }
            self.updateActiveLyricIndexOnly(seconds)
            if updateProgress {
                self.currentTime = seconds
                self.persistPlaybackPosition(force: false)
            }
        }

        engine.onPlayingChanged = { [weak self] playing in
            guard let self else { return }
            if self.isPlaying != playing {
                self.isPlaying = playing
            }
            if !playing {
                self.persistPlaybackPosition(force: true)
            }
        }

        engine.onTrackAdvancedGaplessly = { [weak self] meta, effectiveDur in
            guard let self else { return }
            self.handleGaplessAdvance(meta: meta, effectiveDuration: effectiveDur)
        }

        engine.onEnded = { [weak self] elapsed, dur in
            guard let self else { return }
            self.handleTrackEnded(elapsed: elapsed, duration: dur)
        }

        engine.onError = { [weak self] _ in
            guard let self else { return }
            self.isPlaying = false
        }

        engine.onNextCommand = { [weak self] in
            self?.triggerNext()
        }

        engine.onPreviousCommand = { [weak self] in
            self?.triggerPrev(force: true)
        }
    }

    // MARK: - Playback Initiation

    func playTrack(id: String, queueIds: [String], shuffled: Bool = false, explicitShuffle: Bool? = nil) {
        let store = LibraryStore.shared
        var lookup: [String: JamTrack] = Dictionary(store.tracks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        for (_, list) in store.playlistTracks {
            for t in list where lookup[t.id] == nil {
                lookup[t.id] = t
            }
        }

        let resolvedList = queueIds.compactMap { lookup[$0] }
        guard let target = lookup[id] ?? resolvedList.first else { return }
        let baseList = resolvedList.isEmpty ? [target] : resolvedList

        startPlayback(target: target, list: baseList, forceShuffle: shuffled, explicitShuffle: explicitShuffle)
    }

    func playPreviewTracks(_ tracks: [JamTrack], startingAt id: String, explicitShuffle: Bool? = nil) {
        guard let target = tracks.first(where: { $0.id == id }) ?? tracks.first else { return }
        startPlayback(target: target, list: tracks, forceShuffle: false, explicitShuffle: explicitShuffle)
    }

    private func startPlayback(target: JamTrack, list: [JamTrack], forceShuffle: Bool, explicitShuffle: Bool? = nil) {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()

        if let explicitShuffle, shuffle != explicitShuffle {
            shuffle = explicitShuffle
        }
        let shouldShuffle = explicitShuffle ?? (forceShuffle || shuffle)

        if shouldShuffle {
            var rest = list.filter { $0.id != target.id }
            rest.shuffle()
            nativeQueue = tagForPartyIfNeeded([target] + rest)
            queueIndex = 0
        } else {
            nativeQueue = tagForPartyIfNeeded(list)
            queueIndex = nativeQueue.firstIndex(where: { $0.id == target.id }) ?? 0
        }

        syncQueueDictionaries()
        saveQueueState()
        loadAndPlayCurrent(autoPlay: true)
        if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
            ListeningPartyManager.shared.sendState(reason: "track_change", position: 0, isPlaying: true)
        }
    }

    private func loadAndPlayCurrent(
        autoPlay: Bool,
        seekTo: Double? = nil,
        retryNonce: Int? = nil,
        liveSeekResolver: (@MainActor () -> Double?)? = nil
    ) {
        guard let track = currentTrack else { return }
        guard let streamURL = JamAPIClient.shared.streamURL(for: track, quality: currentQuality, retryNonce: retryNonce) else {
            return
        }

        if retryNonce == nil {
            retryCount = 0
        }
        isCurrentTrackReady = false
        lastPreloadKey = nil
        preloadRetryTask?.cancel()

        let meta = makePlaybackMeta(for: track)
        applyMetadataToState(meta, resetTime: seekTo == nil)
        if let seekTo {
            updateCurrentTime(seekTo)
        }
        persistPlaybackPosition(force: true)

        engine.loadTrack(url: streamURL, meta: meta, autoPlay: autoPlay, seekTo: seekTo, liveSeekResolver: liveSeekResolver)

        if retryNonce == nil {
            if autoPlay {
                if let prev = lastActiveTrack, !prev.isPreview, prev.id != track.id {
                    LibraryStore.shared.recordRecentlyPlayed(trackId: prev.id)
                }
                if !track.isPreview {
                    LibraryStore.shared.recordRecentlyPlayed(trackId: track.id)
                }
            }
            lastActiveTrack = track
            Task { [weak self] in
                await self?.loadLyrics(for: track)
            }
        }
    }

    private func makePlaybackMeta(for track: JamTrack) -> NativeTrackPlaybackMeta {
        let freshTrack = track.isPreview ? track : (LibraryStore.shared.tracks.first(where: { $0.id == track.id }) ?? track)
        let coverStr = JamAPIClient.shared.coverArtURL(for: freshTrack, size: 500)?.absoluteString ?? ""
        let canvasStr = canvasURLString(for: freshTrack) ?? ""
        let isStarred: Bool
        if freshTrack.isPreview {
            isStarred = LibraryStore.shared.isWishlisted(id: freshTrack.id)
        } else {
            isStarred = freshTrack.starred
        }
        let rg = TrackReplayGain(
            trackGain: freshTrack.trackGain,
            albumGain: freshTrack.albumGain,
            trackPeak: freshTrack.trackPeak,
            albumPeak: freshTrack.albumPeak
        )
        return NativeTrackPlaybackMeta(
            trackId: freshTrack.id,
            title: freshTrack.title.isEmpty ? "Untitled" : freshTrack.title,
            artist: freshTrack.artist,
            album: freshTrack.album,
            duration: freshTrack.duration,
            coverUrl: coverStr,
            canvasUrl: canvasStr,
            suffix: freshTrack.suffix,
            starred: isStarred,
            isPreview: freshTrack.isPreview,
            replayGain: rg
        )
    }

    private func applyMetadataToState(_ meta: NativeTrackPlaybackMeta, resetTime: Bool) {
        activeTrackId = meta.trackId
        title = meta.title
        artist = meta.artist
        album = meta.album
        duration = meta.duration
        coverUrl = meta.coverUrl
        canvasUrl = meta.canvasUrl
        starred = meta.starred
        isPreview = meta.isPreview
        if resetTime {
            updateCurrentTime(0)
        }
    }

    // MARK: - Transport & Queue Controls

    func togglePlayPause() {
        let willPlay = !engine.isCurrentlyPlaying
        engine.togglePlayPause()
        if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
            let pos = engine.liveCurrentTime()
            if willPlay {
                ListeningPartyManager.shared.sendPlay(position: pos)
            } else {
                ListeningPartyManager.shared.sendPause(position: pos)
            }
        }
    }

    func triggerNext() {
        advanceQueue(isAuto: false)
    }

    func triggerPrev(force: Bool = false) {
        guard !nativeQueue.isEmpty else { return }
        if !force && currentTime > 3.0 {
            currentTime = 0
            engine.seek(to: 0)
            if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
                ListeningPartyManager.shared.sendSeek(position: 0, isPlaying: isPlaying)
            }
            return
        }
        if repeatMode == "off" && queueIndex <= 0 {
            currentTime = 0
            engine.seek(to: 0)
            if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
                ListeningPartyManager.shared.sendSeek(position: 0, isPlaying: isPlaying)
            }
            return
        }
        queueIndex = (queueIndex - 1 + nativeQueue.count) % nativeQueue.count
        saveQueueState()
        loadAndPlayCurrent(autoPlay: true)
        if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
            ListeningPartyManager.shared.sendState(reason: "track_change", position: 0, isPlaying: true)
        }
    }

    func performSeek(to time: Double) {
        guard time.isFinite && time >= 0 else { return }
        currentTime = time
        updateActiveLyricIndexOnly(time)
        persistPlaybackPosition(force: true)
        let inParty = ListeningPartyManager.shared.isConnected
        engine.seek(to: time, relaxedTolerance: inParty)
        if inParty && !ListeningPartyManager.shared.isApplyingRemote {
            ListeningPartyManager.shared.sendSeek(position: time, isPlaying: isPlaying)
        }
    }

    func toggleShuffle() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        shuffle.toggle()
        if shuffle && nativeQueue.count > 1 && queueIndex >= 0 && queueIndex < nativeQueue.count - 1 {
            let head = Array(nativeQueue[0...queueIndex])
            var tail = Array(nativeQueue[(queueIndex + 1)...])
            tail.shuffle()
            nativeQueue = head + tail
            syncQueueDictionaries()
            saveQueueState()
            schedulePreloadNext(force: true)
            if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
                ListeningPartyManager.shared.scheduleQueueBroadcast(reason: "shuffle")
            }
        }
    }

    func cycleRepeat() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        switch repeatMode {
        case "off": repeatMode = "all"
        case "all": repeatMode = "one"
        default: repeatMode = "off"
        }
        schedulePreloadNext(force: true)
        if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
            ListeningPartyManager.shared.sendState(reason: "repeat_change")
        }
    }

    func toggleCanvas() {
        canvasDisabled.toggle()
    }

    func toggleLyricSnippet() {
        lyricSnippetDisabled.toggle()
    }

    func toggleStar() {
        guard let track = currentTrack else { return }
        if track.isPreview {
            let nextVal = !starred
            starred = nextVal
            Task {
                if nextVal {
                    await LibraryStore.shared.addToWishlist(track)
                } else {
                    await LibraryStore.shared.removeFromWishlist(id: track.id)
                }
            }
        } else {
            let nextVal = !starred
            starred = nextVal
            if queueIndex >= 0 && queueIndex < nativeQueue.count {
                nativeQueue[queueIndex].starred = nextVal
            }
            Task {
                await LibraryStore.shared.toggleStar(for: track, in: "")
            }
        }
    }

    func setTheme(_ theme: String) {
        currentTheme = theme
    }

    func setQuality(_ quality: String) {
        guard currentQuality != quality else { return }
        currentQuality = quality
        schedulePreloadNext(force: true)
    }

    func addTrackToQueue(id: String) {
        let store = LibraryStore.shared
        let track = store.tracks.first(where: { $0.id == id })
            ?? store.playlistTracks.values.lazy.flatMap({ $0 }).first(where: { $0.id == id })
        guard let track else { return }

        let insertAt = (queueIndex >= 0 && queueIndex < nativeQueue.count) ? queueIndex + 1 : nativeQueue.count
        nativeQueue.insert(tagForPartyIfNeeded(track), at: insertAt)
        syncQueueDictionaries()
        saveQueueState()
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        schedulePreloadNext(force: true)
        if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
            ListeningPartyManager.shared.scheduleQueueBroadcast(reason: "queue_add")
        }
    }

    func queueTrack(at index: Int) -> JamTrack? {
        guard index >= 0 && index < nativeQueue.count else { return nil }
        return nativeQueue[index]
    }

    func clearQueue() {
        guard nativeQueue.count > 1 else { return }
        if let current = currentTrack {
            nativeQueue = [current]
            queueIndex = 0
        } else {
            nativeQueue = []
            queueIndex = -1
        }
        syncQueueDictionaries()
        saveQueueState()
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        schedulePreloadNext(force: true)
        if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
            ListeningPartyManager.shared.scheduleQueueBroadcast(reason: "queue_clear")
        }
    }

    func playQueueItem(at index: Int) {
        guard index >= 0 && index < nativeQueue.count else { return }
        queueIndex = index
        saveQueueState()
        loadAndPlayCurrent(autoPlay: true)
        if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
            ListeningPartyManager.shared.sendState(reason: "track_change", position: 0, isPlaying: true)
        }
    }

    func moveQueueItem(from source: IndexSet, to destination: Int) {
        guard let sourceIdx = source.first,
              sourceIdx >= 0 && sourceIdx < nativeQueue.count else { return }
        nativeQueue.move(fromOffsets: source, toOffset: destination)
        let actualDest = sourceIdx < destination ? destination - 1 : destination
        if queueIndex == sourceIdx {
            queueIndex = actualDest
        } else if queueIndex > sourceIdx && queueIndex <= actualDest {
            queueIndex -= 1
        } else if queueIndex < sourceIdx && queueIndex >= actualDest {
            queueIndex += 1
        }
        syncQueueDictionaries()
        saveQueueState()
        schedulePreloadNext(force: true)
        if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
            ListeningPartyManager.shared.scheduleQueueBroadcast(reason: "queue_move")
        }
    }

    func removeQueueItem(at index: Int) {
        guard index >= 0 && index < nativeQueue.count else { return }
        let removedCurrent = (index == queueIndex)
        let wasPlaying = isPlaying
        nativeQueue.remove(at: index)

        if nativeQueue.isEmpty {
            if let prev = lastActiveTrack, !prev.isPreview {
                LibraryStore.shared.recordRecentlyPlayed(trackId: prev.id)
            }
            lastActiveTrack = nil
            activeTrackId = ""
            queueIndex = -1
            syncQueueDictionaries()
            saveQueueState()
            engine.stopAndClear()
            title = ""
            artist = ""
            album = ""
            coverUrl = ""
            canvasUrl = ""
            duration = 0
            currentTime = 0
            clearPersistedPlaybackPosition()
            clearLyricsState()
            if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
                ListeningPartyManager.shared.sendState(reason: "queue_remove", position: 0, isPlaying: false)
            }
            return
        }

        if index < queueIndex {
            queueIndex -= 1
        } else if removedCurrent {
            queueIndex = min(queueIndex, nativeQueue.count - 1)
        }

        syncQueueDictionaries()
        saveQueueState()

        if removedCurrent {
            loadAndPlayCurrent(autoPlay: wasPlaying)
            if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
                ListeningPartyManager.shared.sendState(reason: "queue_remove", position: 0, isPlaying: wasPlaying)
            }
        } else {
            schedulePreloadNext(force: true)
            if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
                ListeningPartyManager.shared.scheduleQueueBroadcast(reason: "queue_remove")
            }
        }
    }

    // MARK: - Auto-Advance, Gapless Transition & Premature-End Retry

    private func handleGaplessAdvance(meta: NativeTrackPlaybackMeta, effectiveDuration: Double) {
        let finished = lastActiveTrack ?? currentTrack
        if let finished, !finished.isPreview {
            LibraryStore.shared.recordRecentlyPlayed(trackId: finished.id)
        }

        if repeatMode != "one" && !nativeQueue.isEmpty {
            queueIndex = (queueIndex + 1) % nativeQueue.count
        }

        isCurrentTrackReady = true
        retryCount = 0
        lastPreloadKey = nil

        let updatedMeta = NativeTrackPlaybackMeta(
            trackId: meta.trackId,
            title: meta.title,
            artist: meta.artist,
            album: meta.album,
            duration: effectiveDuration,
            coverUrl: meta.coverUrl,
            canvasUrl: meta.canvasUrl,
            suffix: meta.suffix,
            starred: meta.starred,
            isPreview: meta.isPreview,
            replayGain: meta.replayGain
        )
        applyMetadataToState(updatedMeta, resetTime: true)
        isPlaying = true
        saveQueueState()
        persistPlaybackPosition(force: true)

        if let nextActive = currentTrack {
            if !nextActive.isPreview {
                LibraryStore.shared.recordRecentlyPlayed(trackId: nextActive.id)
            }
            lastActiveTrack = nextActive
            Task { [weak self] in
                await self?.loadLyrics(for: nextActive)
            }
        }
        schedulePreloadNext(force: true)
    }

    private func handleTrackEnded(elapsed: Double, duration: Double) {
        guard let track = currentTrack else { return }
        if !track.isPreview && duration > 10 && elapsed < duration * 0.95 && retryCount < 3 {
            retryCount += 1
            let nonce = Int(Date().timeIntervalSince1970 * 1000)
            loadAndPlayCurrent(autoPlay: true, seekTo: elapsed, retryNonce: nonce)
            return
        }
        advanceQueue(isAuto: true)
    }

    private func advanceQueue(isAuto: Bool) {
        guard !nativeQueue.isEmpty else { return }
        if isAuto && ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
            ListeningPartyManager.shared.sendTrackEnded()
            return
        }
        if isAuto, let finished = currentTrack {
            if !finished.isPreview {
                LibraryStore.shared.recordRecentlyPlayed(trackId: finished.id)
            }
            if repeatMode == "one" {
                loadAndPlayCurrent(autoPlay: true)
                return
            }
            let isLast = queueIndex >= nativeQueue.count - 1
            if repeatMode == "off" && isLast {
                isPlaying = false
                loadAndPlayCurrent(autoPlay: false)
                return
            }
            queueIndex = (queueIndex + 1) % nativeQueue.count
            saveQueueState()
            loadAndPlayCurrent(autoPlay: true)
            return
        }

        let isLast = queueIndex >= nativeQueue.count - 1
        if repeatMode == "off" && isLast {
            return
        }
        queueIndex = (queueIndex + 1) % nativeQueue.count
        saveQueueState()
        loadAndPlayCurrent(autoPlay: true)
        if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
            ListeningPartyManager.shared.sendState(reason: "track_change", position: 0, isPlaying: true)
        }
    }

    // MARK: - Gapless Preloading

    private func nextQueueTrack() -> JamTrack? {
        guard !nativeQueue.isEmpty && queueIndex >= 0 && queueIndex < nativeQueue.count else { return nil }
        if repeatMode == "one" {
            return nativeQueue[queueIndex]
        }
        let isLast = queueIndex >= nativeQueue.count - 1
        if repeatMode == "off" && isLast {
            return nil
        }
        let nextIdx = (queueIndex + 1) % nativeQueue.count
        return nativeQueue[nextIdx]
    }

    func schedulePreloadNext(force: Bool = false) {
        preloadRetryTask?.cancel()
        let inParty = ListeningPartyManager.shared.isConnected

        guard let nextTrack = nextQueueTrack() else {
            lastPreloadKey = nil
            engine.clearPreloadedNext()
            engine.clearStandbyPreload()
            return
        }

        guard isCurrentTrackReady else {
            preloadRetryTask = Task { [weak self] in
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                guard !Task.isCancelled else { return }
                self?.schedulePreloadNext(force: force)
            }
            return
        }

        guard let nextURL = JamAPIClient.shared.streamURL(for: nextTrack, quality: currentQuality) else {
            lastPreloadKey = nil
            engine.clearPreloadedNext()
            engine.clearStandbyPreload()
            return
        }

        let modePrefix = inParty ? "standby" : "gapless"
        let key = "\(modePrefix)|\(nextTrack.id)|\(currentQuality)|\(repeatMode)"
        if !force && key == lastPreloadKey {
            return
        }
        lastPreloadKey = key
        let meta = makePlaybackMeta(for: nextTrack)

        if inParty {
            // Keep AVQueuePlayer single-item so the DO coordinates track_ended,
            // while pre-warming the next track into standby for instant ~0ms starts.
            engine.clearPreloadedNext()
            engine.preloadStandby(url: nextURL, meta: meta)
        } else {
            engine.clearStandbyPreload()
            engine.preloadNext(url: nextURL, meta: meta)
        }
    }

    // MARK: - Canvas Map

    func loadCanvasMap() async {
        guard await LibraryStore.shared.ensureAuthToken() else { return }
        if let dto = try? await JamAPIClient.shared.fetchCanvasMap() {
            canvasTrackMap = dto.tracks ?? [:]
            canvasAlbumMap = dto.albums ?? [:]
            if let current = currentTrack {
                canvasUrl = canvasURLString(for: current) ?? ""
            }
        }
    }

    private func canvasMapKey(artist: String, name: String) -> String {
        func clean(_ s: String) -> String {
            let lowered = s.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
            let noDollar = lowered.replacingOccurrences(of: "$", with: "s")
            return noDollar.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        }
        return "\(clean(artist)) - \(clean(name))"
    }

    func canvasURLString(for track: JamTrack) -> String? {
        let trackKey = canvasMapKey(artist: track.artist, name: track.title)
        let albumKey = canvasMapKey(artist: track.artist, name: track.album)
        let r2Key = canvasTrackMap[trackKey] ?? canvasAlbumMap[albumKey]
        guard let r2Key, !r2Key.isEmpty else { return nil }
        return JamAPIClient.shared.canvasURL(key: r2Key)?.absoluteString
    }

    // MARK: - Native Lyrics Pipeline (Word-Synced <-> Curated/LRCLIB)

    func toggleWordSyncedLyrics() {
        wordSyncedLyricsEnabled.toggle()
        if let track = currentTrack {
            Task { [weak self] in
                await self?.loadLyrics(for: track)
            }
        }
    }

    func loadLyrics(for track: JamTrack) async {
        lyricsRequestSeq += 1
        let reqSeq = lyricsRequestSeq

        if track.isPreview {
            clearLyricsState()
            lyricsFetchFailed = true
            return
        }

        let cacheKey = "\(track.artist.lowercased())::\(track.title.lowercased())"
        let preferWord = wordSyncedLyricsEnabled

        if preferWord, let cachedWord = wordLyricsCache[cacheKey], !cachedWord.isEmpty {
            isFetchingLyrics = false
            lyricsFetchFailed = false
            applyLyricLines(cachedWord)
            return
        }
        if !preferWord, let cachedLrc = lrcLyricsCache[cacheKey], !cachedLrc.isEmpty {
            isFetchingLyrics = false
            lyricsFetchFailed = false
            applyLyricLines(cachedLrc)
            return
        }

        isFetchingLyrics = true
        lyricsFetchFailed = false
        currentLyric = ""
        nextLyric = ""
        fullLyrics = []
        lyricLines = []
        hasWordSyncedLyrics = false
        activeLyricIndex = nil

        let rawTitle = track.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let rawArtist = track.artist.trimmingCharacters(in: .whitespacesAndNewlines)
        let rawAlbum = track.album.trimmingCharacters(in: .whitespacesAndNewlines)

        if preferWord {
            async let wordSyncedTask = WordSyncedLyricsClient.fetchWordSyncedLines(
                title: rawTitle,
                artist: rawArtist,
                album: rawAlbum,
                duration: track.duration
            )
            async let fallbackTask = fetchCuratedOrLRCPayload(title: rawTitle, artist: rawArtist, album: rawAlbum)

            if let wordLines = await wordSyncedTask, !wordLines.isEmpty {
                if reqSeq != lyricsRequestSeq { return }
                isFetchingLyrics = false
                lyricsFetchFailed = false
                wordLyricsCache[cacheKey] = wordLines
                applyLyricLines(wordLines)

                // Warm the Curated/LRCLIB cache in the background so toggling off is instant
                if lrcLyricsCache[cacheKey] == nil, let fallbackPayload = await fallbackTask {
                    if let parsedFallback = buildLines(from: fallbackPayload, totalDuration: track.duration), !parsedFallback.isEmpty {
                        lrcLyricsCache[cacheKey] = parsedFallback
                    }
                }
                return
            }

            let fallbackPayload = await fallbackTask
            if reqSeq != lyricsRequestSeq { return }
            isFetchingLyrics = false

            guard let payload = fallbackPayload else {
                lyricsFetchFailed = true
                return
            }
            applyLyricsPayload(payload, totalDuration: track.duration, cacheKey: cacheKey)
        } else {
            let fallbackPayload = await fetchCuratedOrLRCPayload(title: rawTitle, artist: rawArtist, album: rawAlbum)
            if reqSeq != lyricsRequestSeq { return }
            isFetchingLyrics = false

            guard let payload = fallbackPayload else {
                lyricsFetchFailed = true
                return
            }
            applyLyricsPayload(payload, totalDuration: track.duration, cacheKey: cacheKey)
        }
    }

    private func fetchCuratedOrLRCPayload(title: String, artist: String, album: String) async -> LyricsPayloadDTO? {
        if let curated = try? await JamAPIClient.shared.fetchCuratedLyrics(title: title, artist: artist),
           curated.exists == true {
            if let data = curated.data {
                return data
            } else if let lrclibId = curated.lrclibId,
                      let byId = try? await JamAPIClient.shared.fetchLyricsSearchById(lrclibId) {
                return byId
            }
        }
        if let fetched = try? await JamAPIClient.shared.fetchLyrics(title: title, artist: artist, album: album),
           fetched.effectiveSynced != nil || fetched.effectivePlain != nil || fetched.instrumental == true {
            return fetched
        }
        return nil
    }

    private func buildLines(from payload: LyricsPayloadDTO, totalDuration: Double) -> [LyricLineItem]? {
        if let syncedText = payload.effectiveSynced {
            let parsed = Self.parseLRC(syncedText, totalDuration: totalDuration)
            if !parsed.isEmpty {
                return parsed.enumerated().map { idx, dict in
                    let start = (dict["time"] as? Double) ?? 0
                    let end = (dict["endTime"] as? Double) ?? (start + 4.0)
                    let text = (dict["text"] as? String) ?? ""
                    return LyricLineItem(
                        id: idx,
                        startTime: start,
                        endTime: end,
                        text: text,
                        words: [],
                        backgroundWords: [],
                        isWordSynced: false,
                        isOppositeTurn: false,
                        isPlain: false
                    )
                }
            }
        }
        if let plainText = payload.effectivePlain {
            let rawLines = plainText
                .components(separatedBy: .newlines)
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .filter { !$0.isEmpty }
            if !rawLines.isEmpty {
                return rawLines.enumerated().map { idx, text in
                    LyricLineItem(
                        id: idx,
                        startTime: -1.0,
                        endTime: -1.0,
                        text: text,
                        words: [],
                        backgroundWords: [],
                        isWordSynced: false,
                        isOppositeTurn: false,
                        isPlain: true
                    )
                }
            }
        }
        return nil
    }

    private func applyLyricsPayload(_ payload: LyricsPayloadDTO, totalDuration: Double, cacheKey: String) {
        if payload.instrumental == true {
            fullLyrics = []
            lyricLines = []
            hasWordSyncedLyrics = false
            currentLyric = "Instrumental"
            nextLyric = ""
            lyricsFetchFailed = false
            return
        }

        if let items = buildLines(from: payload, totalDuration: totalDuration), !items.isEmpty {
            lrcLyricsCache[cacheKey] = items
            if items.first?.isPlain == true {
                lyricLines = items
                hasWordSyncedLyrics = false
                fullLyrics = items.map { ["time": -1.0, "text": $0.text] }
                activeLyricIndex = nil
                currentLyric = "No synced lyrics available"
                nextLyric = ""
                lyricsFetchFailed = false
            } else {
                lyricsFetchFailed = false
                applyLyricLines(items)
            }
            return
        }

        lyricsFetchFailed = true
    }

    private func applyLyricLines(_ items: [LyricLineItem]) {
        lyricLines = items
        hasWordSyncedLyrics = items.contains(where: { $0.isWordSynced && !$0.words.isEmpty })
        fullLyrics = items.map { line in
            [
                "time": line.startTime,
                "endTime": line.endTime,
                "text": line.text
            ]
        }
        updateActiveLyricIndex(for: engine.exactPlaybackSeconds)
    }

    private func clearLyricsState() {
        currentLyric = ""
        nextLyric = ""
        fullLyrics = []
        lyricLines = []
        hasWordSyncedLyrics = false
        activeLyricIndex = nil
        isFetchingLyrics = false
        lyricsFetchFailed = false
    }

    static func parseLRC(_ lrc: String, totalDuration: Double) -> [[String: Any]] {
        guard let regex = try? NSRegularExpression(pattern: "\\[(\\d{1,2}):(\\d{2})(?:\\.(\\d+))?\\]") else {
            return []
        }

        var entries: [(time: Double, text: String)] = []
        let lines = lrc.components(separatedBy: .newlines)

        for raw in lines {
            let line = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }
            let nsLine = line as NSString
            let fullRange = NSRange(location: 0, length: nsLine.length)
            let matches = regex.matches(in: line, range: fullRange)
            if matches.isEmpty { continue }

            var times: [Double] = []
            for m in matches {
                let minStr = nsLine.substring(with: m.range(at: 1))
                let secStr = nsLine.substring(with: m.range(at: 2))
                var frac: Double = 0
                if m.range(at: 3).location != NSNotFound {
                    let fracStr = nsLine.substring(with: m.range(at: 3))
                    frac = Double("0.\(fracStr)") ?? 0
                }
                let mins = Double(minStr) ?? 0
                let secs = Double(secStr) ?? 0
                times.append(mins * 60.0 + secs + frac)
            }

            let cleanedText = regex.stringByReplacingMatches(in: line, range: fullRange, withTemplate: "")
                .trimmingCharacters(in: .whitespaces)
            let displayText = cleanedText.isEmpty ? "\u{00b7}" : cleanedText

            for t in times {
                entries.append((t, displayText))
            }
        }

        entries.sort { $0.time < $1.time }

        var result: [[String: Any]] = []
        for i in 0..<entries.count {
            let cur = entries[i]
            let endTime: Double
            if i + 1 < entries.count && entries[i + 1].time > cur.time {
                endTime = entries[i + 1].time
            } else if totalDuration > cur.time {
                endTime = min(cur.time + 5.0, totalDuration)
            } else {
                endTime = cur.time + 4.0
            }
            result.append([
                "time": cur.time,
                "endTime": endTime,
                "text": cur.text
            ])
        }
        return result
    }

    private func updateActiveLyricIndex(for time: Double) {
        if lyricLines.isEmpty {
            if activeLyricIndex != nil { activeLyricIndex = nil }
            if currentLyric != "Instrumental" {
                currentLyric = ""
                nextLyric = ""
            }
            return
        }
        if lyricLines.first?.isPlain == true {
            return
        }

        var matchedIndex: Int? = nil
        for index in 0..<lyricLines.count {
            let line = lyricLines[index]
            let nextStart: Double
            if index + 1 < lyricLines.count {
                nextStart = max(lyricLines[index + 1].startTime, line.endTime)
            } else {
                nextStart = max(line.endTime, line.startTime + 4.0)
            }
            // Prefer the most recently started active line when lines overlap
            if time >= line.startTime && time < nextStart {
                if index + 1 < lyricLines.count && time >= lyricLines[index + 1].startTime {
                    continue
                }
                matchedIndex = index
            }
        }

        if let idx = matchedIndex {
            if activeLyricIndex != idx {
                activeLyricIndex = idx
                currentLyric = lyricLines[idx].text
                if idx + 1 < lyricLines.count {
                    nextLyric = lyricLines[idx + 1].text
                } else {
                    nextLyric = ""
                }
            }
            return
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
        guard let time = currentDict["time"] as? Double, time >= 0 else { return false }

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

    func updateCurrentTime(_ time: Double) {
        self.currentTime = time
        self.updateActiveLyricIndex(for: time)
    }

    func updateFullLyrics(_ lyrics: [[String: Any]]) {
        self.fullLyrics = lyrics
        self.updateActiveLyricIndex(for: self.currentTime)
    }

    // MARK: - Queue Mirror & Persistence

    private func syncQueueDictionaries() {
        queue = nativeQueue.map { track in
            [
                "id": track.id,
                "title": track.title,
                "artist": track.artist,
                "album": track.album,
                "duration": track.duration,
                "suffix": track.suffix,
                "coverUrl": JamAPIClient.shared.coverArtURL(for: track, size: 300)?.absoluteString ?? "",
                "addedBy": track.addedBy ?? "",
            ]
        }
    }

    // MARK: - Listening Party Integration

    func partyQueueSnapshot() -> [JamTrack] {
        nativeQueue
    }

    private func tagForPartyIfNeeded(_ track: JamTrack) -> JamTrack {
        guard ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote else {
            return track
        }
        var copy = track
        copy.addedBy = ListeningPartyManager.shared.cleanDisplayName
        return copy
    }

    private func tagForPartyIfNeeded(_ tracks: [JamTrack]) -> [JamTrack] {
        guard ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote else {
            return tracks
        }
        let by = ListeningPartyManager.shared.cleanDisplayName
        return tracks.map { track in
            var copy = track
            copy.addedBy = by
            return copy
        }
    }

    func handlePartyDidConnect() {
        lastPreloadKey = nil
        engine.clearPreloadedNext()
        schedulePreloadNext(force: true)
    }

    func handlePartyDidLeave() {
        var didChange = false
        for idx in nativeQueue.indices where nativeQueue[idx].addedBy != nil {
            nativeQueue[idx].addedBy = nil
            didChange = true
        }
        if didChange {
            syncQueueDictionaries()
            saveQueueState()
        }
        lastPreloadKey = nil
        engine.clearStandbyPreload()
        schedulePreloadNext(force: true)
    }

    func applyPartySeek(to seconds: Double, relaxedTolerance: Bool = true, playAfterSeek: Bool = false) {
        guard seconds.isFinite && seconds >= 0 else { return }
        currentTime = seconds
        updateActiveLyricIndexOnly(seconds)
        persistPlaybackPosition(force: true)
        engine.seek(to: seconds, relaxedTolerance: relaxedTolerance, playAfterSeek: playAfterSeek)
    }

    func applyPartyRemoteState(
        queueDTOs: [PartyTrackDTO],
        queueIndex remoteIdx: Int,
        isPlaying remotePlaying: Bool,
        position targetPos: Double,
        repeatMode remoteRepeat: String?,
        reason: String
    ) {
        if let remoteRepeat, (remoteRepeat == "off" || remoteRepeat == "all" || remoteRepeat == "one"),
           repeatMode != remoteRepeat {
            repeatMode = remoteRepeat
        }

        let store = LibraryStore.shared
        var lookup: [String: JamTrack] = Dictionary(store.tracks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        for (_, list) in store.playlistTracks {
            for t in list where lookup[t.id] == nil {
                lookup[t.id] = t
            }
        }

        let hydrated: [JamTrack] = queueDTOs.map { dto in
            let addedByVal = (dto.addedBy?.isEmpty == false) ? dto.addedBy : nil
            if var local = lookup[dto.id] {
                local.addedBy = addedByVal
                return local
            }
            let remoteCover: String? = {
                guard let raw = dto.coverUrl, raw.hasPrefix("http://") || raw.hasPrefix("https://") else { return nil }
                return raw
            }()
            let remoteStream: String? = {
                guard let raw = dto.streamUrl, raw.hasPrefix("http://") || raw.hasPrefix("https://") else { return nil }
                return raw
            }()
            return JamTrack(
                id: dto.id,
                title: dto.title,
                artist: dto.artist,
                album: dto.album,
                duration: dto.duration,
                suffix: dto.suffix ?? "flac",
                starred: false,
                genre: "",
                coverArt: dto.id,
                streamUrl: remoteStream,
                customCoverUrl: remoteCover,
                addedBy: addedByVal
            )
        }

        let prevTrackId = currentTrack?.id ?? activeTrackId
        nativeQueue = hydrated

        if hydrated.isEmpty || remoteIdx < 0 {
            queueIndex = -1
            activeTrackId = ""
            lastActiveTrack = nil
            syncQueueDictionaries()
            saveQueueState()
            engine.stopAndClear()
            title = ""
            artist = ""
            album = ""
            coverUrl = ""
            canvasUrl = ""
            duration = 0
            currentTime = 0
            isPlaying = false
            clearPersistedPlaybackPosition()
            clearLyricsState()
            return
        }

        let clampedIdx = max(0, min(remoteIdx, hydrated.count - 1))
        queueIndex = clampedIdx
        syncQueueDictionaries()
        saveQueueState()

        let targetTrack = hydrated[clampedIdx]
        let trackChanged = targetTrack.id != prevTrackId || !engine.hasActiveItem

        if trackChanged {
            let isMidSongJoin = (reason == "welcome" || reason == "sync_existing" || targetPos > 1.2)
            let initialSeek: Double? = (isMidSongJoin && targetPos > 0.5) ? targetPos : nil
            loadAndPlayCurrent(
                autoPlay: remotePlaying,
                seekTo: initialSeek,
                liveSeekResolver: {
                    guard let live = ListeningPartyManager.shared.liveExpectedPositionForCurrentRoom() else {
                        return nil
                    }
                    if isMidSongJoin {
                        return live > 0.5 ? live : nil
                    }
                    // On fresh track_change / track_ended, play cleanly from 0:00 if
                    // ready within 1.2s (e.g. standby pre-buffer hit); otherwise snap once.
                    return live > 1.2 ? live : nil
                }
            )
        } else {
            let livePos = engine.liveCurrentTime()
            let needsSeek = (reason == "seek" || reason == "track_ended" || abs(targetPos - livePos) > 0.85)
            if needsSeek {
                applyPartySeek(to: targetPos, relaxedTolerance: true, playAfterSeek: remotePlaying)
                if !remotePlaying && engine.isCurrentlyPlaying {
                    engine.pause()
                }
            } else if remotePlaying {
                if !engine.isCurrentlyPlaying {
                    engine.play()
                }
            } else {
                if engine.isCurrentlyPlaying {
                    engine.pause()
                }
            }
        }
    }

    private var savedQueueFile: URL {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let dir = base.appendingPathComponent("JamNativeCache", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("saved_queue.json")
    }

    private struct SavedQueueBlob: Codable {
        let tracks: [JamTrack]
        let queueIndex: Int
    }

    private func saveQueueState() {
        let blob = SavedQueueBlob(tracks: nativeQueue, queueIndex: queueIndex)
        if let data = try? JSONEncoder().encode(blob) {
            try? data.write(to: savedQueueFile, options: .atomic)
        }
    }

    private func persistPlaybackPosition(force: Bool) {
        let trackId = currentTrackId
        guard !trackId.isEmpty else { return }
        let time = currentTime.isFinite ? max(0, currentTime) : 0
        if !force && trackId == lastPersistedTrackId && abs(time - lastPersistedPlaybackTime) < 2.0 {
            return
        }
        lastPersistedTrackId = trackId
        lastPersistedPlaybackTime = time
        let defaults = UserDefaults.standard
        defaults.set(trackId, forKey: Self.savedPlaybackTrackIdKey)
        defaults.set(time, forKey: Self.savedPlaybackTimeKey)
        if duration.isFinite && duration > 0 {
            defaults.set(duration, forKey: Self.savedPlaybackDurationKey)
        }
    }

    private func clearPersistedPlaybackPosition() {
        lastPersistedTrackId = ""
        lastPersistedPlaybackTime = -1
        let defaults = UserDefaults.standard
        defaults.removeObject(forKey: Self.savedPlaybackTrackIdKey)
        defaults.removeObject(forKey: Self.savedPlaybackTimeKey)
        defaults.removeObject(forKey: Self.savedPlaybackDurationKey)
    }

    func restoreSavedQueueIfNeeded() {
        guard !hasRestoredQueue else { return }
        hasRestoredQueue = true
        guard !engine.isCurrentlyPlaying && nativeQueue.isEmpty else { return }
        guard let data = try? Data(contentsOf: savedQueueFile),
              let blob = try? JSONDecoder().decode(SavedQueueBlob.self, from: data),
              !blob.tracks.isEmpty else {
            return
        }
        nativeQueue = blob.tracks
        queueIndex = min(max(blob.queueIndex, 0), blob.tracks.count - 1)
        syncQueueDictionaries()

        var restoredSeek: Double? = nil
        var fallbackDuration: Double = 0
        if let track = currentTrack {
            let defaults = UserDefaults.standard
            if defaults.string(forKey: Self.savedPlaybackTrackIdKey) == track.id {
                let savedTime = defaults.double(forKey: Self.savedPlaybackTimeKey)
                let savedDur = defaults.double(forKey: Self.savedPlaybackDurationKey)
                let knownDur = track.duration > 0 ? track.duration : savedDur
                if track.duration <= 0 && savedDur > 0 {
                    fallbackDuration = savedDur
                }
                if savedTime.isFinite && savedTime >= 1.0 {
                    if knownDur > 5.0 {
                        if savedTime < knownDur - 1.5 {
                            restoredSeek = min(savedTime, max(0, knownDur - 1.0))
                        }
                    } else {
                        restoredSeek = savedTime
                    }
                }
            }
        }

        loadAndPlayCurrent(autoPlay: false, seekTo: restoredSeek)
        if duration <= 0 && fallbackDuration > 0 {
            duration = fallbackDuration
        }
    }

    // MARK: - Native Navigation Helpers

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
}
