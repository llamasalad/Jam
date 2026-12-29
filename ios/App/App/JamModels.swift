import Foundation

// Handles Subsonic JSON fields that may come back as either a single object or an array.
struct FlexibleArray<Element: Decodable>: Decodable {
    let elements: [Element]

    init(elements: [Element] = []) {
        self.elements = elements
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let array = try? container.decode([Element].self) {
            self.elements = array
        } else if let single = try? container.decode(Element.self) {
            self.elements = [single]
        } else {
            self.elements = []
        }
    }
}

struct JamTrack: Identifiable, Codable, Hashable {
    let id: String
    let title: String
    let artist: String
    let album: String
    let duration: Double
    let suffix: String
    var starred: Bool
    let genre: String
    let coverArt: String?
    let streamUrl: String?
    let customCoverUrl: String?
    let trackGain: Double?
    let albumGain: Double?
    let trackPeak: Double?
    let albumPeak: Double?
    var addedBy: String?

    var isPreview: Bool {
        if let stream = streamUrl, !stream.isEmpty { return true }
        return id.hasPrefix("deezer:") || id.hasPrefix("http://") || id.hasPrefix("https://")
    }

    var formattedDuration: String {
        guard duration > 0, duration.isFinite else { return "" }
        let total = Int(duration.rounded())
        let mins = total / 60
        let secs = total % 60
        return String(format: "%d:%02d", mins, secs)
    }

    init(
        id: String,
        title: String,
        artist: String = "",
        album: String = "",
        duration: Double = 0,
        suffix: String = "flac",
        starred: Bool = false,
        genre: String = "",
        coverArt: String? = nil,
        streamUrl: String? = nil,
        customCoverUrl: String? = nil,
        trackGain: Double? = nil,
        albumGain: Double? = nil,
        trackPeak: Double? = nil,
        albumPeak: Double? = nil,
        addedBy: String? = nil
    ) {
        self.id = id
        self.title = title
        self.artist = artist
        self.album = album
        self.duration = duration
        self.suffix = suffix
        self.starred = starred
        self.genre = genre
        self.coverArt = coverArt
        self.streamUrl = streamUrl
        self.customCoverUrl = customCoverUrl
        self.trackGain = trackGain
        self.albumGain = albumGain
        self.trackPeak = trackPeak
        self.albumPeak = albumPeak
        self.addedBy = addedBy
    }
}

struct JamPlaylist: Identifiable, Codable, Hashable {
    let id: String
    var name: String
    var songCount: Int
    let coverArt: String?
    let isSmart: Bool

    var sfSymbol: String {
        switch id {
        case "smart:favorites": return "star.fill"
        case "smart:wishlist": return "bookmark.fill"
        case "smart:newest": return "sparkles"
        case "smart:recent": return "clock.arrow.circlepath"
        case "smart:charts": return "chart.line.uptrend.xyaxis"
        case "smart:random": return "dice.fill"
        default:
            if id.hasPrefix("smart:genre:") { return "music.note" }
            return "music.note.list"
        }
    }

    var showsTrackCount: Bool {
        !isSmart || id == "smart:favorites" || id == "smart:wishlist"
    }

    var isDailyMix: Bool {
        id == "smart:random" || id.hasPrefix("smart:genre:")
    }

    var smartMixKey: String? {
        switch id {
        case "smart:random": return "random"
        case "smart:genre:upbeat": return "upbeat"
        case "smart:genre:chill": return "chill"
        case "smart:genre:flow": return "flow"
        default: return nil
        }
    }

    static let smartPlaylists: [JamPlaylist] = [
        JamPlaylist(id: "smart:favorites", name: "Favorites", songCount: 0, coverArt: nil, isSmart: true),
        JamPlaylist(id: "smart:wishlist", name: "Wishlist", songCount: 0, coverArt: nil, isSmart: true),
        JamPlaylist(id: "smart:newest", name: "Recently Added", songCount: 0, coverArt: nil, isSmart: true),
        JamPlaylist(id: "smart:recent", name: "Recently Played", songCount: 0, coverArt: nil, isSmart: true),
        JamPlaylist(id: "smart:random", name: "Daily Mix 1", songCount: 0, coverArt: nil, isSmart: true),
        JamPlaylist(id: "smart:genre:upbeat", name: "Daily Mix 2", songCount: 0, coverArt: nil, isSmart: true),
        JamPlaylist(id: "smart:genre:chill", name: "Daily Mix 3", songCount: 0, coverArt: nil, isSmart: true),
        JamPlaylist(id: "smart:genre:flow", name: "Daily Mix 4", songCount: 0, coverArt: nil, isSmart: true),
        JamPlaylist(id: "smart:charts", name: "Hits", songCount: 0, coverArt: nil, isSmart: true),
    ]
}

