import SwiftUI
import UIKit

private enum JamSongSortOrder: String, CaseIterable, Identifiable {
    case titleAsc = "title_asc"
    case titleDesc = "title_desc"
    case artist = "artist"
    case album = "album"
    case durationDesc = "duration_desc"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .titleAsc: return "Title (A–Z)"
        case .titleDesc: return "Title (Z–A)"
        case .artist: return "Artist"
        case .album: return "Album"
        case .durationDesc: return "Duration"
        }
    }

    var shortLabel: String {
        switch self {
        case .titleAsc: return "Title"
        case .titleDesc: return "Title Z–A"
        case .artist: return "Artist"
        case .album: return "Album"
        case .durationDesc: return "Duration"
        }
    }
}

private enum JamAlbumSortOrder: String, CaseIterable, Identifiable {
    case nameAsc = "name_asc"
    case nameDesc = "name_desc"
    case artistAsc = "artist_asc"
    case trackCountDesc = "count_desc"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .nameAsc: return "Album (A–Z)"
        case .nameDesc: return "Album (Z–A)"
        case .artistAsc: return "Artist (A–Z)"
        case .trackCountDesc: return "Most Songs"
        }
    }
}

struct NativeHomeView: View {
    let onNavigate: (JamNativeRoute) -> Void

    private var store: LibraryStore { .shared }
    private var playback: PlaybackStateManager { .shared }

    @State private var refreshSpin = 0

    private let twoColumns = [
        GridItem(.flexible(), spacing: 12),
        GridItem(.flexible(), spacing: 12),
    ]

    var body: some View {
        ScrollView {
            homeContent
        }
        .background(Color(.systemBackground))
        .refreshable {
            await store.loadHomeData(force: true)
        }
        .task {
            await store.loadHomeData()
        }
    }

    // MARK: - Home Content

    private var homeContent: some View {
        LazyVStack(alignment: .leading, spacing: 36) {
            if store.isLoadingTracks && store.tracks.isEmpty {
                VStack(spacing: 12) {
                    ProgressView()
                    Text("Loading library...")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity)
                .padding(.top, 80)
            } else {
                smartMixesGrid

                if !store.suggestedTracks.isEmpty {
                    discoverSection
                }

                if !upcomingQueueItems.isEmpty {
                    upNextSection
                }

                if !visibleRecentlyPlayed.isEmpty {
                    recentlyPlayedSection
                }

                if !store.recentlyAddedTracks.isEmpty {
                    recentlyAddedSection
                }
            }
        }
        .padding(.top, 8)
        .padding(.bottom, 32)
    }

    // MARK: - Daily Mixes + Hits Grid

    private var homeMixPlaylists: [JamPlaylist] {
        let targetIds = ["smart:random", "smart:genre:upbeat", "smart:genre:chill", "smart:genre:flow", "smart:charts"]
        return targetIds.compactMap { id in
            store.smartPlaylists.first(where: { $0.id == id })
        }
    }

    private var smartMixesGrid: some View {
        LazyVGrid(columns: twoColumns, spacing: 12) {
            ForEach(homeMixPlaylists) { playlist in
                Button {
                    onNavigate(.playlist(playlist))
                } label: {
                    HomeSmartMixCard(playlist: playlist)
                }
                .buttonStyle(.plain)
            }

            HomeCollectionPagerCard(onNavigate: onNavigate)
        }
        .padding(.horizontal, 16)
    }

    // MARK: - Discover Carousel

    private var discoverSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Text("Discover")
                    .font(.title3.bold())

                Button {
                    refreshSpin += 1
                    store.refreshSuggestedTracks(force: true)
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(playback.themeAccentColor)
                        .rotationEffect(.degrees(Double(refreshSpin) * 360))
                        .animation(.easeInOut(duration: 0.45), value: refreshSpin)
                }
                .buttonStyle(.plain)

