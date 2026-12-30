import Foundation
import Observation
import UIKit

struct PartyMember: Identifiable, Hashable, Codable {
    let id: String
    let name: String
    let platform: String
    let joinedAt: Double
}

struct PartyTrackDTO: Codable, Hashable {
    let id: String
    let title: String
    let artist: String
    let album: String
    let duration: Double
    let suffix: String?
    let coverUrl: String?
    let streamUrl: String?
    let addedBy: String?
}

struct PartyRoomStateDTO: Codable {
    let roomId: String
    let version: Int
    let queue: [PartyTrackDTO]
    let qIdx: Int
    let isPlaying: Bool
    let position: Double
    let updatedAt: Double
    let repeatMode: String?
}

@Observable
@MainActor
final class ListeningPartyManager {
    static let shared = ListeningPartyManager()

    private static let displayNameKey = "jam_native_party_display_name"

    // MARK: - Observable State

    var roomId: String = ""
    var peerId: String = ""
    var isConnected: Bool = false
    var showSyncingBadge: Bool = false
    var isConnecting: Bool = false
    var members: [PartyMember] = []
    var errorMessage: String? = nil
    var remoteScrubPosition: Double? = nil
    var pendingInviteCode: String? = nil

    var displayName: String = {
        let saved = UserDefaults.standard.string(forKey: ListeningPartyManager.displayNameKey)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !saved.isEmpty { return saved }
        let deviceName = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
        return deviceName.isEmpty ? "iPhone" : String(deviceName.prefix(28))
    }() {
        didSet {
            let trimmed = String(displayName.trimmingCharacters(in: .whitespacesAndNewlines).prefix(28))
            if !trimmed.isEmpty {
                UserDefaults.standard.set(trimmed, forKey: Self.displayNameKey)
            }
        }
    }

    var isInParty: Bool {
        !roomId.isEmpty
    }

    var isRemoteScrubbing: Bool {
        remoteScrubPosition != nil && Date().timeIntervalSince1970 < remoteScrubExpiresAt
    }

    var cleanDisplayName: String {
        let trimmed = displayName
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        return trimmed.isEmpty ? "Listener" : String(trimmed.prefix(28))
    }

    // MARK: - Internal Sync State

    @ObservationIgnored var isApplyingRemote: Bool = false
    @ObservationIgnored private var wsTask: URLSessionWebSocketTask? = nil
    @ObservationIgnored private var receiveTask: Task<Void, Never>? = nil
    @ObservationIgnored private var pingTask: Task<Void, Never>? = nil
    @ObservationIgnored private var driftTask: Task<Void, Never>? = nil
    @ObservationIgnored private var reconnectTask: Task<Void, Never>? = nil
    @ObservationIgnored private var disconnectBadgeTask: Task<Void, Never>? = nil
    @ObservationIgnored private var queueBroadcastTask: Task<Void, Never>? = nil
    @ObservationIgnored private var scrubThrottleTask: Task<Void, Never>? = nil
    @ObservationIgnored private var remoteScrubClearTask: Task<Void, Never>? = nil
    @ObservationIgnored private var trackEndedWatchdogTask: Task<Void, Never>? = nil

    @ObservationIgnored private var manualLeave: Bool = false
    @ObservationIgnored private var seedOnConnect: Bool = false
    @ObservationIgnored private var reconnectAttempt: Int = 0
    @ObservationIgnored private var clockOffsetMs: Double = 0
    @ObservationIgnored private var bestRttMs: Double = .infinity
    @ObservationIgnored private var roomState: PartyRoomStateDTO? = nil
    @ObservationIgnored private var stateVersion: Int = 0
    @ObservationIgnored private var lastScrubSentAt: TimeInterval = 0
    @ObservationIgnored private var pendingScrubPos: Double? = nil
    @ObservationIgnored private var remoteScrubExpiresAt: TimeInterval = 0
    @ObservationIgnored private var syncCooldownUntil: TimeInterval = 0

