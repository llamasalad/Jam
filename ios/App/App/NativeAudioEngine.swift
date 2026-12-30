import Foundation
import AVFoundation
import MediaPlayer
import UIKit

struct NativeTrackPlaybackMeta {
    let trackId: String
    let title: String
    let artist: String
    let album: String
    let duration: Double
    let coverUrl: String
    let canvasUrl: String
    let suffix: String
    let starred: Bool
    let isPreview: Bool
    let replayGain: TrackReplayGain
}

@MainActor
final class NativeAudioEngine: NSObject {
    static let shared = NativeAudioEngine()

    private var player: AVQueuePlayer?
    private var uiTimeObserverToken: Any?
    private var playerItemStatusObservers: [ObjectIdentifier: NSKeyValueObservation] = [:]
    private var currentItemObserver: NSKeyValueObservation?
    private var timeControlStatusObserver: NSKeyValueObservation?
    private var metadataMap: [ObjectIdentifier: NativeTrackPlaybackMeta] = [:]
    private var failedItemIds: Set<ObjectIdentifier> = []
    private var preloadDownloadTask: URLSessionDownloadTask?
    private var preloadGeneration: Int = 0
    private var preloadTempFileURLs: [ObjectIdentifier: URL] = [:]
    private var standbyTrackId: String? = nil
    private var standbyPlayerItem: AVPlayerItem? = nil
    private var standbyTempFileURL: URL? = nil
    private var standbyDownloadTask: URLSessionDownloadTask? = nil
    private var standbyGeneration: Int = 0
    private var readyHandledItemIds: Set<ObjectIdentifier> = []
    private var isManuallyChangingItem = false
    private var artworkGeneration: Int = 0
    private var uiTimeTickCount = 0

    private var currentMeta: NativeTrackPlaybackMeta?
    private var currentDuration: Double = 0.0
    private var pendingSeekPosition: Double? = nil
    private var shouldPlayAfterPendingSeek: Bool = false
    private var recentSeekTarget: (time: Double, timestamp: CFTimeInterval)? = nil

    // Callbacks wired by PlaybackStateManager
    var onReady: ((Double) -> Void)?
    var onTimeUpdate: ((Double, Bool) -> Void)? // (seconds, updateProgressUI)
    var onPlayingChanged: ((Bool) -> Void)?
    var onTrackAdvancedGaplessly: ((NativeTrackPlaybackMeta, Double) -> Void)?
    var onEnded: ((Double, Double) -> Void)? // (elapsed, duration)
    var onError: ((String) -> Void)?
    var onNextCommand: (() -> Void)?
    var onPreviousCommand: (() -> Void)?

    private override init() {
        super.init()
        cleanupOrphanedPreloadFiles()
        setupAudioSessionObservers()
        setupRemoteCommands()
    }

    var isCurrentlyPlaying: Bool {
        guard let player else { return false }
        return player.rate > 0 || player.timeControlStatus == .playing
    }

    var currentElapsedSeconds: Double {
        if let pending = pendingSeekPosition {
            return pending
        }
        if let recent = recentSeekTarget {
            let age = CACurrentMediaTime() - recent.timestamp
            if age < 0.6 {
                return recent.time + (isCurrentlyPlaying ? age : 0)
            }
        }
        let ct = player?.currentTime().seconds ?? 0
        return ct.isNaN ? 0 : ct
    }

    var hasPendingSeek: Bool {
        if pendingSeekPosition != nil { return true }
        if let recent = recentSeekTarget, (CACurrentMediaTime() - recent.timestamp) < 0.6 {
            return true
        }
        return false
    }

    func liveCurrentTime() -> Double {
        currentElapsedSeconds
    }

    /// Direct, zero-lag playback clock read from AVQueuePlayer for 60-120 fps word-synced lyrics.
    var exactPlaybackSeconds: Double {
        if let recent = recentSeekTarget {
            let age = CACurrentMediaTime() - recent.timestamp
            if age < 0.18 {
                let raw = player?.currentTime().seconds ?? recent.time
                if raw.isNaN || abs(raw - recent.time) > 0.35 {
                    return recent.time + (isCurrentlyPlaying ? age : 0)
                }
            }
            recentSeekTarget = nil
        }
        if let pending = pendingSeekPosition {
            return pending
        }
        guard let player else { return 0 }
        let ct = player.currentTime().seconds
        return (ct.isNaN || ct < 0) ? 0 : ct
    }

    // MARK: - Audio Session & Remote Commands

