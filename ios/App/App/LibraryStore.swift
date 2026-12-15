import SwiftUI
import UIKit
import Observation

// MARK: - In-Memory + URLCache Image Loader

@MainActor
final class JamImageCache {
    static let shared = JamImageCache()

    private let memory = NSCache<NSURL, UIImage>()
    private var inFlight: [URL: Task<UIImage?, Never>] = [:]
    private let session: URLSession

    private init() {
        memory.countLimit = 400
        memory.totalCostLimit = 80 * 1024 * 1024
        let config = URLSessionConfiguration.default
        config.urlCache = URLCache(
            memoryCapacity: 32 * 1024 * 1024,
            diskCapacity: 200 * 1024 * 1024,
            diskPath: "jam_artwork_cache"
        )
        config.requestCachePolicy = .returnCacheDataElseLoad
        self.session = URLSession(configuration: config)
    }

    func cachedImage(for url: URL) -> UIImage? {
        memory.object(forKey: url as NSURL)
    }

    func loadImage(from url: URL) async -> UIImage? {
        if let existing = memory.object(forKey: url as NSURL) {
            return existing
        }
        if let running = inFlight[url] {
            return await running.value
        }

        let session = self.session
        let task = Task.detached(priority: .userInitiated) { () -> UIImage? in
            var req = URLRequest(url: url)
            req.cachePolicy = .returnCacheDataElseLoad
            guard let (data, response) = try? await session.data(for: req),
                  let http = response as? HTTPURLResponse,
                  (200..<300).contains(http.statusCode),
                  let img = UIImage(data: data) else {
                return nil
            }
            return img
        }
        inFlight[url] = task
        let image = await task.value
        inFlight[url] = nil
        if let image {
            let cost = Int(image.size.width * image.size.height * image.scale * image.scale * 4)
            memory.setObject(image, forKey: url as NSURL, cost: max(cost, 1))
        }
        return image
    }
}

struct CachedArtworkView<Placeholder: View>: View {
    let url: URL?
    @ViewBuilder let placeholder: () -> Placeholder

    @State private var image: UIImage?
    @State private var loadedURL: URL?

    var body: some View {
        Group {
            if let image, loadedURL == url {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
            } else {
                placeholder()
            }
        }
        .task(id: url) {
            guard let url else {
                image = nil
                loadedURL = nil
                return
            }
            if let cached = JamImageCache.shared.cachedImage(for: url) {
                image = cached
                loadedURL = url
                return
            }
            let fetched = await JamImageCache.shared.loadImage(from: url)
            if !Task.isCancelled {
                image = fetched
                loadedURL = url
            }
        }
    }
}

// MARK: - Native Library & Playlists Store

@Observable
@MainActor
final class LibraryStore {
    static let shared = LibraryStore()

    var userPlaylists: [JamPlaylist] = []
    var smartPlaylists: [JamPlaylist] = JamPlaylist.smartPlaylists
    var smartMixCoverURLs: [String: URL] = [:]
    var playlistTracks: [String: [JamTrack]] = [:]
    var isLoadingPlaylists: Bool = false
    var loadingPlaylistIds: Set<String> = []
    var errorMessage: String?

    private let cacheDir: URL

