import Foundation

enum JamAPIError: LocalizedError {
    case missingAuthToken
    case invalidURL
    case unauthorized
    case serverError(Int)
    case subsonicFailed

    var errorDescription: String? {
        switch self {
        case .missingAuthToken:
            return "Waiting for sign-in session."
        case .invalidURL:
            return "Invalid API URL."
        case .unauthorized:
            return "Session expired. Please sign in again."
        case .serverError(let code):
            return "Server returned HTTP \(code)."
        case .subsonicFailed:
            return "Navidrome rejected the request."
        }
    }
}

final class JamAPIClient {
    static let shared = JamAPIClient()

    private let baseURLString = "https://jam-ei5.pages.dev"
    private let tokenDefaultsKey = "jam_native_auth_token"
    private let session: URLSession

    var authToken: String {
        get { UserDefaults.standard.string(forKey: tokenDefaultsKey) ?? "" }
        set {
            let trimmed = newValue.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty {
                UserDefaults.standard.removeObject(forKey: tokenDefaultsKey)
            } else {
                UserDefaults.standard.set(trimmed, forKey: tokenDefaultsKey)
            }
        }
    }

    private init() {
        let config = URLSessionConfiguration.default
        config.urlCache = URLCache(
            memoryCapacity: 32 * 1024 * 1024,
            diskCapacity: 150 * 1024 * 1024,
            diskPath: "jam_url_cache"
        )
        config.requestCachePolicy = .useProtocolCachePolicy
        self.session = URLSession(configuration: config)
    }

    // MARK: - URL Helpers

    func coverArtURL(for track: JamTrack, size: Int = 200) -> URL? {
        if let custom = track.customCoverUrl, !custom.isEmpty, let url = URL(string: custom) {
            return url
        }
        let artId = track.coverArt ?? track.id
        return coverArtURL(id: artId, size: size)
    }

    func coverArtURL(id: String?, size: Int = 200) -> URL? {
        guard let id = id, !id.isEmpty, !authToken.isEmpty else { return nil }
        var comps = URLComponents(string: "\(baseURLString)/api/subsonic/getCoverArt")
        comps?.queryItems = [
            URLQueryItem(name: "id", value: id),
            URLQueryItem(name: "size", value: String(size)),
            URLQueryItem(name: "token", value: authToken),
        ]
        return comps?.url
    }

    func streamURL(for track: JamTrack, quality: String, retryNonce: Int? = nil) -> URL? {
        if let rawStream = track.streamUrl, !rawStream.isEmpty {
            return URL(string: rawStream)
        }
        if track.id.hasPrefix("http://") || track.id.hasPrefix("https://") {
            return URL(string: track.id)
        }
        if track.id.hasPrefix("deezer:") || authToken.isEmpty {
            return nil
        }
        var comps = URLComponents(string: "\(baseURLString)/api/subsonic/stream")
        var items = [
            URLQueryItem(name: "id", value: track.id),
            URLQueryItem(name: "token", value: authToken),
        ]
        let isNumericBitrate = !quality.isEmpty && quality.allSatisfy(\.isNumber)
        if isNumericBitrate {
            items.append(URLQueryItem(name: "maxBitRate", value: quality))
            items.append(URLQueryItem(name: "format", value: "mp3"))
        } else {
            items.append(URLQueryItem(name: "format", value: "alac"))
        }
        if let retryNonce {
            items.append(URLQueryItem(name: "_r", value: String(retryNonce)))
        }
        comps?.queryItems = items
        return comps?.url
    }

    func canvasURL(key: String) -> URL? {
        guard !key.isEmpty, !authToken.isEmpty else { return nil }
        var comps = URLComponents(string: "\(baseURLString)/api/canvas")
        comps?.queryItems = [
            URLQueryItem(name: "key", value: key),
            URLQueryItem(name: "token", value: authToken),
        ]
        return comps?.url
    }

    // MARK: - Listening Party API

