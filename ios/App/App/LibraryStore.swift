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

    func storeImage(_ image: UIImage, for url: URL) {
        let cost = Int(image.size.width * image.size.height * image.scale * image.scale * 4)
        memory.setObject(image, forKey: url as NSURL, cost: cost)
    }

    static func extractDominantColor(from image: UIImage) -> Color? {
        guard let cgImage = image.cgImage else { return nil }
        let size = 24
        var pixels = [UInt8](repeating: 0, count: size * size * 4)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: &pixels,
            width: size,
            height: size,
            bitsPerComponent: 8,
            bytesPerRow: size * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }

        ctx.interpolationQuality = .low
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: size, height: size))

        var bestR: Double = 30
        var bestG: Double = 30
        var bestB: Double = 36
        var bestWeight: Double = -1

        var sumR: Double = 0
        var sumG: Double = 0
        var sumB: Double = 0
        var totalWeight: Double = 0

        for i in stride(from: 0, to: pixels.count, by: 4) {
            let a = Double(pixels[i + 3]) / 255.0
            if a < 0.5 { continue }
            let r = Double(pixels[i])
            let g = Double(pixels[i + 1])
            let b = Double(pixels[i + 2])

            let maxC = max(r, max(g, b))
            let minC = min(r, min(g, b))
            let sat = maxC > 0 ? (maxC - minC) / maxC : 0
            let lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0

            if lum < 0.08 || lum > 0.92 { continue }
            let weight = 0.25 + sat * 2.5
            sumR += r * weight
            sumG += g * weight
            sumB += b * weight
            totalWeight += weight

            if weight > bestWeight {
                bestWeight = weight
                bestR = r
                bestG = g
                bestB = b
            }
        }

        let r: Double
        let g: Double
        let b: Double
        if totalWeight > 0 {
            r = (sumR / totalWeight) * 0.65 + bestR * 0.35
            g = (sumG / totalWeight) * 0.65 + bestG * 0.35
            b = (sumB / totalWeight) * 0.65 + bestB * 0.35
        } else {
            r = bestR
            g = bestG
            b = bestB
        }

        // Darken slightly for comfortable contrast behind white text
        let lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
        let scale = lum > 0.55 ? (0.48 / lum) : 0.78
        return Color(
            red: min(max((r * scale) / 255.0, 0), 1),
            green: min(max((g * scale) / 255.0, 0), 1),
            blue: min(max((b * scale) / 255.0, 0), 1)
        )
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
    var onImageLoaded: ((UIImage) -> Void)? = nil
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
                onImageLoaded?(cached)
                return
            }
            let fetched = await JamImageCache.shared.loadImage(from: url)
            if !Task.isCancelled {
                image = fetched
                loadedURL = url
                if let fetched {
                    onImageLoaded?(fetched)
                }
            }
        }
    }
}

// MARK: - Native Library & Playlists Store

@Observable
@MainActor
final class LibraryStore {
    static let shared = LibraryStore()

    var tracks: [JamTrack] = []
    var userPlaylists: [JamPlaylist] = []
    var playlistImageVersions: [String: Int] = (UserDefaults.standard.dictionary(forKey: "jam_native_playlist_image_versions") as? [String: Int]) ?? [:]
    var smartPlaylists: [JamPlaylist] = JamPlaylist.smartPlaylists
    var smartMixCoverURLs: [String: URL] = [:]
    var artistImageURLs: [String: URL] = [:]
    var albumReleaseDates: [String: String] = [:]
    var playlistTracks: [String: [JamTrack]] = [:]
    var suggestedTracks: [JamTrack] = []
    var recentlyPlayedTracks: [JamTrack] = []
    var recentlyAddedTracks: [JamTrack] = []
    var hasAuthToken: Bool = !JamAPIClient.shared.authToken.isEmpty
    var isLoadingTracks: Bool = false
    var isLoadingPlaylists: Bool = false
    var loadingPlaylistIds: Set<String> = []
    var errorMessage: String?

    private let cacheDir: URL
    @ObservationIgnored private var libraryExactIndex: [String: JamTrack] = [:]
    @ObservationIgnored private var libraryByTitleIndex: [String: [(track: JamTrack, normArtist: String, normAlbum: String)]] = [:]
    private let smartMixGenres: [String: [String]] = [
        "smart:genre:upbeat": ["electro", "dance", "rap"],
        "smart:genre:chill": ["r&b", "dance", "pop"],
        "smart:genre:flow": ["rap", "r&b", "pop"],
    ]