// MARK: - Subsonic Wire DTOs

struct SubsonicEnvelope<Body: Decodable>: Decodable {
    let subsonicResponse: Body?

    enum CodingKeys: String, CodingKey {
        case subsonicResponse = "subsonic-response"
    }
}

struct SubsonicStatusBody: Decodable {
    let status: String?
}

struct SubsonicReplayGainDTO: Decodable {
    let trackGain: Double?
    let albumGain: Double?
    let trackPeak: Double?
    let albumPeak: Double?
}

struct SubsonicSongDTO: Decodable {
    let id: String
    let title: String?
    let artist: String?
    let album: String?
    let duration: Double?
    let suffix: String?
    let starred: String?
    let genre: String?
    let coverArt: String?
    let replayGain: SubsonicReplayGainDTO?

    func toTrack(forceStarred: Bool = false) -> JamTrack {
        JamTrack(
            id: id,
            title: title ?? "",
            artist: artist ?? "",
            album: album ?? "",
            duration: duration ?? 0,
            suffix: suffix ?? "flac",
            starred: forceStarred || (starred != nil && !(starred?.isEmpty ?? true)),
            genre: genre ?? "",
            coverArt: coverArt ?? id,
            trackGain: replayGain?.trackGain,
            albumGain: replayGain?.albumGain,
            trackPeak: replayGain?.trackPeak,
            albumPeak: replayGain?.albumPeak
        )
    }
}

struct SubsonicSearch3Body: Decodable {
    struct SearchResult3: Decodable {
        let song: FlexibleArray<SubsonicSongDTO>?
    }
    let searchResult3: SearchResult3?
}

struct SubsonicPlaylistSummaryDTO: Decodable {
    let id: String
    let name: String
    let songCount: Int?
    let coverArt: String?

    func toPlaylist() -> JamPlaylist {
        JamPlaylist(
            id: id,
            name: name,
            songCount: songCount ?? 0,
            coverArt: coverArt,
            isSmart: false
        )
    }
}

struct SubsonicPlaylistsBody: Decodable {
    struct PlaylistsWrapper: Decodable {
        let playlist: FlexibleArray<SubsonicPlaylistSummaryDTO>?
    }
    let playlists: PlaylistsWrapper?
}

struct SubsonicPlaylistDetailBody: Decodable {
    struct PlaylistDetailDTO: Decodable {
        let id: String
        let name: String
        let coverArt: String?
        let entry: FlexibleArray<SubsonicSongDTO>?
    }
    let playlist: PlaylistDetailDTO?
}

struct SubsonicStarred2Body: Decodable {
    struct Starred2Wrapper: Decodable {
        let song: FlexibleArray<SubsonicSongDTO>?
    }
    let starred2: Starred2Wrapper?
}

struct SubsonicAlbumList2Body: Decodable {
    struct AlbumSummaryDTO: Decodable {
        let id: String
        let name: String?
    }
    struct AlbumList2Wrapper: Decodable {
        let album: FlexibleArray<AlbumSummaryDTO>?
    }
    let albumList2: AlbumList2Wrapper?
}

struct SubsonicAlbumBody: Decodable {
    struct AlbumDetailDTO: Decodable {
        let song: FlexibleArray<SubsonicSongDTO>?
    }
    let album: AlbumDetailDTO?
}

struct WishlistItemDTO: Decodable {
    let id: String
    let title: String?
    let artist: String?
    let album: String?
    let coverUrl: String?
    let streamUrl: String?
    let link: String?

    func toTrack() -> JamTrack {
        JamTrack(
            id: id,
            title: title ?? "",
            artist: artist ?? "",
            album: album ?? "",
            duration: 30,
            suffix: "mp3",
            starred: true,
            genre: "",
            coverArt: nil,
            streamUrl: streamUrl ?? link,
            customCoverUrl: coverUrl
        )
    }
}

struct DeezerSearchResponseDTO: Decodable {
    let data: [DeezerSearchTrack]?
}

struct DeezerSearchTrack: Identifiable, Decodable, Hashable {
    struct ArtistDTO: Decodable, Hashable {
        let name: String?
    }
    struct AlbumDTO: Decodable, Hashable {
        let title: String?
        let cover: String?
        let coverMedium: String?

        enum CodingKeys: String, CodingKey {
            case title
            case cover
            case coverMedium = "cover_medium"
        }
    }