    private func setupAudioSessionObservers() {
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAudioInterruption(_:)),
            name: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance()
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleRouteChange(_:)),
            name: AVAudioSession.routeChangeNotification,
            object: AVAudioSession.sharedInstance()
        )
    }

    @objc nonisolated private func handleAudioInterruption(_ notification: Notification) {
        guard let info = notification.userInfo,
              let typeValue = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeValue) else { return }
        let optionsValue = info[AVAudioSessionInterruptionOptionKey] as? UInt

        Task { @MainActor [weak self] in
            guard let self else { return }
            switch type {
            case .began:
                self.player?.pause()
                self.onPlayingChanged?(false)
                self.updateNowPlayingInfo(rate: 0.0)
            case .ended:
                guard let optionsValue else { return }
                let options = AVAudioSession.InterruptionOptions(rawValue: optionsValue)
                if options.contains(.shouldResume) {
                    try? AVAudioSession.sharedInstance().setActive(true)
                    self.player?.play()
                    self.onPlayingChanged?(true)
                    self.updateNowPlayingInfo(rate: 1.0)
                }
            @unknown default:
                break
            }
        }
    }

    @objc nonisolated private func handleRouteChange(_ notification: Notification) {
        guard let info = notification.userInfo,
              let reasonValue = info[AVAudioSessionRouteChangeReasonKey] as? UInt,
              let reason = AVAudioSession.RouteChangeReason(rawValue: reasonValue) else { return }

        if reason == .oldDeviceUnavailable {
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.player?.pause()
                self.onPlayingChanged?(false)
                self.updateNowPlayingInfo(rate: 0.0)
            }
        }
    }

    private func setupRemoteCommands() {
        let commandCenter = MPRemoteCommandCenter.shared()

        commandCenter.playCommand.removeTarget(nil)
        commandCenter.pauseCommand.removeTarget(nil)
        commandCenter.togglePlayPauseCommand.removeTarget(nil)
        commandCenter.nextTrackCommand.removeTarget(nil)
        commandCenter.previousTrackCommand.removeTarget(nil)
        commandCenter.changePlaybackPositionCommand.removeTarget(nil)

        commandCenter.playCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.play()
                if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
                    ListeningPartyManager.shared.sendPlay(position: self.liveCurrentTime())
                }
            }
            return .success
        }

        commandCenter.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.pause()
                if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
                    ListeningPartyManager.shared.sendPause(position: self.liveCurrentTime())
                }
            }
            return .success
        }

        commandCenter.togglePlayPauseCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                let willPlay = !self.isCurrentlyPlaying
                self.togglePlayPause()
                if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
                    if willPlay {
                        ListeningPartyManager.shared.sendPlay(position: self.liveCurrentTime())
                    } else {
                        ListeningPartyManager.shared.sendPause(position: self.liveCurrentTime())
                    }
                }
            }
            return .success
        }

        commandCenter.nextTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.onNextCommand?()
            }
            return .success
        }

        commandCenter.previousTrackCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                let currentSeconds = self.currentElapsedSeconds
                if currentSeconds > 3.0 {
                    self.seek(to: 0.0)
                    if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
                        ListeningPartyManager.shared.sendSeek(position: 0.0, isPlaying: self.isCurrentlyPlaying)
                    }
                } else {
                    self.onPreviousCommand?()
                }
            }
            return .success
        }

        commandCenter.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let positionEvent = event as? MPChangePlaybackPositionCommandEvent else {
                return .commandFailed
            }
            let targetTime = positionEvent.positionTime
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.seek(to: targetTime)
                if ListeningPartyManager.shared.isConnected && !ListeningPartyManager.shared.isApplyingRemote {
                    ListeningPartyManager.shared.sendSeek(position: targetTime, isPlaying: self.isCurrentlyPlaying)
                }
            }
            return .success
        }
    }

    // MARK: - Playback Controls

    func loadTrack(
        url: URL,
        meta: NativeTrackPlaybackMeta,
        autoPlay: Bool,
        seekTo: Double? = nil,
        liveSeekResolver: (@MainActor () -> Double?)? = nil
    ) {
        isManuallyChangingItem = true
        defer { isManuallyChangingItem = false }

        artworkGeneration += 1
        currentMeta = meta
        currentDuration = meta.duration
        let validSeek = (seekTo != nil && seekTo!.isFinite && seekTo! > 0) ? seekTo : nil
        pendingSeekPosition = validSeek
        shouldPlayAfterPendingSeek = autoPlay
        recentSeekTarget = nil
        uiTimeTickCount = 0

        // Consume matching standby pre-buffered item before teardown
        var reusedStandbyItem: AVPlayerItem? = nil
        var reusedStandbyTempURL: URL? = nil
        if standbyTrackId == meta.trackId,
           let cached = standbyPlayerItem,
           cached.status != .failed {
            reusedStandbyItem = cached
            reusedStandbyTempURL = standbyTempFileURL
            standbyGeneration += 1
            standbyDownloadTask?.cancel()
            standbyDownloadTask = nil
            standbyTrackId = nil
            standbyPlayerItem = nil
            standbyTempFileURL = nil
        } else {
            clearStandbyPreload()
        }

        teardownPlayer()

        let playerItem: AVPlayerItem
        if let reused = reusedStandbyItem {
            playerItem = reused
            if let tempURL = reusedStandbyTempURL {
                preloadTempFileURLs[ObjectIdentifier(playerItem)] = tempURL
            }
        } else {
            let (createdItem, _) = createPlayerItem(url: url, suffix: meta.suffix)
            playerItem = createdItem
        }
        metadataMap[ObjectIdentifier(playerItem)] = meta

        let queuePlayer = AVQueuePlayer(playerItem: playerItem)
        queuePlayer.automaticallyWaitsToMinimizeStalling = true
        self.player = queuePlayer
        attachAudioMixIfNeeded(to: playerItem, meta: meta)

        if autoPlay {
            try? AVAudioSession.sharedInstance().setActive(true)
        }

        if autoPlay && validSeek == nil {
            queuePlayer.play()
            updateNowPlayingInfo(elapsed: 0.0, rate: 1.0)
            onPlayingChanged?(true)
        } else {
            updateNowPlayingInfo(elapsed: validSeek ?? 0.0, rate: 0.0)
            onPlayingChanged?(autoPlay)
        }

        if !meta.coverUrl.isEmpty {
            fetchArtwork(urlString: meta.coverUrl)
        }

        let itemId = ObjectIdentifier(playerItem)
        let statusObserver = playerItem.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                if item.status == .readyToPlay, self.player?.currentItem === item {
                    let readyId = ObjectIdentifier(item)
                    guard !self.readyHandledItemIds.contains(readyId) else { return }
                    self.readyHandledItemIds.insert(readyId)

                    let rawDur = CMTimeGetSeconds(item.duration)
                    let dur = (!rawDur.isNaN && rawDur > 0) ? rawDur : self.currentDuration
                    if dur > 0 {
                        self.currentDuration = dur
                    }

                    let resolvedLiveSeek = liveSeekResolver?()
                    let targetSeek: Double?
                    if let pending = self.pendingSeekPosition {
                        targetSeek = (resolvedLiveSeek != nil && resolvedLiveSeek!.isFinite && resolvedLiveSeek! > 0) ? resolvedLiveSeek : pending
                    } else if let fresh = resolvedLiveSeek, fresh.isFinite && fresh > 0 {
                        targetSeek = fresh
                    } else {
                        targetSeek = nil
                    }

                    if let targetSeek {
                        let clampedTarget = max(0, self.currentDuration > 0 ? min(targetSeek, max(0, self.currentDuration - 0.15)) : targetSeek)
                        let cmTime = CMTime(seconds: clampedTarget, preferredTimescale: 1000)
                        let tol = liveSeekResolver != nil ? CMTime(seconds: 0.15, preferredTimescale: 1000) : .zero
                        self.recentSeekTarget = (clampedTarget, CACurrentMediaTime())
                        self.player?.seek(to: cmTime, toleranceBefore: tol, toleranceAfter: tol) { [weak self] _ in
                            Task { @MainActor [weak self] in
                                guard let self, self.player?.currentItem === item else { return }
                                self.pendingSeekPosition = nil
                                self.recentSeekTarget = nil
                                if self.shouldPlayAfterPendingSeek {
                                    self.shouldPlayAfterPendingSeek = false
                                    self.play()
                                }
                                self.updateNowPlayingInfo(elapsed: clampedTarget)
                                self.onTimeUpdate?(clampedTarget, true)
                                self.onReady?(self.currentDuration)
                            }
                        }
                    } else {
                        self.pendingSeekPosition = nil
                        if self.shouldPlayAfterPendingSeek && !self.isCurrentlyPlaying {
                            self.shouldPlayAfterPendingSeek = false
                            self.play()
                        } else {
                            self.shouldPlayAfterPendingSeek = false
                        }
                        self.updateNowPlayingInfo()
                        self.onReady?(self.currentDuration)
                    }
                } else if item.status == .failed {
                    self.handleActiveItemFailure(item, message: item.error?.localizedDescription ?? "Playback failed")
                }
            }
        }
        playerItemStatusObservers[itemId] = statusObserver

        let uiInterval = CMTime(seconds: 0.05, preferredTimescale: CMTimeScale(NSEC_PER_SEC))
        uiTimeObserverToken = queuePlayer.addPeriodicTimeObserver(forInterval: uiInterval, queue: .main) { [weak self] time in
            Task { @MainActor [weak self] in
                guard let self, self.pendingSeekPosition == nil else { return }
                let ct = CMTimeGetSeconds(time)
                if !ct.isNaN && ct >= 0 {
                    self.uiTimeTickCount += 1
                    let updateProgress = (self.uiTimeTickCount % 5 == 0)
                    self.onTimeUpdate?(ct, updateProgress)
                }
            }
        }

        timeControlStatusObserver = queuePlayer.observe(\.timeControlStatus, options: [.new]) { [weak self] observedPlayer, _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                if observedPlayer.timeControlStatus != .waitingToPlayAtSpecifiedRate {
                    let playing = observedPlayer.timeControlStatus == .playing
                    if !playing && self.shouldPlayAfterPendingSeek {
                        return
                    }
                    self.onPlayingChanged?(playing)
                }
            }
        }

        currentItemObserver = queuePlayer.observe(\.currentItem, options: [.new, .old]) { [weak self] _, change in
            let oldItem = change.oldValue as? AVPlayerItem
            let newItem = change.newValue as? AVPlayerItem
            Task { @MainActor [weak self] in
                guard let self else { return }
                if self.isManuallyChangingItem { return }
                var oldItemFailed = false
                if let oldItem {
                    let oldId = ObjectIdentifier(oldItem)
                    if oldItem.status == .failed || oldItem.error != nil || self.failedItemIds.contains(oldId) {
                        oldItemFailed = true
                    }
                    self.cleanupPlayerItem(oldItem)
                }
                if oldItemFailed { return }
                if let newItem, let nextMeta = self.metadataMap[ObjectIdentifier(newItem)] {
                    let rawDur = CMTimeGetSeconds(newItem.duration)
                    let effectiveDur = (!rawDur.isNaN && rawDur > 0) ? rawDur : nextMeta.duration

                    self.currentMeta = nextMeta
                    self.currentDuration = effectiveDur
                    self.artworkGeneration += 1
                    self.updateNowPlayingInfo(elapsed: 0.0, rate: 1.0)
                    if !nextMeta.coverUrl.isEmpty {
                        self.fetchArtwork(urlString: nextMeta.coverUrl)
                    }
                    self.onTrackAdvancedGaplessly?(nextMeta, effectiveDur)
                }
            }
        }

        NotificationCenter.default.addObserver(self, selector: #selector(playerItemDidReachEnd(_:)), name: .AVPlayerItemDidPlayToEndTime, object: playerItem)
        NotificationCenter.default.addObserver(self, selector: #selector(playerItemFailedToPlay(_:)), name: .AVPlayerItemFailedToPlayToEndTime, object: playerItem)
    }

    var hasActiveItem: Bool {
        player?.currentItem != nil
    }

    var isItemReadyForPlayback: Bool {
        player?.currentItem?.status == .readyToPlay
    }

    func setPlaybackRate(_ rate: Float) {
        guard let player, rate.isFinite, rate > 0 else { return }
        if player.timeControlStatus == .playing || player.rate > 0 {
            if abs(player.rate - rate) > 0.005 {
                player.rate = rate
            }
        }
    }

    func play() {
        guard let player, player.currentItem != nil else { return }
        try? AVAudioSession.sharedInstance().setActive(true)
        if pendingSeekPosition != nil, player.currentItem?.status != .readyToPlay {
            shouldPlayAfterPendingSeek = true
            onPlayingChanged?(true)
            return
        }
        shouldPlayAfterPendingSeek = false
        player.play()
        if abs(player.rate - 1.0) > 0.005 {
            player.rate = 1.0
        }
        updateNowPlayingInfo(rate: 1.0)
        onPlayingChanged?(true)
    }

    func pause() {
        shouldPlayAfterPendingSeek = false
        player?.pause()
        updateNowPlayingInfo(rate: 0.0)
        onPlayingChanged?(false)
    }

    func togglePlayPause() {
        guard let player, player.currentItem != nil else { return }
        if shouldPlayAfterPendingSeek {
            pause()
            return
        }
        if player.timeControlStatus == .paused || player.rate == 0 {
            play()
        } else {
            pause()
        }
    }

    func seek(to seconds: Double, relaxedTolerance: Bool = false, playAfterSeek: Bool = false) {
        guard let player, seconds.isFinite else { return }
        let clamped = max(0, seconds)
        recentSeekTarget = (clamped, CACurrentMediaTime())
        if player.currentItem?.status != .readyToPlay {
            pendingSeekPosition = clamped
            if playAfterSeek {
                shouldPlayAfterPendingSeek = true
            }
            updateNowPlayingInfo(elapsed: clamped)
            onTimeUpdate?(clamped, true)
            return
        }
        pendingSeekPosition = nil
        let cmTime = CMTime(seconds: clamped, preferredTimescale: 1000)
        let tol = relaxedTolerance ? CMTime(seconds: 0.15, preferredTimescale: 1000) : .zero
        player.seek(to: cmTime, toleranceBefore: tol, toleranceAfter: tol) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.player === player else { return }
                self.recentSeekTarget = nil
                self.updateNowPlayingInfo(elapsed: clamped)
                self.onTimeUpdate?(clamped, true)
                if playAfterSeek {
                    self.play()
                }
            }
        }
    }

    func stopAndClear() {
        isManuallyChangingItem = true
        defer { isManuallyChangingItem = false }
        pendingSeekPosition = nil
        shouldPlayAfterPendingSeek = false
        recentSeekTarget = nil
        clearStandbyPreload()
        teardownPlayer()
        currentMeta = nil
        currentDuration = 0
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        onPlayingChanged?(false)
    }

    // MARK: - Party Standby Preloading (pre-warms next track without auto-advancing)

    func clearStandbyPreload() {
        standbyGeneration += 1
        standbyDownloadTask?.cancel()
        standbyDownloadTask = nil
        standbyTrackId = nil
        standbyPlayerItem = nil
        if let tempURL = standbyTempFileURL {
            standbyTempFileURL = nil
            try? FileManager.default.removeItem(at: tempURL)
        }
    }

    func preloadStandby(url: URL, meta: NativeTrackPlaybackMeta) {
        if standbyTrackId == meta.trackId, let existing = standbyPlayerItem, existing.status != .failed {
            return
        }
        clearStandbyPreload()
        standbyGeneration += 1
        let expectedGen = standbyGeneration

        let urlStr = url.absoluteString
        let isTranscodedStream = urlStr.contains("maxBitRate=") || urlStr.contains("format=mp3")
        if url.isFileURL || !isTranscodedStream {
            let (item, asset) = createPlayerItem(url: url, suffix: meta.suffix)
            standbyTrackId = meta.trackId
            standbyPlayerItem = item
            Task.detached(priority: .utility) {
                _ = try? await asset.load(.isPlayable, .duration)
            }
            return
        }

        var request = URLRequest(url: url)
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        let task = URLSession.shared.downloadTask(with: request) { [weak self] tempLocation, response, error in
            guard error == nil,
                  let tempLocation,
                  let httpResponse = response as? HTTPURLResponse,
                  (200..<300).contains(httpResponse.statusCode) else {
                return
            }
            let fm = FileManager.default
            if let attrs = try? fm.attributesOfItem(atPath: tempLocation.path),
               let fileSize = attrs[.size] as? UInt64,
               fileSize == 0 {
                return
            }
            let destURL = fm.temporaryDirectory.appendingPathComponent("jam_preload_\(UUID().uuidString).mp3")
            do {
                if fm.fileExists(atPath: destURL.path) {
                    try fm.removeItem(at: destURL)
                }
                try fm.moveItem(at: tempLocation, to: destURL)
            } catch {
                return
            }
            let validationAsset = AVURLAsset(url: destURL, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
            Task { [weak self] in
                let isPlayable = (try? await validationAsset.load(.isPlayable)) ?? false
                let durationCM = (try? await validationAsset.load(.duration)) ?? .invalid
                let loadedDur = CMTimeGetSeconds(durationCM)
                let validDuration = !loadedDur.isNaN && loadedDur > 0 && (meta.isPreview || meta.duration <= 10 || loadedDur >= meta.duration * 0.90)

                await MainActor.run { [weak self] in
                    guard let self,
                          isPlayable,
                          validDuration,
                          self.standbyGeneration == expectedGen else {
                        try? FileManager.default.removeItem(at: destURL)
                        return
                    }
                    self.standbyDownloadTask = nil
                    let (item, asset) = self.createPlayerItem(url: destURL, suffix: "mp3")
                    self.standbyTrackId = meta.trackId
                    self.standbyPlayerItem = item
                    self.standbyTempFileURL = destURL
                    Task.detached(priority: .utility) {
                        _ = try? await asset.load(.isPlayable, .duration)
                    }
                }
            }
        }
        standbyDownloadTask = task
        task.resume()
    }

    // MARK: - Gapless Preloading (with all 3 transcoded safeguards)

    func clearPreloadedNext() {
        preloadGeneration += 1
        preloadDownloadTask?.cancel()
        preloadDownloadTask = nil
        if let queuePlayer = player {
            for item in queuePlayer.items().dropFirst() {
                cleanupPlayerItem(item)
                queuePlayer.remove(item)
            }
        }
    }

    func preloadNext(url: URL, meta: NativeTrackPlaybackMeta) {
        guard let queuePlayer = player, queuePlayer.currentItem != nil else { return }

        preloadGeneration += 1
        let expectedGeneration = preloadGeneration
        preloadDownloadTask?.cancel()
        preloadDownloadTask = nil

        if queuePlayer.items().count > 1 {
            for item in queuePlayer.items().dropFirst() {
                cleanupPlayerItem(item)
                queuePlayer.remove(item)
            }
        }

        let urlStr = url.absoluteString
        let isTranscodedStream = urlStr.contains("maxBitRate=") || urlStr.contains("format=mp3")
        if url.isFileURL || !isTranscodedStream {
            enqueuePreloadedItem(url: url, suffix: meta.suffix, isLocalTempFile: false, queuePlayer: queuePlayer, metadata: meta)
            return
        }

        let currentElapsed = CMTimeGetSeconds(queuePlayer.currentTime())
        let startDelay: TimeInterval = (currentElapsed.isNaN || currentElapsed < 2.0) ? 2.0 : 0.0

        let startDownload: () -> Void = { [weak self] in
            guard let self,
                  self.preloadGeneration == expectedGeneration,
                  let currentQueuePlayer = self.player,
                  currentQueuePlayer.currentItem != nil else {
                return
            }

            var request = URLRequest(url: url)
            request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")

            let task = URLSession.shared.downloadTask(with: request) { [weak self] tempLocation, response, error in
                guard error == nil,
                      let tempLocation,
                      let httpResponse = response as? HTTPURLResponse,
                      (200..<300).contains(httpResponse.statusCode) else {
                    return
                }

                let fm = FileManager.default
                if let attrs = try? fm.attributesOfItem(atPath: tempLocation.path),
                   let fileSize = attrs[.size] as? UInt64,
                   fileSize == 0 {
                    return
                }

                let mime = (httpResponse.mimeType ?? "").lowercased()
                let fileExtension: String
                if isTranscodedStream || mime == "audio/mpeg" || mime == "audio/mp3" {
                    fileExtension = "mp3"
                } else if mime == "audio/flac" || mime == "audio/x-flac" {
                    fileExtension = "flac"
                } else if mime == "audio/mp4" || mime == "audio/x-m4a" || mime == "audio/aac" {
                    fileExtension = "m4a"
                } else if mime == "audio/wav" || mime == "audio/x-wav" {
                    fileExtension = "wav"
                } else if mime == "audio/ogg" || mime == "application/ogg" {
                    fileExtension = "ogg"
                } else {
                    let cleanSuffix = meta.suffix.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
                    fileExtension = cleanSuffix.isEmpty ? "mp3" : cleanSuffix
                }

                let destURL = fm.temporaryDirectory.appendingPathComponent("jam_preload_\(UUID().uuidString).\(fileExtension)")
                do {
                    if fm.fileExists(atPath: destURL.path) {
                        try fm.removeItem(at: destURL)
                    }
                    try fm.moveItem(at: tempLocation, to: destURL)
                } catch {
                    return
                }

                let validationAsset = AVURLAsset(url: destURL, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
                Task { [weak self] in
                    let isPlayable = (try? await validationAsset.load(.isPlayable)) ?? false
                    let durationCM = (try? await validationAsset.load(.duration)) ?? .invalid
                    let loadedDur = CMTimeGetSeconds(durationCM)
                    let validDuration = !loadedDur.isNaN && loadedDur > 0 && (meta.isPreview || meta.duration <= 10 || loadedDur >= meta.duration * 0.90)

                    await MainActor.run { [weak self] in
                        guard let self,
                              isPlayable,
                              validDuration,
                              self.preloadGeneration == expectedGeneration,
                              let activeQueuePlayer = self.player,
                              activeQueuePlayer.currentItem != nil else {
                            try? FileManager.default.removeItem(at: destURL)
                            return
                        }
                        self.preloadDownloadTask = nil
                        self.enqueuePreloadedItem(url: destURL, suffix: fileExtension, isLocalTempFile: true, queuePlayer: activeQueuePlayer, metadata: meta)
                    }
                }
            }
            self.preloadDownloadTask = task
            task.resume()
        }

        if startDelay > 0 {
            DispatchQueue.main.asyncAfter(deadline: .now() + startDelay) {
                Task { @MainActor in
                    startDownload()
                }
            }
        } else {
            startDownload()
        }
    }

    private func enqueuePreloadedItem(url: URL, suffix: String, isLocalTempFile: Bool, queuePlayer: AVQueuePlayer, metadata: NativeTrackPlaybackMeta) {
        if queuePlayer.items().count > 1 {
            for item in queuePlayer.items().dropFirst() {
                cleanupPlayerItem(item)
                queuePlayer.remove(item)
            }
        }

        let (playerItem, asset) = createPlayerItem(url: url, suffix: suffix)
        let itemId = ObjectIdentifier(playerItem)
        if isLocalTempFile {
            preloadTempFileURLs[itemId] = url
        }
        metadataMap[itemId] = metadata

        let statusObserver = playerItem.observe(\.status, options: [.new]) { [weak self] item, _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                if item.status == .readyToPlay, self.player?.currentItem === item {
                    let dur = CMTimeGetSeconds(item.duration)
                    if !dur.isNaN && dur > 0 {
                        self.currentDuration = dur
                        self.updateNowPlayingInfo()
                        self.onReady?(dur)
                    }
                } else if item.status == .failed {
                    if self.player?.currentItem === item {
                        self.handleActiveItemFailure(item, message: item.error?.localizedDescription ?? "Playback failed")
                    } else {
                        self.player?.remove(item)
                        self.cleanupPlayerItem(item)
                    }
                }
            }
        }
        playerItemStatusObservers[itemId] = statusObserver

        NotificationCenter.default.addObserver(self, selector: #selector(playerItemDidReachEnd(_:)), name: .AVPlayerItemDidPlayToEndTime, object: playerItem)
        NotificationCenter.default.addObserver(self, selector: #selector(playerItemFailedToPlay(_:)), name: .AVPlayerItemFailedToPlayToEndTime, object: playerItem)

        Task.detached(priority: .utility) {
            _ = try? await asset.load(.isPlayable, .duration)
        }

        queuePlayer.insert(playerItem, after: nil)
        attachAudioMixIfNeeded(to: playerItem, meta: metadata)
    }

    // MARK: - Real-Time Audio DSP Tap Attachment

    func refreshAudioMixes() {
        guard let items = player?.items() else { return }
        let active = AudioDSPSettingsStore.shared.snapshot().isProcessingActive
        for item in items {
            if !active {
                if item.audioMix != nil {
                    item.audioMix = nil
                }
            } else if item.audioMix == nil, let meta = metadataMap[ObjectIdentifier(item)] {
                attachAudioMixIfNeeded(to: item, meta: meta)
            }
        }
    }

    private func attachAudioMixIfNeeded(to item: AVPlayerItem, meta: NativeTrackPlaybackMeta) {
        guard AudioDSPSettingsStore.shared.snapshot().isProcessingActive else {
            if item.audioMix != nil {
                item.audioMix = nil
            }
            return
        }
        guard item.audioMix == nil else { return }
        let asset = item.asset
        let rg = meta.replayGain

        Task { [weak self, weak item] in
            guard let tracks = try? await asset.loadTracks(withMediaType: .audio),
                  let audioTrack = tracks.first else {
                return
            }
            await MainActor.run { [weak self, weak item] in
                guard let self,
                      let item,
                      AudioDSPSettingsStore.shared.snapshot().isProcessingActive,
                      let playerItems = self.player?.items(),
                      playerItems.contains(where: { $0 === item }),
                      item.audioMix == nil else {
                    return
                }
                if let mix = AudioDSPFactory.makeAudioMix(for: audioTrack, replayGain: rg) {
                    item.audioMix = mix
                }
            }
        }
    }

    // MARK: - Item Creation, Now Playing & Cleanup

    private func createPlayerItem(url: URL, suffix: String) -> (AVPlayerItem, AVURLAsset) {
        let urlStr = url.absoluteString
        let isTranscodedMP3 = urlStr.contains("maxBitRate=") || urlStr.contains("format=mp3")
        let isALAC = urlStr.contains("format=alac")
        let lowerSuffix = isTranscodedMP3 ? "mp3" : (isALAC ? "m4a" : suffix.lowercased())

        var mimeType = "audio/flac"
        if lowerSuffix == "mp3" {
            mimeType = "audio/mpeg"
        } else if lowerSuffix == "m4a" || lowerSuffix == "mp4" || lowerSuffix == "aac" {
            mimeType = "audio/mp4"
        } else if lowerSuffix == "wav" {
            mimeType = "audio/wav"
        } else if lowerSuffix == "ogg" || lowerSuffix == "oga" {
            mimeType = "audio/ogg"
        }

        var options: [String: Any] = [
            AVURLAssetPreferPreciseDurationAndTimingKey: true
        ]
        if !url.isFileURL {
            options["AVURLAssetOutOfBandMIMETypeKey"] = mimeType
            options["AVURLAssetOverrideMIMETypeKey"] = mimeType
        }

        let asset = AVURLAsset(url: url, options: options)
        let playerItem = AVPlayerItem(asset: asset)
        playerItem.preferredForwardBufferDuration = 600
        playerItem.canUseNetworkResourcesForLiveStreamingWhilePaused = true

        return (playerItem, asset)
    }

    func updateNowPlayingInfo(elapsed: Double? = nil, rate: Float? = nil) {
        guard let meta = currentMeta else { return }
        var nowPlayingInfo = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [String: Any]()
        nowPlayingInfo[MPMediaItemPropertyTitle] = meta.title
        nowPlayingInfo[MPMediaItemPropertyArtist] = meta.artist
        nowPlayingInfo[MPMediaItemPropertyAlbumTitle] = meta.album

        if currentDuration > 0 {
            nowPlayingInfo[MPMediaItemPropertyPlaybackDuration] = currentDuration
        } else if let duration = player?.currentItem?.duration.seconds, !duration.isNaN {
            nowPlayingInfo[MPMediaItemPropertyPlaybackDuration] = duration
        }

        let currentElapsed = elapsed ?? (player?.currentTime().seconds ?? 0.0)
        nowPlayingInfo[MPNowPlayingInfoPropertyElapsedPlaybackTime] = currentElapsed.isNaN ? 0.0 : currentElapsed

        let currentRate = rate ?? (player?.rate ?? 0.0)
        nowPlayingInfo[MPNowPlayingInfoPropertyPlaybackRate] = currentRate

        MPNowPlayingInfoCenter.default().nowPlayingInfo = nowPlayingInfo
    }

    private func fetchArtwork(urlString: String) {
        guard let url = URL(string: urlString) else { return }
        let expectedGeneration = artworkGeneration
        Task { [weak self] in
            guard let image = await JamImageCache.shared.loadImage(from: url) else { return }
            guard let self, self.artworkGeneration == expectedGeneration else { return }
            let artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
            var nowPlayingInfo = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [String: Any]()
            nowPlayingInfo[MPMediaItemPropertyArtwork] = artwork
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nowPlayingInfo
        }
    }

    @objc nonisolated private func playerItemDidReachEnd(_ notification: Notification) {
        let endedItem = notification.object as? AVPlayerItem
        Task { @MainActor [weak self] in
            guard let self, let endedItem, let player = self.player else { return }
            let items = player.items()
            if items.count > 1 && items.first === endedItem {
                return
            }
            if let current = player.currentItem, current !== endedItem {
                return
            }
            let elapsed = self.currentElapsedSeconds
            let duration = self.currentDuration
            self.onPlayingChanged?(false)
            self.onEnded?(elapsed, duration)
        }
    }

    @objc nonisolated private func playerItemFailedToPlay(_ notification: Notification) {
        let failedItem = notification.object as? AVPlayerItem
        Task { @MainActor [weak self] in
            guard let self, let failedItem else { return }
            guard let player = self.player, player.currentItem == nil || player.currentItem === failedItem else {
                self.player?.remove(failedItem)
                self.cleanupPlayerItem(failedItem)
                return
            }
            self.handleActiveItemFailure(failedItem, message: failedItem.error?.localizedDescription ?? "Failed to play to end time")
        }
    }

    private func handleActiveItemFailure(_ failedItem: AVPlayerItem, message: String) {
        let failedId = ObjectIdentifier(failedItem)
        failedItemIds.insert(failedId)
        if let queuePlayer = player {
            isManuallyChangingItem = true
            defer { isManuallyChangingItem = false }
            queuePlayer.pause()
            for queuedItem in queuePlayer.items() where queuedItem !== failedItem {
                cleanupPlayerItem(queuedItem)
                queuePlayer.remove(queuedItem)
            }
        }
        onPlayingChanged?(false)
        onError?(message)
    }

    private func cleanupPlayerItem(_ item: AVPlayerItem) {
        let id = ObjectIdentifier(item)
        playerItemStatusObservers.removeValue(forKey: id)
        metadataMap.removeValue(forKey: id)
        failedItemIds.remove(id)
        readyHandledItemIds.remove(id)
        if let fileURL = preloadTempFileURLs.removeValue(forKey: id) {
            try? FileManager.default.removeItem(at: fileURL)
        }
        NotificationCenter.default.removeObserver(self, name: .AVPlayerItemDidPlayToEndTime, object: item)
        NotificationCenter.default.removeObserver(self, name: .AVPlayerItemFailedToPlayToEndTime, object: item)
    }

    private func teardownPlayer() {
        preloadGeneration += 1
        preloadDownloadTask?.cancel()
        preloadDownloadTask = nil
        for fileURL in preloadTempFileURLs.values {
            try? FileManager.default.removeItem(at: fileURL)
        }
        preloadTempFileURLs.removeAll()
        if let uiToken = uiTimeObserverToken {
            player?.removeTimeObserver(uiToken)
            uiTimeObserverToken = nil
        }
        player?.pause()
        player?.replaceCurrentItem(with: nil)
        player = nil
        uiTimeTickCount = 0
        playerItemStatusObservers.removeAll()
        metadataMap.removeAll()
        failedItemIds.removeAll()
        readyHandledItemIds.removeAll()
        timeControlStatusObserver?.invalidate()
        timeControlStatusObserver = nil
        currentItemObserver?.invalidate()
        currentItemObserver = nil
        NotificationCenter.default.removeObserver(self, name: .AVPlayerItemDidPlayToEndTime, object: nil)
        NotificationCenter.default.removeObserver(self, name: .AVPlayerItemFailedToPlayToEndTime, object: nil)
    }

    private func cleanupOrphanedPreloadFiles() {
        let fm = FileManager.default
        let tempDir = fm.temporaryDirectory
        guard let files = try? fm.contentsOfDirectory(at: tempDir, includingPropertiesForKeys: nil) else { return }
        for file in files where file.lastPathComponent.hasPrefix("jam_preload_") {
            try? fm.removeItem(at: file)
        }
    }
}