    private let wsSession: URLSession

    private init() {
        let config = URLSessionConfiguration.default
        config.waitsForConnectivity = true
        self.wsSession = URLSession(configuration: config)
    }

    // MARK: - Public Lifecycle

    func createRoom() async {
        errorMessage = nil
        isConnecting = true
        do {
            let newCode = try await JamAPIClient.shared.createPartyRoom()
            isConnecting = false
            connect(roomCode: newCode, shouldSeed: true, isReconnect: false)
        } catch {
            isConnecting = false
            errorMessage = "Failed to create room. Check your connection and try again."
        }
    }

    func joinRoom(code: String) {
        let clean = Self.normalizeCode(code)
        guard clean.count >= 4 else {
            errorMessage = "Enter a valid room code (at least 4 characters)."
            return
        }
        errorMessage = nil
        connect(roomCode: clean, shouldSeed: false, isReconnect: false)
    }

    func leaveRoom() {
        manualLeave = true
        cancelAllTasks()
        clearRemoteScrub()
        closeSocket(code: .normalClosure, reason: "Left party")

        roomId = ""
        peerId = ""
        isConnected = false
        showSyncingBadge = false
        isConnecting = false
        members = []
        roomState = nil
        stateVersion = 0
        errorMessage = nil

        NativeAudioEngine.shared.setPlaybackRate(1.0)
        PlaybackStateManager.shared.handlePartyDidLeave()
    }

    func forceResync() {
        guard isConnected, let st = roomState else { return }
        sendClockBurst()
        applyRemoteState(st, originPeerId: "server", reason: "seek")
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }

    func handleIncomingURL(_ url: URL) -> Bool {
        guard let comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let raw = comps.queryItems?.first(where: { $0.name.lowercased() == "party" })?.value else {
            return false
        }
        let clean = Self.normalizeCode(raw)
        guard clean.count >= 4 else { return false }
        pendingInviteCode = clean
        return true
    }

    // MARK: - Outbound Sync API (called from PlaybackStateManager / UI)

    func sendState(reason: String = "sync_state", position: Double? = nil, isPlaying: Bool? = nil) {
        guard isConnected, !isApplyingRemote else { return }
        queueBroadcastTask?.cancel()
        queueBroadcastTask = nil
        markSyncCooldown(3.0)

        let playback = PlaybackStateManager.shared
        let pos = position ?? NativeAudioEngine.shared.liveCurrentTime()
        let playing = isPlaying ?? playback.isPlaying
        sendJSON([
            "type": "sync_state",
            "queue": serializeQueue(playback.partyQueueSnapshot()),
            "qIdx": playback.queueIndex,
            "isPlaying": playing,
            "position": max(0, pos),
            "repeatMode": playback.repeatMode,
            "reason": reason,
        ])
    }