                Spacer()
            }
            .padding(.horizontal, 16)

            trackCarousel(tracks: store.suggestedTracks, queueTracks: store.tracks, enableShuffle: true)
        }
    }

    // MARK: - Up Next Carousel

    private struct UpcomingQueueItem: Identifiable {
        let index: Int
        let id: String
        let trackId: String
        let title: String
        let artist: String
        let album: String
        let coverUrl: URL?
    }

    private var upcomingQueueItems: [UpcomingQueueItem] {
        let start = playback.queueIndex + 1
        guard start > 0 && start < playback.queue.count else { return [] }
        let slice = playback.queue[start..<min(start + 12, playback.queue.count)]
        return slice.enumerated().compactMap { offset, dict in
            let idx = start + offset
            let trackId = (dict["id"] as? String) ?? ""
            let title = (dict["title"] as? String) ?? "Untitled"
            let artist = (dict["artist"] as? String) ?? ""
            let album = (dict["album"] as? String) ?? ""
            var coverURL: URL? = nil
            if let rawCover = dict["coverUrl"] as? String, !rawCover.isEmpty {
                coverURL = URL(string: rawCover)
            }
            if coverURL == nil && !trackId.isEmpty {
                coverURL = JamAPIClient.shared.coverArtURL(id: trackId, size: 300)
            }
            return UpcomingQueueItem(
                index: idx,
                id: "\(idx)-\(trackId)",
                trackId: trackId,
                title: title,
                artist: artist,
                album: album,
                coverUrl: coverURL
            )
        }
    }

    private var upNextSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Up Next")
                .font(.title3.bold())
                .padding(.horizontal, 16)

            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 12) {
                    ForEach(upcomingQueueItems) { item in
                        Button {
                            playback.playQueueItem(at: item.index)
                        } label: {
                            trackCardView(title: item.title, artist: item.artist, coverURL: item.coverUrl)
                        }
                        .buttonStyle(.plain)
                        .contextMenu {
                            if let track = store.tracks.first(where: { $0.id == item.trackId }) {
                                AddToPlaylistMenuView(track: track)
                                Button {
                                    _ = Task { await store.toggleStar(for: track, in: "") }
                                } label: {
                                    Label(
                                        track.starred ? "Remove from Favorites" : "Add to Favorites",
                                        systemImage: track.starred ? "star.slash" : "star"
                                    )
                                }
                            }
                            GoToArtistMenuView(
                                title: item.title,
                                artist: item.artist,
                                onSelectArtist: { artistName in
                                    onNavigate(.artist(JamArtistRoute(name: artistName)))
                                }
                            )
                            if !item.album.isEmpty {
                                Button {
                                    onNavigate(.album(JamAlbumRoute(name: item.album, artist: item.artist)))
                                } label: {
                                    Label("Go to Album", systemImage: "square.stack")
                                }
                            }
                            Divider()
                            Button(role: .destructive) {
                                playback.removeQueueItem(at: item.index)
                            } label: {
                                Label("Remove from Queue", systemImage: "trash")
                            }
                            .tint(.red)
                        }
                    }
                }
                .padding(.horizontal, 16)
            }
        }
    }

    // MARK: - Recently Played Carousel

    private var visibleRecentlyPlayed: [JamTrack] {
        let currentId = playback.currentTrackId
        let filtered = store.recentlyPlayedTracks.filter { $0.id != currentId }
        return Array(filtered.prefix(12))
    }

    private var recentlyPlayedSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button {
                if let pl = store.smartPlaylists.first(where: { $0.id == "smart:recent" }) {
                    onNavigate(.playlist(pl))
                }
            } label: {
                HStack(spacing: 6) {
                    Text("Recently Played")
                        .font(.title3.bold())
                        .foregroundStyle(.primary)
                    Image(systemName: "chevron.right")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Spacer()
                }
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 16)

            trackCarousel(tracks: visibleRecentlyPlayed)
        }
    }

    // MARK: - Recently Added Carousel

    private var recentlyAddedSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button {
                if let pl = store.smartPlaylists.first(where: { $0.id == "smart:newest" }) {
                    onNavigate(.playlist(pl))
                }
            } label: {
                HStack(spacing: 6) {
                    Text("Recently Added")
                        .font(.title3.bold())
                        .foregroundStyle(.primary)
                    Image(systemName: "chevron.right")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Spacer()
                }
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 16)

            trackCarousel(tracks: Array(store.recentlyAddedTracks.prefix(12)), queueTracks: store.recentlyAddedTracks)
        }
    }

    // MARK: - Shared Carousel Helpers

    private func trackCarousel(tracks: [JamTrack], queueTracks: [JamTrack]? = nil, enableShuffle: Bool = false) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            LazyHStack(spacing: 12) {
                ForEach(Array(tracks.enumerated()), id: \.offset) { _, track in
                    Button {
                        let source = queueTracks ?? tracks
                        playback.playTrack(
                            id: track.id,
                            queueIds: source.map(\.id),
                            shuffled: enableShuffle,
                            explicitShuffle: enableShuffle ? true : nil
                        )
                    } label: {
                        trackCardView(
                            title: track.title,
                            artist: track.artist,
                            coverURL: JamAPIClient.shared.coverArtURL(for: track, size: 300)
                        )
                    }
                    .buttonStyle(.plain)
                    .contextMenu {
                        Button {
                            playback.addTrackToQueue(id: track.id)
                        } label: {
                            Label("Add to Queue", systemImage: "text.badge.plus")
                        }
                        AddToPlaylistMenuView(track: track)
                        Button {
                            _ = Task { await store.toggleStar(for: track, in: "") }
                        } label: {
                            Label(
                                track.starred ? "Remove from Favorites" : "Add to Favorites",
                                systemImage: track.starred ? "star.slash" : "star"
                            )
                        }
                        GoToArtistMenuView(
                            title: track.title,
                            artist: track.artist,
                            onSelectArtist: { artistName in
                                onNavigate(.artist(JamArtistRoute(name: artistName)))
                            }
                        )
                        if !track.album.isEmpty {
                            Button {
                                onNavigate(.album(JamAlbumRoute(name: track.album, artist: track.artist)))
                            } label: {
                                Label("Go to Album", systemImage: "square.stack")
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
        }
    }

    private func trackCardView(title: String, artist: String, coverURL: URL?) -> some View {
        ZStack(alignment: .bottomLeading) {
            CachedArtworkView(url: coverURL) {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(Color(.secondarySystemFill))
                    .overlay(
                        Image(systemName: "music.note")
                            .font(.title2)
                            .foregroundStyle(.secondary)
                    )
            }
            .frame(width: 148, height: 148)
            .clipped()

            LinearGradient(
                colors: [.clear, .black.opacity(0.85)],
                startPoint: .center,
                endPoint: .bottom
            )

            VStack(alignment: .leading, spacing: 2) {
                Text(title.isEmpty ? "Untitled" : title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                    .lineLimit(1)

                if !artist.isEmpty {
                    Text(artist)
                        .font(.caption)
                        .foregroundStyle(.white.opacity(0.75))
                        .lineLimit(1)
                }
            }
            .padding(10)
        }
        .frame(width: 148, height: 148)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}

// MARK: - Native Library View (Songs / Artists / Albums)

struct NativeLibraryView: View {
    let onNavigate: (JamNativeRoute) -> Void

    private var store: LibraryStore { .shared }
    private var playback: PlaybackStateManager { .shared }

    @AppStorage("jam_native_library_browse_mode") private var browseModeRaw: String = JamLibraryBrowseMode.songs.rawValue
    @AppStorage("jam_native_song_sort") private var songSortRaw: String = JamSongSortOrder.titleAsc.rawValue
    @AppStorage("jam_native_artist_sort_desc") private var artistSortDescending: Bool = false
    @AppStorage("jam_native_album_sort") private var albumSortRaw: String = JamAlbumSortOrder.nameAsc.rawValue

    private var browseModeBinding: Binding<JamLibraryBrowseMode> {
        Binding(
            get: { JamLibraryBrowseMode(rawValue: browseModeRaw) ?? .songs },
            set: { browseModeRaw = $0.rawValue }
        )
    }

    private var browseMode: JamLibraryBrowseMode {
        JamLibraryBrowseMode(rawValue: browseModeRaw) ?? .songs
    }

    private var songSortOrder: JamSongSortOrder {
        JamSongSortOrder(rawValue: songSortRaw) ?? .titleAsc
    }

    private var albumSortOrder: JamAlbumSortOrder {
        JamAlbumSortOrder(rawValue: albumSortRaw) ?? .nameAsc
    }

    private let twoColumns = [
        GridItem(.flexible(), spacing: 12),
        GridItem(.flexible(), spacing: 12),
    ]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Picker("Library", selection: browseModeBinding) {
                    ForEach(JamLibraryBrowseMode.allCases) { mode in
                        Text(mode.rawValue).tag(mode)
                    }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)

                if store.isLoadingTracks && store.tracks.isEmpty {
                    VStack(spacing: 12) {
                        ProgressView()
                        Text("Loading library...")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 80)
                } else {
                    switch browseMode {
                    case .songs:
                        songsListContent
                    case .artists:
                        artistsGridContent
                    case .albums:
                        albumsGridContent
                    }
                }
            }
            .padding(.top, 8)
            .padding(.bottom, 32)
        }
        .background(Color(.systemBackground))
        .refreshable {
            await store.loadTracksLibrary(force: true)
        }
        .task {
            await store.loadTracksLibrary()
        }
    }

    private var sortedAllSongs: [JamTrack] {
        switch songSortOrder {
        case .titleAsc:
            return store.tracks.sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
        case .titleDesc:
            return store.tracks.sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedDescending }
        case .artist:
            return store.tracks.sorted {
                let c = $0.artist.localizedCaseInsensitiveCompare($1.artist)
                if c != .orderedSame { return c == .orderedAscending }
                let a = $0.album.localizedCaseInsensitiveCompare($1.album)
                if a != .orderedSame { return a == .orderedAscending }
                return $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending
            }
        case .album:
            return store.tracks.sorted {
                let a = $0.album.localizedCaseInsensitiveCompare($1.album)
                if a != .orderedSame { return a == .orderedAscending }
                return $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending
            }
        case .durationDesc:
            return store.tracks.sorted {
                if $0.duration != $1.duration { return $0.duration > $1.duration }
                return $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending
            }
        }
    }

    private var songsListContent: some View {
        let songs = sortedAllSongs
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text("Songs")
                    .font(.title2.bold())
                Text("\(songs.count)")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Spacer()
                Menu {
                    ForEach(JamSongSortOrder.allCases) { order in
                        Button {
                            songSortRaw = order.rawValue
                        } label: {
                            if songSortOrder == order {
                                Label(order.label, systemImage: "checkmark")
                            } else {
                                Text(order.label)
                            }
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.up.arrow.down")
                            .font(.caption.weight(.semibold))
                        Text(songSortOrder.shortLabel)
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(playback.themeAccentColor)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(playback.themeAccentColor.opacity(0.14), in: Capsule())
                }
            }
            .padding(.horizontal, 16)

            LazyVStack(spacing: 0) {
                ForEach(Array(songs.enumerated()), id: \.offset) { _, track in
                    TrackRowView(
                        track: track,
                        isActive: playback.currentTrackId == track.id,
                        isPlaying: playback.isPlaying,
                        showAlbumInSubtitle: songSortOrder == .album,
                        onTap: {
                            playback.playTrack(id: track.id, queueIds: songs.map(\.id), shuffled: false)
                        },
                        onAddToQueue: {
                            playback.addTrackToQueue(id: track.id)
                        },
                        onToggleStar: {
                            _ = Task { await store.toggleStar(for: track, in: "") }
                        },
                        onGoToArtist: {
                            onNavigate(.artist(JamArtistRoute(name: track.artist)))
                        },
                        onSelectArtist: { artistName in
                            onNavigate(.artist(JamArtistRoute(name: artistName)))
                        },
                        onGoToAlbum: {
                            onNavigate(.album(JamAlbumRoute(name: track.album, artist: track.artist)))
                        }
                    )
                    .padding(.horizontal, 16)
                    Divider()
                        .padding(.leading, 74)
                }
            }
        }
    }

    private var artistsGridContent: some View {
        let artists = artistSortDescending ? Array(store.allArtists.reversed()) : store.allArtists
        return VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 8) {
                Text("Artists")
                    .font(.title2.bold())
                Text("\(artists.count)")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Spacer()
                Menu {
                    Button {
                        artistSortDescending = false
                    } label: {
                        if !artistSortDescending {
                            Label("Name (A–Z)", systemImage: "checkmark")
                        } else {
                            Text("Name (A–Z)")
                        }
                    }
                    Button {
                        artistSortDescending = true
                    } label: {
                        if artistSortDescending {
                            Label("Name (Z–A)", systemImage: "checkmark")
                        } else {
                            Text("Name (Z–A)")
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.up.arrow.down")
                            .font(.caption.weight(.semibold))
                        Text(artistSortDescending ? "Z–A" : "A–Z")
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(playback.themeAccentColor)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(playback.themeAccentColor.opacity(0.14), in: Capsule())
                }
            }
            .padding(.horizontal, 16)

            LazyVGrid(columns: twoColumns, spacing: 16) {
                ForEach(artists, id: \.self) { artistName in
                    Button {
                        onNavigate(.artist(JamArtistRoute(name: artistName)))
                    } label: {
                        HomeArtistCard(artistName: artistName)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 16)
        }
    }

    private var sortedAlbums: [JamAlbumSummary] {
        let base = store.allAlbums
        switch albumSortOrder {
        case .nameAsc:
            return base
        case .nameDesc:
            return Array(base.reversed())
        case .artistAsc:
            return base.sorted {
                let c = $0.artist.localizedCaseInsensitiveCompare($1.artist)
                if c != .orderedSame { return c == .orderedAscending }
                return $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending
            }
        case .trackCountDesc:
            return base.sorted {
                if $0.songCount != $1.songCount { return $0.songCount > $1.songCount }
                return $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending
            }
        }
    }

    private var albumsGridContent: some View {
        let albums = sortedAlbums
        return VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 8) {
                Text("Albums")
                    .font(.title2.bold())
                Text("\(albums.count)")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Spacer()
                Menu {
                    ForEach(JamAlbumSortOrder.allCases) { order in
                        Button {
                            albumSortRaw = order.rawValue
                        } label: {
                            if albumSortOrder == order {
                                Label(order.label, systemImage: "checkmark")
                            } else {
                                Text(order.label)
                            }
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.up.arrow.down")
                            .font(.caption.weight(.semibold))
                        Text(albumSortOrder.label)
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(playback.themeAccentColor)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(playback.themeAccentColor.opacity(0.14), in: Capsule())
                }
            }
            .padding(.horizontal, 16)

            LazyVGrid(columns: twoColumns, spacing: 16) {
                ForEach(albums) { album in
                    Button {
                        onNavigate(.album(JamAlbumRoute(name: album.name, artist: album.artist)))
                    } label: {
                        HomeAlbumCard(album: album)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 16)
        }
    }
}

// MARK: - Smart Mix Card

private struct HomeSmartMixCard: View {
    let playlist: JamPlaylist
    private var store: LibraryStore { .shared }

    private var mixKey: String {
        playlist.smartMixKey ?? (playlist.id == "smart:charts" ? "charts" : "random")
    }

    private var baseColor: Color {
        switch mixKey {
        case "random": return Color(red: 139/255, green: 92/255, blue: 246/255)
        case "upbeat": return Color(red: 244/255, green: 63/255, blue: 94/255)
        case "chill": return Color(red: 16/255, green: 185/255, blue: 129/255)
        case "flow": return Color(red: 14/255, green: 165/255, blue: 233/255)
        default: return Color(red: 177/255, green: 109/255, blue: 21/255)
        }
    }

    private var badgeAccent: Color {
        switch mixKey {
        case "random": return Color(red: 216/255, green: 180/255, blue: 254/255) // #d8b4fe
        case "upbeat": return Color(red: 253/255, green: 164/255, blue: 175/255) // #fda4af
        case "chill": return Color(red: 110/255, green: 231/255, blue: 183/255)  // #6ee7b7
        case "flow": return Color(red: 125/255, green: 211/255, blue: 252/255)   // #7dd3fc
        default: return Color(red: 253/255, green: 224/255, blue: 71/255)        // #fde047
        }
    }

    private var splitBadge: (label: String, number: String?) {
        let parts = playlist.name.split(separator: " ")
        if let last = parts.last, let num = Int(last), parts.count > 1 {
            let label = parts.dropLast().joined(separator: " ")
            return (label, String(format: "%02d", num))
        }
        return (playlist.name, nil)
    }

    var body: some View {
        Color.clear
            .aspectRatio(1, contentMode: .fit)
            .overlay {
                if let coverURL = store.smartMixCoverURLs[playlist.id] {
                    SmartMixCoverView(url: coverURL, mixKey: mixKey)
                        .clipped()
                } else {
                    baseColor
                        .overlay(
                            Image(systemName: playlist.sfSymbol)
                                .font(.system(size: 40, weight: .semibold))
                                .foregroundStyle(.white.opacity(0.45))
                        )
                }
            }
            .overlay(alignment: .bottomLeading) {
                if playlist.isDailyMix {
                    HStack(alignment: .bottom, spacing: 6) {
                        Text(splitBadge.label)
                            .font(.system(size: 16, weight: .bold))
                            .tracking(-0.3)
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                            .foregroundStyle(.white)

                        Spacer(minLength: 4)

                        if let num = splitBadge.number {
                            Text(num)
                                .font(.system(size: 22, weight: .heavy).monospacedDigit())
                                .tracking(-0.6)
                                .foregroundStyle(Color(red: 13/255, green: 13/255, blue: 15/255))
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(badgeAccent)
                        }
                    }
                    .padding(10)
                } else {
                    Text(playlist.name)
                        .font(.title2.bold())
                        .foregroundStyle(.white)
                        .padding(10)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}

// MARK: - Swipeable Playlists / Wishlist / Favorites Card

private struct HomeCollectionPagerCard: View {
    let onNavigate: (JamNativeRoute) -> Void

    private static let savedIdKey = "jam_native_home_collection_card_id"

    private var store: LibraryStore { .shared }
    @State private var selectedId: String = UserDefaults.standard.string(forKey: Self.savedIdKey) ?? ""
    @State private var hasInitializedSelection = false
    @State private var lastAutoSelectedId: String? = nil

    private var items: [JamPlaylist] {
        var list: [JamPlaylist] = store.userPlaylists
        if let wishlist = store.smartPlaylists.first(where: { $0.id == "smart:wishlist" }) {
            list.append(wishlist)
        }
        if let favorites = store.smartPlaylists.first(where: { $0.id == "smart:favorites" }) {
            list.append(favorites)
        }
        return list
    }

    private var itemIds: [String] {
        items.map(\.id)
    }

    private var effectiveSelectedId: String {
        if items.contains(where: { $0.id == selectedId }) {
            return selectedId
        }
        return items.first?.id ?? "smart:wishlist"
    }

    private var visibleDotItems: [JamPlaylist] {
        let maxDots = 5
        guard items.count > maxDots else { return items }
        let currentIdx = items.firstIndex(where: { $0.id == effectiveSelectedId }) ?? 0
        let half = maxDots / 2
        let start = max(0, min(currentIdx - half, items.count - maxDots))
        return Array(items[start..<(start + maxDots)])
    }

    private var trailingDotInset: CGFloat {
        let count = visibleDotItems.count
        guard count > 1 else { return 10 }
        return CGFloat(count) * 6 + CGFloat(count - 1) * 4 + 18
    }

    var body: some View {
        Color.clear
            .aspectRatio(1, contentMode: .fit)
            .overlay {
                if !items.isEmpty {
                    TabView(selection: $selectedId) {
                        ForEach(items) { playlist in
                            HomeCollectionSlideView(playlist: playlist, trailingInset: trailingDotInset)
                                .contentShape(Rectangle())
                                .onTapGesture {
                                    onNavigate(.playlist(playlist))
                                }
                                .tag(playlist.id)
                        }
                    }
                    .tabViewStyle(.page(indexDisplayMode: .never))
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if items.count > 1 {
                    HStack(spacing: 4) {
                        ForEach(visibleDotItems) { item in
                            let isCurrent = item.id == effectiveSelectedId
                            Circle()
                                .fill(isCurrent ? Color.white : Color.white.opacity(0.38))
                                .frame(width: isCurrent ? 6 : 5, height: isCurrent ? 6 : 5)
                                .animation(.easeOut(duration: 0.18), value: effectiveSelectedId)
                        }
                    }
                    .padding(.trailing, 10)
                    .padding(.bottom, 18)
                    .allowsHitTesting(false)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .onAppear {
                reconcileSelection(preferSaved: !hasInitializedSelection)
                hasInitializedSelection = true
            }
            .onChange(of: itemIds) { _, _ in
                reconcileSelection(preferSaved: true)
            }
            .onChange(of: selectedId) { _, newId in
                if newId == lastAutoSelectedId {
                    lastAutoSelectedId = nil
                    return
                }
                guard items.contains(where: { $0.id == newId }) else { return }
                UserDefaults.standard.set(newId, forKey: Self.savedIdKey)
            }
    }

    private func reconcileSelection(preferSaved: Bool) {
        guard !items.isEmpty else { return }
        if preferSaved,
           let saved = UserDefaults.standard.string(forKey: Self.savedIdKey),
           !saved.isEmpty,
           items.contains(where: { $0.id == saved }) {
            if selectedId != saved {
                lastAutoSelectedId = saved
                selectedId = saved
            }
            return
        }
        if !items.contains(where: { $0.id == selectedId }) {
            if let fallback = items.first?.id {
                lastAutoSelectedId = fallback
                selectedId = fallback
            }
        }
    }
}

private struct HomeCollectionSlideView: View {
    let playlist: JamPlaylist
    let trailingInset: CGFloat
    private var playback: PlaybackStateManager { .shared }
    private var store: LibraryStore { .shared }

    private var accentBackground: some View {
        playback.themeAccentColor
            .overlay(
                LinearGradient(
                    colors: [.clear, .black.opacity(0.35)],
                    startPoint: .center,
                    endPoint: .bottom
                )
            )
    }

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            if playlist.isSmart {
                accentBackground
                    .overlay(
                        Image(systemName: playlist.sfSymbol)
                            .font(.system(size: 40, weight: .semibold))
                            .foregroundStyle(.white.opacity(0.45))
                    )
            } else {
                Color.clear
                    .overlay {
                        CachedArtworkView(url: store.playlistImageURL(for: playlist)) {
                            accentBackground
                                .overlay(
                                    Image(systemName: "music.note.list")
                                        .font(.system(size: 40, weight: .semibold))
                                        .foregroundStyle(.white.opacity(0.45))
                                )
                        }
                    }
                    .clipped()

                LinearGradient(
                    colors: [.clear, .black.opacity(0.7)],
                    startPoint: .center,
                    endPoint: .bottom
                )
            }

            Text(playlist.name)
                .font(.title2.bold())
                .foregroundStyle(.white)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
                .padding(.leading, 10)
                .padding(.bottom, 10)
                .padding(.trailing, trailingInset)
        }
        .overlay(alignment: .topTrailing) {
            if playlist.id == "smart:wishlist", store.wishlistCount > 0 {
                Text("\(store.wishlistCount)")
                    .font(.system(size: 12, weight: .bold).monospacedDigit())
                    .foregroundStyle(.white)
                    .padding(.horizontal, 6)
                    .frame(minWidth: 22, minHeight: 22)
                    .background(Color.red, in: Capsule())
                    .shadow(color: .black.opacity(0.28), radius: 4, y: 2)
                    .padding(10)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: - Artists & Albums Grid Cards

private struct HomeArtistCard: View {
    let artistName: String
    private var store: LibraryStore { .shared }

    var body: some View {
        VStack(spacing: 8) {
            CachedArtworkView(url: store.artistImageURL(for: artistName)) {
                Circle()
                    .fill(Color(.secondarySystemFill))
                    .overlay(
                        Image(systemName: "person.fill")
                            .font(.system(size: 36, weight: .light))
                            .foregroundStyle(.secondary)
                    )
            }
            .aspectRatio(1, contentMode: .fill)
            .clipShape(Circle())

            Text(artistName)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)
        }
        .task(id: artistName) {
            _ = await store.loadArtistImage(for: artistName)
        }
    }
}

private struct HomeAlbumCard: View {
    let album: JamAlbumSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            CachedArtworkView(url: JamAPIClient.shared.coverArtURL(for: album.coverTrack, size: 300)) {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(Color(.secondarySystemFill))
                    .overlay(
                        Image(systemName: "square.stack")
                            .font(.title2)
                            .foregroundStyle(.secondary)
                    )
            }
            .aspectRatio(1, contentMode: .fill)
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))

            Text(album.name)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)

            Text(album.artist)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
    }
}