    func createPartyRoom() async throws -> String {
        let req = try makeRequest(path: "/api/party/create", method: "POST")
        let data = try await send(req)
        struct CreateResponse: Decodable {
            let roomId: String
        }
        let decoded = try JSONDecoder().decode(CreateResponse.self, from: data)
        let clean = decoded.roomId.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard clean.count >= 4 else { throw JamAPIError.serverError(500) }
        return clean
    }

    func partyWebSocketURL(roomId: String, name: String, isReconnect: Bool) -> URL? {
        guard !authToken.isEmpty else { return nil }
        let wsBase = baseURLString
            .replacingOccurrences(of: "https://", with: "wss://")
            .replacingOccurrences(of: "http://", with: "ws://")
        var comps = URLComponents(string: "\(wsBase)/api/party/\(roomId)")
        var items = [
            URLQueryItem(name: "name", value: name),
            URLQueryItem(name: "platform", value: "ios"),
            URLQueryItem(name: "token", value: authToken),
        ]
        if isReconnect {
            items.append(URLQueryItem(name: "reconnect", value: "1"))
        }
        comps?.queryItems = items
        return comps?.url
    }

    func partyInviteURL(roomId: String) -> URL? {
        var comps = URLComponents(string: baseURLString)
        comps?.queryItems = [URLQueryItem(name: "party", value: roomId)]
        return comps?.url
    }

    func verifyAuthToken(_ candidate: String) async -> Bool {
        let trimmed = candidate.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let url = URL(string: "\(baseURLString)/api/status") else { return false }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.setValue(trimmed, forHTTPHeaderField: "x-auth-token")
        req.cachePolicy = .reloadIgnoringLocalCacheData
        guard let (_, response) = try? await session.data(for: req),
              let http = response as? HTTPURLResponse else {
            return false
        }
        return (200..<300).contains(http.statusCode)
    }

    func playlistImageURL(for playlist: JamPlaylist, version: Int? = nil) -> URL? {
        guard !playlist.isSmart, !authToken.isEmpty else { return nil }
        let fallback = coverArtURL(id: playlist.coverArt, size: 400)?.absoluteString ?? ""
        var comps = URLComponents(string: "\(baseURLString)/api/playlists/image")
        var items = [
            URLQueryItem(name: "id", value: playlist.id),
            URLQueryItem(name: "token", value: authToken),
        ]
        if !fallback.isEmpty {
            items.append(URLQueryItem(name: "fallback", value: fallback))
        }
        if let version {
            items.append(URLQueryItem(name: "v", value: String(version)))
        }
        comps?.queryItems = items
        return comps?.url
    }

    // MARK: - Request Plumbing

    private func makeRequest(path: String, queryItems: [URLQueryItem] = [], method: String = "GET") throws -> URLRequest {
        guard !authToken.isEmpty else { throw JamAPIError.missingAuthToken }
        guard var comps = URLComponents(string: "\(baseURLString)\(path)") else {
            throw JamAPIError.invalidURL
        }
        if !queryItems.isEmpty {
            comps.queryItems = queryItems
        }
        guard let url = comps.url else { throw JamAPIError.invalidURL }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue(authToken, forHTTPHeaderField: "x-auth-token")
        return req
    }