    private init() {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        self.cacheDir = base.appendingPathComponent("JamNativeCache", isDirectory: true)
        try? FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)
        loadCachedTracksFromDisk()
        loadCachedPlaylistsFromDisk()
        loadCachedSmartMixCoversFromDisk()
        loadCachedArtistImagesFromDisk()
        loadCachedAlbumReleaseDatesFromDisk()
        loadCachedSuggestedTracks()
        loadCachedSmartMixesFromDisk()
    }

    // MARK: - Auth Sync

    func markAuthTokenAvailable() {
        if !JamAPIClient.shared.authToken.isEmpty && !hasAuthToken {
            hasAuthToken = true
        }
    }

    func signOut() {
        JamAPIClient.shared.authToken = ""
        hasAuthToken = false
        NativeAudioEngine.shared.stopAndClear()
    }

    func ensureAuthToken() async -> Bool {
        if !JamAPIClient.shared.authToken.isEmpty {
            hasAuthToken = true
            return true
        }
        hasAuthToken = false
        return false
    }

    // MARK: - Home Orchestration, Mixes, Discover, Recent

    func loadHomeData(force: Bool = false) async {
        await loadTracksLibrary(force: force)
        if suggestedTracks.isEmpty || force {
            refreshSuggestedTracks(force: force)
        }
        await generateAllSmartMixes(force: false)
        await loadRecentlyPlayed()
        await loadRecentlyAdded(force: force)
        await loadWishlist(force: force)
        if userPlaylists.isEmpty || force {
            await loadPlaylists(force: force)
        }
    }

    func refreshSuggestedTracks(force: Bool = true) {
        guard !tracks.isEmpty else { return }
        let defaults = UserDefaults.standard
        if !force {
            let savedTime = defaults.double(forKey: "jam_native_suggested_time")
            if let ids = defaults.stringArray(forKey: "jam_native_suggested_ids"),
               !ids.isEmpty,
               Date().timeIntervalSince1970 - savedTime < 3600 {
                let map = Dictionary(tracks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
                let resolved = ids.compactMap { map[$0] }
                if !resolved.isEmpty {
                    suggestedTracks = resolved
                    return
                }
            }
        }
        let picked = Array(tracks.shuffled().prefix(12))
        suggestedTracks = picked
        defaults.set(picked.map(\.id), forKey: "jam_native_suggested_ids")
        defaults.set(Date().timeIntervalSince1970, forKey: "jam_native_suggested_time")
    }

    func loadRecentlyPlayed() async {
        guard !tracks.isEmpty else { return }
        let savedIds = UserDefaults.standard.stringArray(forKey: "jam_native_recent_ids") ?? []
        let map = Dictionary(tracks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let resolved = savedIds.compactMap { map[$0] }
        recentlyPlayedTracks = resolved
        playlistTracks["smart:recent"] = resolved
    }

    func recordRecentlyPlayed(trackId: String) {
        guard !trackId.isEmpty else { return }
        var ids = UserDefaults.standard.stringArray(forKey: "jam_native_recent_ids") ?? []
        ids.removeAll { $0 == trackId }
        ids.insert(trackId, at: 0)
        ids = Array(ids.prefix(50))
        UserDefaults.standard.set(ids, forKey: "jam_native_recent_ids")
        let map = Dictionary(tracks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let resolved = ids.compactMap { map[$0] }
        recentlyPlayedTracks = resolved
        playlistTracks["smart:recent"] = resolved
    }

    func loadRecentlyAdded(force: Bool = false) async {
        if !force && !recentlyAddedTracks.isEmpty { return }
        guard await ensureAuthToken() else { return }
        if let added = try? await JamAPIClient.shared.fetchRecentlyAdded(limit: 50) {
            let map = Dictionary(tracks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            let resolved = added.map { map[$0.id] ?? $0 }
            recentlyAddedTracks = resolved
            playlistTracks["smart:newest"] = resolved
        }
    }

    var allArtists: [String] {
        var seen: [String: String] = [:]
        for t in tracks {
            let clean = t.artist.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !clean.isEmpty else { continue }
            let key = clean.lowercased()
            if seen[key] == nil { seen[key] = clean }
        }
        return seen.values.sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
    }

    var allAlbums: [JamAlbumSummary] {
        var map: [String: (name: String, artist: String, coverTrack: JamTrack, count: Int)] = [:]
        for t in tracks {
            let cleanAlbum = t.album.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !cleanAlbum.isEmpty else { continue }
            let cleanArtist = t.artist.trimmingCharacters(in: .whitespacesAndNewlines)
            let key = "\(cleanArtist.lowercased())::\(cleanAlbum.lowercased())"
            if let existing = map[key] {
                map[key] = (existing.name, existing.artist, existing.coverTrack, existing.count + 1)
            } else {
                map[key] = (cleanAlbum, cleanArtist.isEmpty ? "Unknown Artist" : cleanArtist, t, 1)
            }
        }
        return map.values
            .map { JamAlbumSummary(name: $0.name, artist: $0.artist, coverTrack: $0.coverTrack, songCount: $0.count) }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    func generateAllSmartMixes(force: Bool = false) async {
        guard !tracks.isEmpty else { return }
        let mixIds = ["smart:random", "smart:genre:upbeat", "smart:genre:chill", "smart:genre:flow"]
        var usedArtists = Set<String>()

        for mixId in mixIds {
            let mixTracks = buildSmartMixTracks(for: mixId, force: force)
            playlistTracks[mixId] = mixTracks

            // Resolve unique cover artist for each mix
            var chosenArtist = ""
            for t in mixTracks {
                let clean = t.artist.trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty && !usedArtists.contains(clean.lowercased()) {
                    chosenArtist = clean
                    break
                }
            }
            if chosenArtist.isEmpty, let first = mixTracks.first {
                chosenArtist = first.artist.trimmingCharacters(in: .whitespacesAndNewlines)
            }
            if !chosenArtist.isEmpty {
                usedArtists.insert(chosenArtist.lowercased())
                if smartMixCoverURLs[mixId] == nil || force {
                    if let url = await loadArtistImage(for: chosenArtist) {
                        smartMixCoverURLs[mixId] = url
                    }
                }
            }
        }
        saveSmartMixCoversToDisk(smartMixCoverURLs)
    }

    private func buildSmartMixTracks(for mixId: String, force: Bool) -> [JamTrack] {
        let defaults = UserDefaults.standard
        let idsKey = "jam_native_mix_ids_\(mixId)"
        let timeKey = "jam_native_mix_time_\(mixId)"
        let trackMap = Dictionary(tracks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })

        if !force {
            let savedTime = defaults.double(forKey: timeKey)
            if let ids = defaults.stringArray(forKey: idsKey),
               !ids.isEmpty,
               Date().timeIntervalSince1970 - savedTime < 86400 {
                let resolved = ids.compactMap { trackMap[$0] }
                if !resolved.isEmpty { return resolved }
            }
        }

        let selected: [JamTrack]
        if mixId == "smart:random" {
            selected = Array(tracks.shuffled().prefix(20))
        } else if let genres = smartMixGenres[mixId] {
            let genreSet = Set(genres)
            let matched = tracks.filter { genreSet.contains($0.genre.lowercased()) }
            if matched.isEmpty {
                selected = Array(tracks.shuffled().prefix(20))
            } else {
                var picked: [JamTrack] = []
                var seen = Set<String>()
                for g in genres {
                    let group = matched.filter { $0.genre.lowercased() == g }.shuffled().prefix(5)
                    for t in group where !seen.contains(t.id) {
                        seen.insert(t.id)
                        picked.append(t)
                    }
                }
                if picked.count < 20 {
                    let overflow = matched.filter { !seen.contains($0.id) }.shuffled().prefix(20 - picked.count)
                    picked.append(contentsOf: overflow)
                }
                selected = picked.shuffled()
            }
        } else {
            selected = []
        }

        if !selected.isEmpty {
            defaults.set(selected.map(\.id), forKey: idsKey)
            defaults.set(Date().timeIntervalSince1970, forKey: timeKey)
        }
        return selected
    }

    static func normalizeMatchString(_ s: String?) -> String {
        (s ?? "")
            .lowercased()
            .folding(options: .diacriticInsensitive, locale: .current)
            .replacingOccurrences(of: "\\([^)]*\\)|\\[[^\\]]*\\]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "[^a-z0-9]", with: "", options: .regularExpression)
    }

    private func rebuildLibraryMatchIndex() {
        var exactLookup: [String: JamTrack] = [:]
        var byTitle: [String: [(track: JamTrack, normArtist: String, normAlbum: String)]] = [:]
        for t in tracks {
            let nt = Self.normalizeMatchString(t.title)
            let na = Self.normalizeMatchString(t.artist)
            let nalb = Self.normalizeMatchString(t.album)
            let key = "\(nt)|\(na)"
            if !nt.isEmpty, exactLookup[key] == nil {
                exactLookup[key] = t
            }
            if !nt.isEmpty {
                byTitle[nt, default: []].append((t, na, nalb))
            }
        }
        libraryExactIndex = exactLookup
        libraryByTitleIndex = byTitle
    }

    func findWishlistLibraryMatch(title: String?, artist: String?, album: String?) -> JamTrack? {
        guard !tracks.isEmpty else { return nil }
        if libraryByTitleIndex.isEmpty {
            rebuildLibraryMatchIndex()
        }
        let dt = Self.normalizeMatchString(title)
        let da = Self.normalizeMatchString(artist)
        let dalb = Self.normalizeMatchString(album)
        guard !dt.isEmpty, !dalb.isEmpty else { return nil }
        guard let candidates = libraryByTitleIndex[dt] else { return nil }

        let albumMatches = candidates.filter { $0.normAlbum == dalb }
        guard !albumMatches.isEmpty else { return nil }

        if da.isEmpty {
            return albumMatches.first?.track
        }
        if let exactArtist = albumMatches.first(where: { $0.normArtist == da }) {
            return exactArtist.track
        }
        return albumMatches.first(where: { !$0.normArtist.isEmpty && ($0.normArtist.contains(da) || da.contains($0.normArtist)) })?.track
    }

    func isInLibraryForWishlist(_ track: JamTrack) -> Bool {
        if !track.isPreview {
            return true
        }
        return findWishlistLibraryMatch(title: track.title, artist: track.artist, album: track.album) != nil
    }

    func findLibraryMatch(title: String?, artist: String?) -> JamTrack? {
        guard !tracks.isEmpty else { return nil }
        if libraryByTitleIndex.isEmpty {
            rebuildLibraryMatchIndex()
        }
        let dt = Self.normalizeMatchString(title)
        let da = Self.normalizeMatchString(artist)
        guard !dt.isEmpty, !da.isEmpty else { return nil }

        if let exact = libraryExactIndex["\(dt)|\(da)"] {
            return exact
        }
        if let candidates = libraryByTitleIndex[dt],
           let fuzzy = candidates.first(where: { !$0.normArtist.isEmpty && ($0.normArtist.contains(da) || da.contains($0.normArtist)) }) {
            return fuzzy.track
        }
        return nil
    }

    func isInLibrary(_ track: JamTrack) -> Bool {
        if !track.isPreview {
            return true
        }
        return findLibraryMatch(title: track.title, artist: track.artist) != nil
    }

    private func loadChartTracksResolved() async throws -> [JamTrack] {
        let dtos = try await JamAPIClient.shared.fetchChartTracks()
        if tracks.isEmpty {
            await loadTracksLibrary()
        }
        if libraryByTitleIndex.isEmpty && !tracks.isEmpty {
            rebuildLibraryMatchIndex()
        }

        return dtos.map { dto in
            if let matched = findLibraryMatch(title: dto.title, artist: dto.artist?.name) {
                return matched
            }
            return dto.toPreviewTrack()
        }
    }

    private func loadCachedSuggestedTracks() {
        guard !tracks.isEmpty else { return }
        if let ids = UserDefaults.standard.stringArray(forKey: "jam_native_suggested_ids"), !ids.isEmpty {
            let map = Dictionary(tracks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            let resolved = ids.compactMap { map[$0] }
            if !resolved.isEmpty { suggestedTracks = resolved }
        }
    }

    private func loadCachedSmartMixesFromDisk() {
        guard !tracks.isEmpty else { return }
        let map = Dictionary(tracks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        for mixId in ["smart:random", "smart:genre:upbeat", "smart:genre:chill", "smart:genre:flow"] {
            if let ids = UserDefaults.standard.stringArray(forKey: "jam_native_mix_ids_\(mixId)"), !ids.isEmpty {
                let resolved = ids.compactMap { map[$0] }
                if !resolved.isEmpty { playlistTracks[mixId] = resolved }
            }
        }
    }

    // MARK: - Full Library Tracks Loading & Queries

    func loadTracksLibrary(force: Bool = false) async {
        if isLoadingTracks && !force { return }
        let needsReplayGainMigration = UserDefaults.standard.integer(forKey: "jam_native_tracks_cache_version") < 2
        if !force && !tracks.isEmpty && !needsReplayGainMigration { return }
        guard await ensureAuthToken() else { return }

        isLoadingTracks = true
        defer { isLoadingTracks = false }

        do {
            let fetched = try await JamAPIClient.shared.fetchTracks(forceRefresh: force || needsReplayGainMigration)
            self.tracks = fetched
            rebuildLibraryMatchIndex()
            saveTracksToDisk(fetched)
            UserDefaults.standard.set(2, forKey: "jam_native_tracks_cache_version")
        } catch {
            if tracks.isEmpty {
                errorMessage = error.localizedDescription
            }
        }
    }

    func tracks(forAlbum albumName: String, preferredArtist: String? = nil) -> [JamTrack] {
        let target = albumName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !target.isEmpty else { return [] }
        let matching = tracks.filter {
            $0.album.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == target
        }
        if let artist = preferredArtist?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           !artist.isEmpty {
            let byArtist = matching.filter {
                $0.artist.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == artist
            }
            if !byArtist.isEmpty { return byArtist }
        }
        return matching
    }

    func tracks(forArtist artistName: String) -> (primary: [JamTrack], featured: [JamTrack]) {
        let target = artistName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !target.isEmpty else { return ([], []) }

        var primary: [JamTrack] = []
        var featured: [JamTrack] = []

        for track in tracks {
            let trackArtist = track.artist.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if trackArtist == target {
                primary.append(track)
            } else if trackArtist.contains(target) || track.title.lowercased().contains(target) {
                featured.append(track)
            }
        }
        return (primary, featured)
    }

    /// Returns ordered, deduplicated artist names for a track: primary artist(s) plus any featured artists
    /// credited in the song title or matching known library artists.
    func artistsForTrack(title: String, artist: String, excluding excludedArtist: String? = nil) -> [String] {
        var result: [String] = []
        var seen = Set<String>()
        let excludedKey = excludedArtist?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""

        let trimChars = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ",;&"))
        func addArtist(_ raw: String) {
            let clean = raw.trimmingCharacters(in: trimChars)
            guard !clean.isEmpty else { return }
            let key = clean.lowercased()
            guard !seen.contains(key) else { return }
            seen.insert(key)
            result.append(clean)
        }

        func wordBoundaryMatches(_ needle: String, in haystack: String) -> Bool {
            let pattern = "(?<!\\w)" + NSRegularExpression.escapedPattern(for: needle) + "(?!\\w)"
            guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else {
                return false
            }
            let range = NSRange(haystack.startIndex..<haystack.endIndex, in: haystack)
            return regex.firstMatch(in: haystack, options: [], range: range) != nil
        }

        func replacingWordBoundary(_ needle: String, in haystack: String) -> String {
            let pattern = "(?<!\\w)" + NSRegularExpression.escapedPattern(for: needle) + "(?!\\w)"
            guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else {
                return haystack
            }
            let range = NSRange(haystack.startIndex..<haystack.endIndex, in: haystack)
            return regex.stringByReplacingMatches(in: haystack, options: [], range: range, withTemplate: ",")
        }

        let primary = artist.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let knownArtists = allArtists.sorted { $0.count > $1.count }

        if !primary.isEmpty {
            addArtist(primary)
        }

        // Split compound primary artists when they contain known library artists (e.g. "Future & Metro Boomin")
        if !primary.isEmpty,
           let compoundRx = try? NSRegularExpression(pattern: "[,&/]|\\band\\b|\\bfeat\\.?\\b|\\bft\\.?\\b|\\bx\\b", options: [.caseInsensitive]) {
            let pRange = NSRange(primary.startIndex..<primary.endIndex, in: primary)
            if compoundRx.firstMatch(in: primary, options: [], range: pRange) != nil {
                for known in knownArtists where known.count >= 2 && known.lowercased() != primary.lowercased() {
                    if wordBoundaryMatches(known, in: primary) {
                        addArtist(known)
                    }
                }
            }
        }

        // Extract explicit featured clauses: (feat. ...), [ft. ...], (with ...), or trailing "feat. ..."
        var featClauses: [String] = []
        if let bracketRx = try? NSRegularExpression(
            pattern: "[\\(\\[]\\s*(?:feat\\.?|ft\\.?|featuring|with)\\s+([^\\)\\]]+)[\\)\\]]",
            options: [.caseInsensitive]
        ) {
            let tRange = NSRange(cleanTitle.startIndex..<cleanTitle.endIndex, in: cleanTitle)
            for match in bracketRx.matches(in: cleanTitle, options: [], range: tRange) {
                if match.numberOfRanges > 1, let r = Range(match.range(at: 1), in: cleanTitle) {
                    featClauses.append(String(cleanTitle[r]).trimmingCharacters(in: .whitespacesAndNewlines))
                }
            }
        }
        if featClauses.isEmpty,
           let trailingRx = try? NSRegularExpression(
               pattern: "(?:^|[\\s\\-–—])(?:feat\\.?|ft\\.?|featuring)\\s+(.+)$",
               options: [.caseInsensitive]
           ) {
            let tRange = NSRange(cleanTitle.startIndex..<cleanTitle.endIndex, in: cleanTitle)
            if let match = trailingRx.firstMatch(in: cleanTitle, options: [], range: tRange),
               match.numberOfRanges > 1,
               let r = Range(match.range(at: 1), in: cleanTitle) {
                var clause = String(cleanTitle[r])
                if let parenIdx = clause.firstIndex(where: { $0 == "(" || $0 == "[" }) {
                    clause = String(clause[..<parenIdx])
                }
                let trimmed = clause.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    featClauses.append(trimmed)
                }
            }
        }

        let splitRx = try? NSRegularExpression(
            pattern: "\\s*(?:,|&|;|\\band\\b|\\bx\\b|\\bfeat\\.?\\b|\\bft\\.?\\b|\\bwith\\b)\\s*",
            options: [.caseInsensitive]
        )
        for clause in featClauses {
            var remaining = clause
            for known in knownArtists where known.count >= 2 {
                if wordBoundaryMatches(known, in: remaining) {
                    addArtist(known)
                    remaining = replacingWordBoundary(known, in: remaining)
                }
            }
            if let splitRx {
                let rRange = NSRange(remaining.startIndex..<remaining.endIndex, in: remaining)
                let replaced = splitRx.stringByReplacingMatches(in: remaining, options: [], range: rRange, withTemplate: "\n")
                for part in replaced.split(separator: "\n") {
                    addArtist(String(part))
                }
            } else {
                addArtist(remaining)
            }
        }

        // Also match known library artists appearing in the song title (matching "Featured On" behavior)
        if !cleanTitle.isEmpty {
            let titleLower = cleanTitle.lowercased()
            for known in knownArtists where known.count >= 2 {
                let kl = known.lowercased()
                if seen.contains(kl) { continue }
                if kl == "future" && titleLower.contains("future nostalgia") { continue }
                if wordBoundaryMatches(known, in: cleanTitle) {
                    addArtist(known)
                }
            }
        }

        if excludedKey.isEmpty {
            return result
        }
        return result.filter { $0.lowercased() != excludedKey }
    }

    func albums(forArtist artistName: String) -> [JamAlbumSummary] {
        let target = artistName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !target.isEmpty else { return [] }

        var albumMap: [String: (name: String, coverTrack: JamTrack, count: Int)] = [:]
        for track in tracks {
            let trackArtist = track.artist.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let albumTrimmed = track.album.trimmingCharacters(in: .whitespacesAndNewlines)
            guard trackArtist == target, !albumTrimmed.isEmpty else { continue }
            let key = albumTrimmed.lowercased()
            if let existing = albumMap[key] {
                albumMap[key] = (existing.name, existing.coverTrack, existing.count + 1)
            } else {
                albumMap[key] = (albumTrimmed, track, 1)
            }
        }

        return albumMap.values
            .map { JamAlbumSummary(name: $0.name, artist: artistName, coverTrack: $0.coverTrack, songCount: $0.count) }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    func searchLibrary(query: String) -> (tracks: [JamTrack], artists: [String], albums: [JamAlbumSummary]) {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return ([], [], []) }

        var matchedTracks: [JamTrack] = []
        var artistSet: [String: String] = [:]
        var albumMap: [String: (name: String, artist: String, coverTrack: JamTrack, count: Int)] = [:]

        for track in tracks {
            let titleLower = track.title.lowercased()
            let artistLower = track.artist.lowercased()
            let albumLower = track.album.lowercased()

            if titleLower.contains(q) || artistLower.contains(q) || albumLower.contains(q) {
                matchedTracks.append(track)
            }
            if !track.artist.isEmpty && artistLower.contains(q) && artistSet[artistLower] == nil {
                artistSet[artistLower] = track.artist
            }
            if !track.album.isEmpty && (albumLower.contains(q) || artistLower.contains(q)) {
                let key = "\(artistLower)::\(albumLower)"
                if let existing = albumMap[key] {
                    albumMap[key] = (existing.name, existing.artist, existing.coverTrack, existing.count + 1)
                } else {
                    albumMap[key] = (track.album, track.artist, track, 1)
                }
            }
        }

        let sortedArtists = artistSet.values.sorted { lhs, rhs in
            let lStarts = lhs.lowercased().hasPrefix(q)
            let rStarts = rhs.lowercased().hasPrefix(q)
            if lStarts != rStarts { return lStarts }
            return lhs.localizedCaseInsensitiveCompare(rhs) == .orderedAscending
        }

        let sortedAlbums = albumMap.values
            .map { JamAlbumSummary(name: $0.name, artist: $0.artist, coverTrack: $0.coverTrack, songCount: $0.count) }
            .sorted { lhs, rhs in
                let lStarts = lhs.name.lowercased().hasPrefix(q)
                let rStarts = rhs.name.lowercased().hasPrefix(q)
                if lStarts != rStarts { return lStarts }
                return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
            }

        return (matchedTracks, Array(sortedArtists.prefix(12)), Array(sortedAlbums.prefix(12)))
    }

    func artistImageURL(for artistName: String) -> URL? {
        artistImageURLs[artistName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()]
    }

    func loadArtistImage(for artistName: String) async -> URL? {
        let key = artistName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !key.isEmpty else { return nil }
        if let existing = artistImageURLs[key] { return existing }
        guard await ensureAuthToken() else { return nil }

        if let url = try? await JamAPIClient.shared.fetchArtistImageURL(name: artistName) {
            artistImageURLs[key] = url
            saveArtistImagesToDisk(artistImageURLs)
            return url
        }
        return nil
    }

    func formattedReleaseDate(forAlbum album: String, artist: String?) -> String? {
        let key = albumReleaseCacheKey(album: album, artist: artist)
        guard let raw = albumReleaseDates[key], !raw.isEmpty else { return nil }
        return Self.formatReleaseDate(raw)
    }

    func loadAlbumReleaseDate(album: String, artist: String?) async {
        let key = albumReleaseCacheKey(album: album, artist: artist)
        if albumReleaseDates[key] != nil { return }
        guard await ensureAuthToken() else { return }

        if let raw = try? await JamAPIClient.shared.fetchAlbumReleaseDate(album: album, artist: artist) {
            albumReleaseDates[key] = raw
            saveAlbumReleaseDatesToDisk(albumReleaseDates)
        }
    }

    private func albumReleaseCacheKey(album: String, artist: String?) -> String {
        "\((artist ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased())::\(album.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())"
    }

    static func formatReleaseDate(_ rawDate: String) -> String {
        let trimmed = rawDate.trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = trimmed.split(separator: "-")
        guard let yearStr = parts.first, let year = Int(yearStr), year > 0 else { return trimmed }
        if parts.count < 2 { return String(year) }
        guard let month = Int(parts[1]), (1...12).contains(month) else { return String(year) }
        let day = parts.count >= 3 ? Int(parts[2]) : nil

        var comps = DateComponents()
        comps.calendar = Calendar(identifier: .gregorian)
        comps.timeZone = TimeZone(secondsFromGMT: 0)
        comps.year = year
        comps.month = month
        comps.day = (day != nil && (1...31).contains(day!)) ? day! : 1
        guard let date = comps.date else { return String(year) }

        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.timeZone = TimeZone(secondsFromGMT: 0)
        fmt.dateFormat = (day != nil && (1...31).contains(day!)) ? "MMM d, yyyy" : "MMM yyyy"
        return fmt.string(from: date)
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

        await loadWishlist(force: force)
        await preloadUserPlaylistTracks(force: force)
    }

    func preloadUserPlaylistTracks(force: Bool = false) async {
        guard await ensureAuthToken() else { return }
        for pl in userPlaylists {
            if !force && playlistTracks[pl.id] != nil { continue }
            if let loaded = try? await JamAPIClient.shared.fetchPlaylistTracks(id: pl.id) {
                playlistTracks[pl.id] = loaded
                updatePlaylistSongCount(id: pl.id, count: loaded.count)
            }
        }
    }

    func playlistsAvailableToAdd(trackId: String, excludingPlaylistId: String? = nil) -> [JamPlaylist] {
        userPlaylists.filter { pl in
            if let excluding = excludingPlaylistId, pl.id == excluding {
                return false
            }
            if let existing = playlistTracks[pl.id], existing.contains(where: { $0.id == trackId }) {
                return false
            }
            return true
        }
    }

    func addTrack(_ track: JamTrack, toPlaylist playlistId: String) async {
        guard !track.isPreview, await ensureAuthToken() else { return }
        var current = playlistTracks[playlistId] ?? []
        if current.contains(where: { $0.id == track.id }) { return }

        current.append(track)
        playlistTracks[playlistId] = current
        if let idx = userPlaylists.firstIndex(where: { $0.id == playlistId }) {
            userPlaylists[idx].songCount = max(userPlaylists[idx].songCount + 1, current.count)
            savePlaylistsToDisk(userPlaylists)
        }

        do {
            try await JamAPIClient.shared.addTrackToPlaylist(playlistId: playlistId, trackId: track.id)
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        } catch {
            playlistTracks[playlistId]?.removeAll { $0.id == track.id }
            if let idx = userPlaylists.firstIndex(where: { $0.id == playlistId }) {
                userPlaylists[idx].songCount = max(0, userPlaylists[idx].songCount - 1)
                savePlaylistsToDisk(userPlaylists)
            }
            errorMessage = error.localizedDescription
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
            let loadedTracks: [JamTrack]
            switch playlist.id {
            case "smart:favorites":
                loadedTracks = try await JamAPIClient.shared.fetchFavorites()
            case "smart:wishlist":
                loadedTracks = try await JamAPIClient.shared.fetchWishlist()
            case "smart:newest":
                loadedTracks = try await JamAPIClient.shared.fetchRecentlyAdded()
            case "smart:recent":
                if tracks.isEmpty { await loadTracksLibrary() }
                await loadRecentlyPlayed()
                loadedTracks = recentlyPlayedTracks
            case "smart:charts":
                loadedTracks = try await loadChartTracksResolved()
            case "smart:random", "smart:genre:upbeat", "smart:genre:chill", "smart:genre:flow":
                if tracks.isEmpty { await loadTracksLibrary() }
                loadedTracks = buildSmartMixTracks(for: playlist.id, force: force)
            default:
                loadedTracks = try await JamAPIClient.shared.fetchPlaylistTracks(id: playlist.id)
            }
            playlistTracks[playlist.id] = loadedTracks
            updatePlaylistSongCount(id: playlist.id, count: loadedTracks.count)
            return loadedTracks
        } catch {
            errorMessage = error.localizedDescription
            return playlistTracks[playlist.id] ?? []
        }
    }

    // MARK: - Mutations

    func playlistImageURL(for playlist: JamPlaylist) -> URL? {
        JamAPIClient.shared.playlistImageURL(for: playlist, version: playlistImageVersions[playlist.id])
    }

    func uploadPlaylistImage(playlistId: String, image: UIImage) async -> Bool {
        guard await ensureAuthToken() else { return false }
        let cropped = Self.squareResizedImage(image, side: 500)
        guard let jpegData = cropped.jpegData(compressionQuality: 0.82) else { return false }
        let dataURL = "data:image/jpeg;base64,\(jpegData.base64EncodedString())"

        do {
            try await JamAPIClient.shared.uploadPlaylistImage(playlistId: playlistId, imageDataURL: dataURL)
            let version = Int(Date().timeIntervalSince1970)
            playlistImageVersions[playlistId] = version
            UserDefaults.standard.set(playlistImageVersions, forKey: "jam_native_playlist_image_versions")

            if let pl = userPlaylists.first(where: { $0.id == playlistId }),
               let url = JamAPIClient.shared.playlistImageURL(for: pl, version: version) {
                JamImageCache.shared.storeImage(cropped, for: url)
            }
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            return true
        } catch {
            errorMessage = error.localizedDescription
            return false
        }
    }

    private static func squareResizedImage(_ image: UIImage, side: CGFloat) -> UIImage {
        let targetSize = CGSize(width: side, height: side)
        let rendererFormat = UIGraphicsImageRendererFormat()
        rendererFormat.scale = 1
        rendererFormat.opaque = true
        let renderer = UIGraphicsImageRenderer(size: targetSize, format: rendererFormat)
        return renderer.image { _ in
            let w = image.size.width
            let h = image.size.height
            guard w > 0, h > 0 else { return }
            let scale = max(side / w, side / h)
            let drawW = w * scale
            let drawH = h * scale
            let origin = CGPoint(x: (side - drawW) / 2, y: (side - drawH) / 2)
            image.draw(in: CGRect(origin: origin, size: CGSize(width: drawW, height: drawH)))
        }
    }

    func createPlaylist(name: String) async -> JamPlaylist? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, await ensureAuthToken() else { return nil }
        do {
            if let created = try await JamAPIClient.shared.createPlaylist(name: trimmed) {
                userPlaylists.insert(created, at: 0)
                savePlaylistsToDisk(userPlaylists)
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
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func reorderTracks(in playlistId: String, from source: IndexSet, to destination: Int) async {
        guard var updated = playlistTracks[playlistId],
              !updated.isEmpty,
              await ensureAuthToken() else { return }
        let previous = updated
        updated.move(fromOffsets: source, toOffset: destination)
        playlistTracks[playlistId] = updated

        do {
            try await JamAPIClient.shared.replacePlaylistTracks(playlistId: playlistId, trackIds: updated.map(\.id))
        } catch {
            playlistTracks[playlistId] = previous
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

    var wishlistCount: Int {
        playlistTracks["smart:wishlist"]?.count ?? 0
    }

    func loadWishlist(force: Bool = false) async {
        if !force && playlistTracks["smart:wishlist"] != nil { return }
        guard await ensureAuthToken() else { return }
        if let items = try? await JamAPIClient.shared.fetchWishlist() {
            playlistTracks["smart:wishlist"] = items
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
        for i in tracks.indices where tracks[i].id == trackId {
            tracks[i].starred = starred
        }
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

    private var tracksCacheFile: URL {
        cacheDir.appendingPathComponent("tracks.json")
    }

    private var playlistsCacheFile: URL {
        cacheDir.appendingPathComponent("playlists.json")
    }

    private var smartMixCoversCacheFile: URL {
        cacheDir.appendingPathComponent("smart_mix_covers.json")
    }

    private var artistImagesCacheFile: URL {
        cacheDir.appendingPathComponent("artist_images.json")
    }

    private var albumReleaseDatesCacheFile: URL {
        cacheDir.appendingPathComponent("album_release_dates.json")
    }

    private func loadCachedTracksFromDisk() {
        guard let data = try? Data(contentsOf: tracksCacheFile),
              let decoded = try? JSONDecoder().decode([JamTrack].self, from: data) else {
            return
        }
        self.tracks = decoded
        rebuildLibraryMatchIndex()
    }

    private func saveTracksToDisk(_ items: [JamTrack]) {
        guard let data = try? JSONEncoder().encode(items) else { return }
        try? data.write(to: tracksCacheFile, options: .atomic)
    }

    private func loadCachedArtistImagesFromDisk() {
        guard let data = try? Data(contentsOf: artistImagesCacheFile),
              let decoded = try? JSONDecoder().decode([String: String].self, from: data) else {
            return
        }
        var map: [String: URL] = [:]
        for (k, v) in decoded {
            if let url = URL(string: v) { map[k] = url }
        }
        self.artistImageURLs = map
    }

    private func saveArtistImagesToDisk(_ map: [String: URL]) {
        let raw = map.mapValues(\.absoluteString)
        guard let data = try? JSONEncoder().encode(raw) else { return }
        try? data.write(to: artistImagesCacheFile, options: .atomic)
    }

    private func loadCachedAlbumReleaseDatesFromDisk() {
        guard let data = try? Data(contentsOf: albumReleaseDatesCacheFile),
              let decoded = try? JSONDecoder().decode([String: String].self, from: data) else {
            return
        }
        self.albumReleaseDates = decoded
    }

    private func saveAlbumReleaseDatesToDisk(_ map: [String: String]) {
        guard let data = try? JSONEncoder().encode(map) else { return }
        try? data.write(to: albumReleaseDatesCacheFile, options: .atomic)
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