    private init() {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        self.cacheDir = base.appendingPathComponent("JamNativeCache", isDirectory: true)
        try? FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)
        loadCachedPlaylistsFromDisk()
        loadCachedSmartMixCoversFromDisk()
    }

    // MARK: - Auth Sync

    func ensureAuthToken() async -> Bool {
        if !JamAPIClient.shared.authToken.isEmpty {
            return true
        }
        if let token = await PlaybackStateManager.shared.fetchAuthTokenFromWebView(), !token.isEmpty {
            JamAPIClient.shared.authToken = token
            return true
        }
        return false
    }

    // MARK: - Playlists Loading

    func loadPlaylists(force: Bool = false) async {
        if isLoadingPlaylists && !force { return }
        guard await ensureAuthToken() else {
            if userPlaylists.isEmpty {
                errorMessage = "Sign in on the Home tab to load playlists."
            }
            return
        }

        isLoadingPlaylists = true
        errorMessage = nil
        defer { isLoadingPlaylists = false }

        do {
            let fetched = try await JamAPIClient.shared.fetchPlaylists()
            self.userPlaylists = fetched
            savePlaylistsToDisk(fetched)
        } catch {
            if userPlaylists.isEmpty {
                errorMessage = error.localizedDescription
            }
        }

        await loadSmartMixCovers()
    }

    func loadSmartMixCovers() async {
        let rawMap = await PlaybackStateManager.shared.fetchSmartMixCoversFromWebView()
        guard !rawMap.isEmpty else { return }

        var updated = smartMixCoverURLs
        for (plId, value) in rawMap {
            if value.hasPrefix("http"), let url = URL(string: value) {
                updated[plId] = url
            } else if value.hasPrefix("artist:") {
                let artistName = String(value.dropFirst("artist:".count))
                if let url = try? await JamAPIClient.shared.fetchArtistImageURL(name: artistName) {
                    updated[plId] = url
                }
            }
        }

        if updated != smartMixCoverURLs {
            smartMixCoverURLs = updated
            saveSmartMixCoversToDisk(updated)
        }
    }

    func loadTracks(for playlist: JamPlaylist, force: Bool = false) async -> [JamTrack] {
        if !force, let cached = playlistTracks[playlist.id], !cached.isEmpty {
            return cached
        }
        guard await ensureAuthToken() else { return [] }

        loadingPlaylistIds.insert(playlist.id)
        defer { loadingPlaylistIds.remove(playlist.id) }

        do {
            let tracks: [JamTrack]
            switch playlist.id {
            case "smart:favorites":
                tracks = try await JamAPIClient.shared.fetchFavorites()
            case "smart:wishlist":
                tracks = try await JamAPIClient.shared.fetchWishlist()
            case "smart:newest":
                tracks = try await JamAPIClient.shared.fetchRecentlyAdded()
            default:
                tracks = try await JamAPIClient.shared.fetchPlaylistTracks(id: playlist.id)
            }
            playlistTracks[playlist.id] = tracks
            updatePlaylistSongCount(id: playlist.id, count: tracks.count)
            return tracks
        } catch {
            errorMessage = error.localizedDescription
            return playlistTracks[playlist.id] ?? []
        }
    }

    // MARK: - Mutations

    func createPlaylist(name: String) async -> JamPlaylist? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, await ensureAuthToken() else { return nil }
        do {
            if let created = try await JamAPIClient.shared.createPlaylist(name: trimmed) {
                userPlaylists.insert(created, at: 0)
                savePlaylistsToDisk(userPlaylists)
                PlaybackStateManager.shared.refreshWebPlaylists()
                return created
            }
        } catch {
            errorMessage = error.localizedDescription
        }
        return nil
    }

    func renamePlaylist(id: String, newName: String) async {
        let trimmed = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, await ensureAuthToken() else { return }
        do {
            try await JamAPIClient.shared.renamePlaylist(id: id, newName: trimmed)
            if let idx = userPlaylists.firstIndex(where: { $0.id == id }) {
                userPlaylists[idx].name = trimmed
                savePlaylistsToDisk(userPlaylists)
            }
            PlaybackStateManager.shared.refreshWebPlaylists()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func deletePlaylist(id: String) async {
        guard await ensureAuthToken() else { return }
        do {
            try await JamAPIClient.shared.deletePlaylist(id: id)
            userPlaylists.removeAll { $0.id == id }
            playlistTracks.removeValue(forKey: id)
            savePlaylistsToDisk(userPlaylists)
            PlaybackStateManager.shared.refreshWebPlaylists()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func removeTrack(at index: Int, from playlistId: String) async {
        guard var tracks = playlistTracks[playlistId],
              index >= 0 && index < tracks.count,
              await ensureAuthToken() else { return }
        let removed = tracks.remove(at: index)
        playlistTracks[playlistId] = tracks
        updatePlaylistSongCount(id: playlistId, count: tracks.count)

        do {
            try await JamAPIClient.shared.removeTrackFromPlaylist(playlistId: playlistId, songIndex: index)
        } catch {
            // Roll back on failure
            var restored = playlistTracks[playlistId] ?? []
            restored.insert(removed, at: min(index, restored.count))
            playlistTracks[playlistId] = restored
            updatePlaylistSongCount(id: playlistId, count: restored.count)
            errorMessage = error.localizedDescription
        }
    }

    func toggleStar(for track: JamTrack, in playlistId: String) async {
        guard !track.isPreview, await ensureAuthToken() else { return }
        let nextStarred = !track.starred
        updateTrackStarred(trackId: track.id, starred: nextStarred)
        do {
            try await JamAPIClient.shared.starTrack(id: track.id, starred: nextStarred)
            if playlistId == "smart:favorites" && !nextStarred {
                playlistTracks["smart:favorites"]?.removeAll { $0.id == track.id }
            }
        } catch {
            updateTrackStarred(trackId: track.id, starred: !nextStarred)
        }
    }

    func isWishlisted(id: String) -> Bool {
        (playlistTracks["smart:wishlist"] ?? []).contains(where: { $0.id == id })
    }

    func addToWishlist(_ track: JamTrack) async {
        guard await ensureAuthToken() else { return }
        var current = playlistTracks["smart:wishlist"] ?? []
        if !current.contains(where: { $0.id == track.id }) {
            current.append(track)
            playlistTracks["smart:wishlist"] = current
        }
        do {
            try await JamAPIClient.shared.addToWishlist(track)
        } catch {
            playlistTracks["smart:wishlist"]?.removeAll { $0.id == track.id }
            errorMessage = error.localizedDescription
        }
    }

    func removeFromWishlist(id: String) async {
        guard await ensureAuthToken() else { return }
        let previous = playlistTracks["smart:wishlist"] ?? []
        playlistTracks["smart:wishlist"]?.removeAll { $0.id == id }
        do {
            try await JamAPIClient.shared.removeFromWishlist(id: id)
        } catch {
            playlistTracks["smart:wishlist"] = previous
            errorMessage = error.localizedDescription
        }
    }

    // MARK: - Helpers & Disk Cache

    private func updatePlaylistSongCount(id: String, count: Int) {
        if let idx = userPlaylists.firstIndex(where: { $0.id == id }) {
            userPlaylists[idx].songCount = count
        }
    }

    private func updateTrackStarred(trackId: String, starred: Bool) {
        for (pid, list) in playlistTracks {
            var updated = list
            var changed = false
            for i in updated.indices where updated[i].id == trackId {
                updated[i].starred = starred
                changed = true
            }
            if changed {
                playlistTracks[pid] = updated
            }
        }
    }

    private var playlistsCacheFile: URL {
        cacheDir.appendingPathComponent("playlists.json")
    }

    private var smartMixCoversCacheFile: URL {
        cacheDir.appendingPathComponent("smart_mix_covers.json")
    }

    private func loadCachedPlaylistsFromDisk() {
        guard let data = try? Data(contentsOf: playlistsCacheFile),
              let decoded = try? JSONDecoder().decode([JamPlaylist].self, from: data) else {
            return
        }
        self.userPlaylists = decoded
    }

    private func savePlaylistsToDisk(_ playlists: [JamPlaylist]) {
        guard let data = try? JSONEncoder().encode(playlists) else { return }
        try? data.write(to: playlistsCacheFile, options: .atomic)
    }

    private func loadCachedSmartMixCoversFromDisk() {
        guard let data = try? Data(contentsOf: smartMixCoversCacheFile),
              let decoded = try? JSONDecoder().decode([String: String].self, from: data) else {
            return
        }
        var map: [String: URL] = [:]
        for (k, v) in decoded {
            if let url = URL(string: v) { map[k] = url }
        }
        self.smartMixCoverURLs = map
    }

    private func saveSmartMixCoversToDisk(_ covers: [String: URL]) {
        let raw = covers.mapValues(\.absoluteString)
        guard let data = try? JSONEncoder().encode(raw) else { return }
        try? data.write(to: smartMixCoversCacheFile, options: .atomic)
    }
}