    let id: Int
    let title: String?
    let duration: Double?
    let preview: String?
    let artist: ArtistDTO?
    let album: AlbumDTO?

    var wishlistTrackId: String {
        if let p = preview, !p.isEmpty { return p }
        return "deezer:\(id)"
    }

    var coverURL: URL? {
        let str = album?.coverMedium ?? album?.cover ?? ""
        return str.isEmpty ? nil : URL(string: str)
    }

    var formattedDuration: String {
        guard let d = duration, d > 0 else { return "" }
        let total = Int(d.rounded())
        return String(format: "%d:%02d", total / 60, total % 60)
    }

    func toJamTrack() -> JamTrack {
        JamTrack(
            id: wishlistTrackId,
            title: title ?? "",
            artist: artist?.name ?? "",
            album: album?.title ?? "",
            duration: 30,
            suffix: "mp3",
            starred: true,
            genre: "",
            coverArt: nil,
            streamUrl: preview,
            customCoverUrl: album?.coverMedium ?? album?.cover
        )
    }
}

struct ArtistImageResponseDTO: Decodable {
    let picture: String?
}

struct AlbumInfoResponseDTO: Decodable {
    let id: Int?
    let title: String?
    let artist: String?
    let releaseDate: String?
}

struct JamAlbumRoute: Hashable {
    let name: String
    let artist: String?
}

struct JamArtistRoute: Hashable {
    let name: String
}

enum JamNativeRoute: Hashable {
    case playlist(JamPlaylist)
    case album(JamAlbumRoute)
    case artist(JamArtistRoute)
}

struct JamAlbumSummary: Identifiable, Hashable {
    var id: String { "\(artist.lowercased())::\(name.lowercased())" }
    let name: String
    let artist: String
    let coverTrack: JamTrack
    let songCount: Int
}

enum JamLibraryBrowseMode: String, CaseIterable, Identifiable {
    case songs = "Songs"
    case artists = "Artists"
    case albums = "Albums"

    var id: String { rawValue }

    var sfSymbol: String {
        switch self {
        case .songs: return "music.note"
        case .artists: return "person.2"
        case .albums: return "square.stack"
        }
    }
}

struct FlexibleStringID: Decodable {
    let value: String
    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let str = try? container.decode(String.self) {
            self.value = str
        } else if let intVal = try? container.decode(Int.self) {
            self.value = String(intVal)
        } else {
            self.value = ""
        }
    }
}

struct ChartResponseDTO: Decodable {
    let data: [ChartTrackDTO]?
}

struct CanvasMapDTO: Decodable {
    let tracks: [String: String]?
    let albums: [String: String]?
}

struct LyricsPayloadDTO: Decodable {
    let id: Int?
    let source: String?
    let type: String?
    let lyrics: String?
    let syncedLyrics: String?
    let plainLyrics: String?
    let instrumental: Bool?

    var effectiveSynced: String? {
        if let s = syncedLyrics, !s.isEmpty { return s }
        if type == "synced", let l = lyrics, !l.isEmpty { return l }
        return nil
    }

    var effectivePlain: String? {
        if let p = plainLyrics, !p.isEmpty { return p }
        if type == "plain", let l = lyrics, !l.isEmpty { return l }
        return nil
    }
}

struct CuratedLyricsResponseDTO: Decodable {
    let exists: Bool?
    let data: LyricsPayloadDTO?
    let lrclibId: Int?
}

struct ChartTrackDTO: Decodable {
    struct ArtistDTO: Decodable {
        let name: String?
    }
    struct AlbumDTO: Decodable {
        let title: String?
        let cover: String?
        let coverMedium: String?

        enum CodingKeys: String, CodingKey {
            case title
            case cover
            case coverMedium = "cover_medium"
        }
    }

    let id: FlexibleStringID?
    let title: String?
    let duration: Double?
    let preview: String?
    let artist: ArtistDTO?
    let album: AlbumDTO?

    func toPreviewTrack() -> JamTrack {
        let rawId = id?.value ?? UUID().uuidString
        let trackId = (preview != nil && !(preview?.isEmpty ?? true)) ? preview! : "deezer:\(rawId)"
        return JamTrack(
            id: trackId,
            title: title ?? "",
            artist: artist?.name ?? "",
            album: album?.title ?? "",
            duration: duration ?? 30,
            suffix: "mp3",
            starred: false,
            genre: "",
            coverArt: nil,
            streamUrl: preview,
            customCoverUrl: album?.coverMedium ?? album?.cover
        )
    }
}