    private func send(_ request: URLRequest) async throws -> Data {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw JamAPIError.serverError(0)
        }
        if http.statusCode == 401 {
            throw JamAPIError.unauthorized
        }
        guard (200..<300).contains(http.statusCode) else {
            throw JamAPIError.serverError(http.statusCode)
        }
        return data
    }

    // MARK: - Library & Playlists

    func fetchTracks(forceRefresh: Bool = false) async throws -> [JamTrack] {
        var items = [
            URLQueryItem(name: "query", value: ""),
            URLQueryItem(name: "songCount", value: "50000"),
        ]
        if forceRefresh {
            items.append(URLQueryItem(name: "refresh", value: "true"))
        }
        let req = try makeRequest(path: "/api/subsonic/search3", queryItems: items)
        let data = try await send(req)
        let env = try JSONDecoder().decode(SubsonicEnvelope<SubsonicSearch3Body>.self, from: data)
        let dtos = env.subsonicResponse?.searchResult3?.song?.elements ?? []
        return dtos.map { $0.toTrack() }
    }

    func fetchPlaylists() async throws -> [JamPlaylist] {
        let req = try makeRequest(path: "/api/subsonic/getPlaylists")
        let data = try await send(req)
        let env = try JSONDecoder().decode(SubsonicEnvelope<SubsonicPlaylistsBody>.self, from: data)
        let dtos = env.subsonicResponse?.playlists?.playlist?.elements ?? []
        return dtos.map { $0.toPlaylist() }
    }

    func fetchPlaylistTracks(id: String) async throws -> [JamTrack] {
        let req = try makeRequest(
            path: "/api/subsonic/getPlaylist",
            queryItems: [URLQueryItem(name: "id", value: id)]
        )
        let data = try await send(req)
        let env = try JSONDecoder().decode(SubsonicEnvelope<SubsonicPlaylistDetailBody>.self, from: data)
        let dtos = env.subsonicResponse?.playlist?.entry?.elements ?? []
        return dtos.map { $0.toTrack() }
    }

    func fetchFavorites() async throws -> [JamTrack] {
        let req = try makeRequest(path: "/api/subsonic/getStarred2")
        let data = try await send(req)
        let env = try JSONDecoder().decode(SubsonicEnvelope<SubsonicStarred2Body>.self, from: data)
        let dtos = env.subsonicResponse?.starred2?.song?.elements ?? []
        return dtos.map { $0.toTrack(forceStarred: true) }
    }

    func fetchWishlist() async throws -> [JamTrack] {
        let req = try makeRequest(path: "/api/wishlist")
        let data = try await send(req)
        let items = try JSONDecoder().decode([WishlistItemDTO].self, from: data)
        return items.map { $0.toTrack() }
    }

    func fetchRecentlyAdded(limit: Int = 50) async throws -> [JamTrack] {
        let req = try makeRequest(
            path: "/api/subsonic/getAlbumList2",
            queryItems: [
                URLQueryItem(name: "type", value: "newest"),
                URLQueryItem(name: "size", value: "25"),
            ]
        )
        let data = try await send(req)
        let env = try JSONDecoder().decode(SubsonicEnvelope<SubsonicAlbumList2Body>.self, from: data)
        let albums = env.subsonicResponse?.albumList2?.album?.elements ?? []

        var collected: [JamTrack] = []
        for album in albums {
            if collected.count >= limit { break }
            let albumReq = try makeRequest(
                path: "/api/subsonic/getAlbum",
                queryItems: [URLQueryItem(name: "id", value: album.id)]
            )
            if let albumData = try? await send(albumReq),
               let albumEnv = try? JSONDecoder().decode(SubsonicEnvelope<SubsonicAlbumBody>.self, from: albumData),
               let songs = albumEnv.subsonicResponse?.album?.song?.elements {
                collected.append(contentsOf: songs.map { $0.toTrack() })
            }
        }
        return Array(collected.prefix(limit))
    }

    // MARK: - Playlist & Track Mutations

    func createPlaylist(name: String) async throws -> JamPlaylist? {
        let req = try makeRequest(
            path: "/api/subsonic/createPlaylist",
            queryItems: [URLQueryItem(name: "name", value: name)]
        )
        let data = try await send(req)
        let env = try JSONDecoder().decode(SubsonicEnvelope<SubsonicPlaylistDetailBody>.self, from: data)
        guard let pl = env.subsonicResponse?.playlist else { return nil }
        return JamPlaylist(id: pl.id, name: pl.name, songCount: 0, coverArt: pl.coverArt, isSmart: false)
    }

    func renamePlaylist(id: String, newName: String) async throws {
        let req = try makeRequest(
            path: "/api/subsonic/updatePlaylist",
            queryItems: [
                URLQueryItem(name: "playlistId", value: id),
                URLQueryItem(name: "name", value: newName),
            ]
        )
        let data = try await send(req)
        let env = try JSONDecoder().decode(SubsonicEnvelope<SubsonicStatusBody>.self, from: data)
        if env.subsonicResponse?.status == "failed" {
            throw JamAPIError.subsonicFailed
        }
    }

    func deletePlaylist(id: String) async throws {
        let req = try makeRequest(
            path: "/api/subsonic/deletePlaylist",
            queryItems: [URLQueryItem(name: "id", value: id)]
        )
        _ = try await send(req)
        if let imgReq = try? makeRequest(
            path: "/api/playlists/image",
            queryItems: [URLQueryItem(name: "id", value: id)],
            method: "DELETE"
        ) {
            _ = try? await send(imgReq)
        }
    }

    func uploadPlaylistImage(playlistId: String, imageDataURL: String) async throws {
        var req = try makeRequest(path: "/api/playlists/image", method: "POST")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let payload: [String: String] = ["id": playlistId, "image": imageDataURL]
        req.httpBody = try JSONSerialization.data(withJSONObject: payload)
        _ = try await send(req)
    }

    func addTrackToPlaylist(playlistId: String, trackId: String) async throws {
        let req = try makeRequest(
            path: "/api/subsonic/updatePlaylist",
            queryItems: [
                URLQueryItem(name: "playlistId", value: playlistId),
                URLQueryItem(name: "songIdToAdd", value: trackId),
            ]
        )
        let data = try await send(req)
        let env = try JSONDecoder().decode(SubsonicEnvelope<SubsonicStatusBody>.self, from: data)
        if env.subsonicResponse?.status == "failed" {
            throw JamAPIError.subsonicFailed
        }
    }

    func removeTrackFromPlaylist(playlistId: String, songIndex: Int) async throws {
        let req = try makeRequest(
            path: "/api/subsonic/updatePlaylist",
            queryItems: [
                URLQueryItem(name: "playlistId", value: playlistId),
                URLQueryItem(name: "songIndexToRemove", value: String(songIndex)),
            ]
        )
        let data = try await send(req)
        let env = try JSONDecoder().decode(SubsonicEnvelope<SubsonicStatusBody>.self, from: data)
        if env.subsonicResponse?.status == "failed" {
            throw JamAPIError.subsonicFailed
        }
    }

    func replacePlaylistTracks(playlistId: String, trackIds: [String]) async throws {
        var req = try makeRequest(path: "/api/subsonic/createPlaylist", method: "POST")
        req.setValue("application/x-www-form-urlencoded; charset=utf-8", forHTTPHeaderField: "Content-Type")
        var comps = URLComponents()
        var items = [URLQueryItem(name: "playlistId", value: playlistId)]
        for tid in trackIds {
            items.append(URLQueryItem(name: "songId", value: tid))
        }
        comps.queryItems = items
        req.httpBody = (comps.percentEncodedQuery ?? "").data(using: .utf8)
        let data = try await send(req)
        let env = try JSONDecoder().decode(SubsonicEnvelope<SubsonicStatusBody>.self, from: data)
        if env.subsonicResponse?.status == "failed" {
            throw JamAPIError.subsonicFailed
        }
    }

    func starTrack(id: String, starred: Bool) async throws {
        let path = starred ? "/api/subsonic/star" : "/api/subsonic/unstar"
        let req = try makeRequest(path: path, queryItems: [URLQueryItem(name: "id", value: id)])
        let data = try await send(req)
        let env = try JSONDecoder().decode(SubsonicEnvelope<SubsonicStatusBody>.self, from: data)
        if env.subsonicResponse?.status == "failed" {
            throw JamAPIError.subsonicFailed
        }
    }

    // MARK: - Artist Image & Deezer Wishlist Search

    func fetchArtistImageURL(name: String) async throws -> URL? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let req = try makeRequest(
            path: "/api/artist-image",
            queryItems: [URLQueryItem(name: "name", value: trimmed)]
        )
        let data = try await send(req)
        let dto = try JSONDecoder().decode(ArtistImageResponseDTO.self, from: data)
        guard let pic = dto.picture, !pic.isEmpty else { return nil }
        return URL(string: pic)
    }

    func fetchAlbumReleaseDate(album: String, artist: String?) async throws -> String? {
        let cleanAlbum = album.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanAlbum.isEmpty else { return nil }
        var items = [URLQueryItem(name: "album", value: cleanAlbum)]
        let cleanArtist = (artist ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !cleanArtist.isEmpty {
            items.append(URLQueryItem(name: "artist", value: cleanArtist))
        }
        let req = try makeRequest(path: "/api/album-info", queryItems: items)
        let data = try await send(req)
        let dto = try JSONDecoder().decode(AlbumInfoResponseDTO.self, from: data)
        let raw = (dto.releaseDate ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return raw.isEmpty ? nil : raw
    }

    func searchDeezer(query: String, limit: Int = 30) async throws -> [DeezerSearchTrack] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        let req = try makeRequest(
            path: "/api/search/deezer",
            queryItems: [
                URLQueryItem(name: "q", value: trimmed),
                URLQueryItem(name: "limit", value: String(limit)),
            ]
        )
        let data = try await send(req)
        let dto = try JSONDecoder().decode(DeezerSearchResponseDTO.self, from: data)
        return dto.data ?? []
    }

    func addToWishlist(_ track: JamTrack) async throws {
        var req = try makeRequest(path: "/api/wishlist", method: "POST")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let payload: [String: Any] = [
            "id": track.id,
            "title": track.title,
            "artist": track.artist,
            "album": track.album,
            "coverUrl": track.customCoverUrl ?? "",
            "streamUrl": track.streamUrl ?? "",
            "link": track.streamUrl ?? "",
        ]
        req.httpBody = try JSONSerialization.data(withJSONObject: payload)
        _ = try await send(req)
    }

    func removeFromWishlist(id: String) async throws {
        var req = try makeRequest(path: "/api/wishlist", method: "DELETE")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: ["id": id])
        _ = try await send(req)
    }

    func fetchChartTracks() async throws -> [ChartTrackDTO] {
        let req = try makeRequest(path: "/api/chart")
        let data = try await send(req)
        let dto = try JSONDecoder().decode(ChartResponseDTO.self, from: data)
        return dto.data ?? []
    }

    // MARK: - Canvas & Lyrics

    func fetchCanvasMap() async throws -> CanvasMapDTO {
        let req = try makeRequest(path: "/api/canvas-map")
        let data = try await send(req)
        return try JSONDecoder().decode(CanvasMapDTO.self, from: data)
    }

    func fetchCuratedLyrics(title: String, artist: String) async throws -> CuratedLyricsResponseDTO {
        let req = try makeRequest(
            path: "/api/lyrics/curated",
            queryItems: [
                URLQueryItem(name: "title", value: title),
                URLQueryItem(name: "artist", value: artist),
            ]
        )
        let data = try await send(req)
        return try JSONDecoder().decode(CuratedLyricsResponseDTO.self, from: data)
    }

    func fetchLyricsSearchById(_ id: Int) async throws -> LyricsPayloadDTO? {
        let req = try makeRequest(
            path: "/api/lyrics/search",
            queryItems: [URLQueryItem(name: "id", value: String(id))]
        )
        let data = try await send(req)
        let items = try JSONDecoder().decode([LyricsPayloadDTO].self, from: data)
        return items.first(where: { $0.id == id }) ?? items.first
    }

    func fetchLyrics(title: String, artist: String, album: String) async throws -> LyricsPayloadDTO {
        let req = try makeRequest(
            path: "/api/lyrics",
            queryItems: [
                URLQueryItem(name: "title", value: title),
                URLQueryItem(name: "artist", value: artist),
                URLQueryItem(name: "album", value: album),
            ]
        )
        let data = try await send(req)
        return try JSONDecoder().decode(LyricsPayloadDTO.self, from: data)
    }
}