    func scheduleQueueBroadcast(reason: String = "queue_update") {
        guard isConnected, !isApplyingRemote else { return }
        queueBroadcastTask?.cancel()
        queueBroadcastTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 40_000_000)
            guard !Task.isCancelled, let self, self.isConnected, !self.isApplyingRemote else { return }
            let playback = PlaybackStateManager.shared
            self.sendJSON([
                "type": "set_queue",
                "queue": self.serializeQueue(playback.partyQueueSnapshot()),
                "qIdx": playback.queueIndex,
                "isPlaying": playback.isPlaying,
                "position": max(0, NativeAudioEngine.shared.liveCurrentTime()),
                "reason": reason,
            ])
        }
    }

    func sendPlay(position: Double) {
        guard isConnected, !isApplyingRemote else { return }
        markSyncCooldown(2.5)
        sendJSON(["type": "play", "position": max(0, position)])
    }

    func sendPause(position: Double) {
        guard isConnected, !isApplyingRemote else { return }
        sendJSON(["type": "pause", "position": max(0, position)])
    }

    func sendSeek(position: Double, isPlaying: Bool) {
        guard isConnected, !isApplyingRemote else { return }
        scrubThrottleTask?.cancel()
        scrubThrottleTask = nil
        pendingScrubPos = nil
        markSyncCooldown(2.5)
        sendJSON([
            "type": "seek",
            "position": max(0, position),
            "isPlaying": isPlaying,
        ])
    }

    func sendScrubPreview(_ position: Double) {
        guard isConnected, !isApplyingRemote else { return }
        let now = Date().timeIntervalSince1970
        let safePos = max(0, position)
        if now - lastScrubSentAt >= 0.09 {
            lastScrubSentAt = now
            sendJSON(["type": "scrub_preview", "position": safePos])
        } else {
            pendingScrubPos = safePos
            if scrubThrottleTask == nil {
                scrubThrottleTask = Task { [weak self] in
                    try? await Task.sleep(nanoseconds: 95_000_000)
                    guard !Task.isCancelled, let self else { return }
                    self.scrubThrottleTask = nil
                    if let pos = self.pendingScrubPos, self.isConnected, !self.isApplyingRemote {
                        self.lastScrubSentAt = Date().timeIntervalSince1970
                        self.sendJSON(["type": "scrub_preview", "position": pos])
                        self.pendingScrubPos = nil
                    }
                }
            }
        }
    }

    func sendTrackEnded() {
        guard isConnected, !isApplyingRemote else { return }
        markSyncCooldown(3.0)
        sendJSON([
            "type": "track_ended",
            "expectedVersion": stateVersion,
        ])
        trackEndedWatchdogTask?.cancel()
        trackEndedWatchdogTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            guard !Task.isCancelled, let self, self.isConnected else { return }
            self.sendJSON(["type": "sync_request"])
        }
    }

    func markSyncCooldown(_ seconds: TimeInterval) {
        let target = Date().timeIntervalSince1970 + max(0, seconds)
        if target > syncCooldownUntil {
            syncCooldownUntil = target
        }
    }

    func liveExpectedPositionForCurrentRoom() -> Double? {
        guard isConnected, let st = roomState else { return nil }
        return computeExpectedPosition(for: st)
    }

    // MARK: - Connection Plumbing

    private func connect(roomCode: String, shouldSeed: Bool, isReconnect: Bool) {
        let cleanCode = Self.normalizeCode(roomCode)
        guard cleanCode.count >= 4 else { return }

        cancelAllTasks()
        closeSocket(code: .normalClosure, reason: "Reconnecting")

        roomId = cleanCode
        manualLeave = false
        seedOnConnect = shouldSeed
        isConnected = false
        isConnecting = !isReconnect
        if !isReconnect {
            showSyncingBadge = true
        }

        guard let url = JamAPIClient.shared.partyWebSocketURL(
            roomId: cleanCode,
            name: cleanDisplayName,
            isReconnect: isReconnect
        ) else {
            errorMessage = "Please sign in first to use Listening Party."
            roomId = ""
            isConnecting = false
            showSyncingBadge = false
            return
        }

        let task = wsSession.webSocketTask(with: url)
        wsTask = task
        task.resume()

        receiveTask = Task { [weak self] in
            await self?.runReceiveLoop(for: task)
        }
    }

    private func runReceiveLoop(for task: URLSessionWebSocketTask) async {
        while !Task.isCancelled {
            do {
                let message = try await task.receive()
                guard task === wsTask else { return }
                switch message {
                case .string(let text):
                    if let data = text.data(using: .utf8) {
                        handleIncomingPayload(data)
                    }
                case .data(let data):
                    handleIncomingPayload(data)
                @unknown default:
                    break
                }
            } catch {
                guard task === wsTask else { return }
                handleSocketClosed(error: error)
                return
            }
        }
    }

    private func handleIncomingPayload(_ data: Data) {
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = json["type"] as? String else {
            return
        }

        if type == "pong" {
            let nowMs = Date().timeIntervalSince1970 * 1000.0
            let clientTime = (json["clientTime"] as? NSNumber)?.doubleValue ?? nowMs
            let serverTime = (json["serverTime"] as? NSNumber)?.doubleValue ?? nowMs
            let rtt = max(0, nowMs - clientTime)
            let sampleOffset = serverTime - (clientTime + rtt / 2.0)
            if rtt <= bestRttMs || bestRttMs.isInfinite {
                bestRttMs = rtt
                clockOffsetMs = sampleOffset
            } else {
                clockOffsetMs = clockOffsetMs * 0.8 + sampleOffset * 0.2
            }
            return
        }

        if type == "welcome" {
            disconnectBadgeTask?.cancel()
            disconnectBadgeTask = nil
            isConnected = true
            isConnecting = false
            showSyncingBadge = false
            reconnectAttempt = 0
            errorMessage = nil

            peerId = (json["peerId"] as? String) ?? ""
            if let serverTime = (json["serverTime"] as? NSNumber)?.doubleValue {
                clockOffsetMs = serverTime - (Date().timeIntervalSince1970 * 1000.0)
            }
            if let membersObj = json["members"], let mData = try? JSONSerialization.data(withJSONObject: membersObj),
               let parsedMembers = try? JSONDecoder().decode([PartyMember].self, from: mData) {
                members = parsedMembers
            }
            if let stateObj = json["state"], let sData = try? JSONSerialization.data(withJSONObject: stateObj),
               let parsedState = try? JSONDecoder().decode(PartyRoomStateDTO.self, from: sData) {
                roomState = parsedState
                stateVersion = parsedState.version
            }

            startConnectedLoops()
            PlaybackStateManager.shared.handlePartyDidConnect()

            let playback = PlaybackStateManager.shared
            let currentSnapshot = playback.partyQueueSnapshot()
            if seedOnConnect && (roomState?.queue.isEmpty ?? true) && !currentSnapshot.isEmpty {
                seedOnConnect = false
                sendJSON([
                    "type": "sync_state",
                    "seedIfEmpty": true,
                    "queue": serializeQueue(currentSnapshot),
                    "qIdx": playback.queueIndex,
                    "isPlaying": playback.isPlaying,
                    "position": max(0, NativeAudioEngine.shared.liveCurrentTime()),
                    "repeatMode": playback.repeatMode,
                    "reason": "seed",
                ])
            } else {
                seedOnConnect = false
                if let st = roomState, !st.queue.isEmpty {
                    applyRemoteState(st, originPeerId: "server", reason: "welcome")
                }
            }
            return
        }

        if type == "members" {
            if let membersObj = json["members"], let mData = try? JSONSerialization.data(withJSONObject: membersObj),
               let parsedMembers = try? JSONDecoder().decode([PartyMember].self, from: mData) {
                members = parsedMembers
            }
            return
        }

        if type == "scrub_preview" {
            let senderId = (json["peerId"] as? String) ?? ""
            if senderId != peerId, let pos = (json["position"] as? NSNumber)?.doubleValue, pos.isFinite {
                setRemoteScrubPreview(max(0, pos))
            }
            return
        }

        if type == "state" {
            if let membersObj = json["members"], let mData = try? JSONSerialization.data(withJSONObject: membersObj),
               let parsedMembers = try? JSONDecoder().decode([PartyMember].self, from: mData) {
                members = parsedMembers
            }
            if let stateObj = json["state"], let sData = try? JSONSerialization.data(withJSONObject: stateObj),
               let parsedState = try? JSONDecoder().decode(PartyRoomStateDTO.self, from: sData) {
                let origin = (json["originPeerId"] as? String) ?? ""
                let reason = (json["reason"] as? String) ?? "state"
                applyRemoteState(parsedState, originPeerId: origin, reason: reason)
            }
        }
    }

    private func handleSocketClosed(error: Error) {
        let wasConnected = isConnected
        isConnected = false
        isConnecting = false
        pingTask?.cancel()
        driftTask?.cancel()
        NativeAudioEngine.shared.setPlaybackRate(1.0)

        guard !manualLeave, !roomId.isEmpty else {
            showSyncingBadge = false
            return
        }

        if !wasConnected && reconnectAttempt == 0 {
            errorMessage = "Could not connect to Listening Party."
        }

        disconnectBadgeTask?.cancel()
        if wasConnected {
            disconnectBadgeTask = Task { [weak self] in
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                guard !Task.isCancelled, let self, !self.isConnected, !self.roomId.isEmpty else { return }
                self.showSyncingBadge = true
            }
        } else {
            showSyncingBadge = true
        }

        let delaySec = min(8.0, pow(2.0, Double(reconnectAttempt)))
        reconnectAttempt += 1
        let targetRoom = roomId
        reconnectTask?.cancel()
        reconnectTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delaySec * 1_000_000_000))
            guard !Task.isCancelled, let self, !self.manualLeave, !self.roomId.isEmpty else { return }
            self.connect(roomCode: targetRoom, shouldSeed: false, isReconnect: true)
        }
    }

    // MARK: - Clock Sync & Drift Correction

    private func startConnectedLoops() {
        sendClockBurst()

        pingTask?.cancel()
        pingTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 25_000_000_000)
                guard !Task.isCancelled, let self, self.isConnected else { return }
                self.sendJSON(["type": "ping", "clientTime": Date().timeIntervalSince1970 * 1000.0])
            }
        }

        driftTask?.cancel()
        driftTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_200_000_000)
                guard !Task.isCancelled, let self else { return }
                self.runDriftCheck()
            }
        }
    }

    private func sendClockBurst() {
        bestRttMs = .infinity
        for i in 0..<3 {
            Task { [weak self] in
                if i > 0 {
                    try? await Task.sleep(nanoseconds: UInt64(i) * 150_000_000)
                }
                guard let self, self.isConnected else { return }
                self.sendJSON(["type": "ping", "clientTime": Date().timeIntervalSince1970 * 1000.0])
            }
        }
    }

    private func runDriftCheck() {
        guard isConnected, let st = roomState, st.isPlaying else { return }
        guard !isRemoteScrubbing, !isApplyingRemote else { return }
        guard Date().timeIntervalSince1970 >= syncCooldownUntil else { return }
        let engine = NativeAudioEngine.shared
        guard engine.isCurrentlyPlaying, engine.isItemReadyForPlayback, !engine.hasPendingSeek else { return }

        let expected = computeExpectedPosition(for: st)
        let current = engine.liveCurrentTime()
        let absDrift = abs(expected - current)

        // Avoid AVPlayer.rate micro-nudging (which re-initializes CoreAudio time-pitch DSP
        // and causes audible glitches on iOS). Only correct meaningful drift (>1.0s) with
        // relaxed seek tolerance and a post-seek cooldown.
        if absDrift > 1.0 {
            markSyncCooldown(2.5)
            PlaybackStateManager.shared.applyPartySeek(to: expected, relaxedTolerance: true, playAfterSeek: false)
        }
    }

    func computeExpectedPosition(for st: PartyRoomStateDTO) -> Double {
        var pos = max(0, st.position)
        if st.isPlaying {
            let serverNowMs = Date().timeIntervalSince1970 * 1000.0 + clockOffsetMs
            let elapsed = max(0, (serverNowMs - st.updatedAt) / 1000.0)
            pos += elapsed
        }
        let activeDur: Double
        if st.qIdx >= 0 && st.qIdx < st.queue.count && st.queue[st.qIdx].duration > 0 {
            activeDur = st.queue[st.qIdx].duration
        } else {
            activeDur = PlaybackStateManager.shared.duration
        }
        if activeDur > 0 {
            pos = min(pos, max(0, activeDur - 0.1))
        }
        return max(0, pos)
    }

    private func applyRemoteState(_ st: PartyRoomStateDTO, originPeerId: String, reason: String) {
        roomState = st
        stateVersion = st.version
        trackEndedWatchdogTask?.cancel()
        trackEndedWatchdogTask = nil
        clearRemoteScrub()

        if !originPeerId.isEmpty && originPeerId == peerId && reason != "track_ended" && reason != "sync_existing" {
            return
        }

        let cooldown: TimeInterval = (reason == "track_change" || reason == "track_ended" || reason == "welcome" || reason == "sync_existing") ? 3.0 : 2.5
        markSyncCooldown(cooldown)

        let targetPos = computeExpectedPosition(for: st)
        isApplyingRemote = true
        defer { isApplyingRemote = false }

        PlaybackStateManager.shared.applyPartyRemoteState(
            queueDTOs: st.queue,
            queueIndex: st.qIdx,
            isPlaying: st.isPlaying,
            position: targetPos,
            repeatMode: st.repeatMode,
            reason: reason
        )
    }

    // MARK: - Remote Scrub Preview

    private func setRemoteScrubPreview(_ position: Double) {
        remoteScrubPosition = position
        remoteScrubExpiresAt = Date().timeIntervalSince1970 + 0.9
        remoteScrubClearTask?.cancel()
        remoteScrubClearTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 950_000_000)
            guard !Task.isCancelled, let self else { return }
            self.remoteScrubPosition = nil
        }
    }

    private func clearRemoteScrub() {
        remoteScrubClearTask?.cancel()
        remoteScrubClearTask = nil
        remoteScrubPosition = nil
        remoteScrubExpiresAt = 0
    }

    // MARK: - Helpers

    private func serializeQueue(_ tracks: [JamTrack]) -> [[String: Any]] {
        tracks.prefix(500).map { track in
            var dict: [String: Any] = [
                "id": track.id,
                "title": track.title,
                "artist": track.artist,
                "album": track.album,
                "duration": track.duration,
                "suffix": track.suffix,
            ]
            if let customCover = track.customCoverUrl, !customCover.isEmpty {
                dict["coverUrl"] = customCover
            }
            if let stream = track.streamUrl, !stream.isEmpty {
                dict["streamUrl"] = stream
            }
            if let addedBy = track.addedBy, !addedBy.isEmpty {
                dict["addedBy"] = addedBy
            }
            return dict
        }
    }

    private func sendJSON(_ payload: [String: Any]) {
        guard let wsTask,
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else {
            return
        }
        wsTask.send(.string(text)) { _ in }
    }

    private func closeSocket(code: URLSessionWebSocketTask.CloseCode, reason: String) {
        guard let task = wsTask else { return }
        wsTask = nil
        task.cancel(with: code, reason: reason.data(using: .utf8))
    }

    private func cancelAllTasks() {
        receiveTask?.cancel()
        pingTask?.cancel()
        driftTask?.cancel()
        reconnectTask?.cancel()
        disconnectBadgeTask?.cancel()
        queueBroadcastTask?.cancel()
        scrubThrottleTask?.cancel()
        remoteScrubClearTask?.cancel()
        trackEndedWatchdogTask?.cancel()

        receiveTask = nil
        pingTask = nil
        driftTask = nil
        reconnectTask = nil
        disconnectBadgeTask = nil
        queueBroadcastTask = nil
        scrubThrottleTask = nil
        remoteScrubClearTask = nil
        trackEndedWatchdogTask = nil
        syncCooldownUntil = 0
    }

    static func normalizeCode(_ raw: String) -> String {
        let allowed = CharacterSet.alphanumerics
        let filtered = raw.uppercased().unicodeScalars.filter { allowed.contains($0) }
        return String(String.UnicodeScalarView(filtered).prefix(12))
    }
}
