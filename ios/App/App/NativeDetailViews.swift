import SwiftUI
import UIKit

// MARK: - Native Album Detail View

struct NativeAlbumDetailView: View {
    let route: JamAlbumRoute
    @Binding var showExpandedPlayer: Bool
    let onNavigate: (JamNativeRoute) -> Void

    private var store: LibraryStore { .shared }
    private var playback: PlaybackStateManager { .shared }

    @State private var dominantColor: Color?

    private var tracks: [JamTrack] {
        store.tracks(forAlbum: route.name, preferredArtist: route.artist)
    }

    private var coverTrack: JamTrack? {
        tracks.first
    }

    private var artistName: String {
        let fromTrack = coverTrack?.artist.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !fromTrack.isEmpty { return fromTrack }
        let fromRoute = route.artist?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return fromRoute.isEmpty ? "Unknown Artist" : fromRoute
    }

    private var hasInteractiveArtist: Bool {
        artistName != "Unknown Artist"
    }

    private var releaseDateText: String? {
        store.formattedReleaseDate(forAlbum: route.name, artist: hasInteractiveArtist ? artistName : nil)
    }

    private var topSafeAreaInset: CGFloat {
        (UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first?.windows.first { $0.isKeyWindow }?
            .safeAreaInsets.top) ?? 54
    }

    var body: some View {
        List {
            Section {
                albumHeader
                    .listRowInsets(EdgeInsets())
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }

            tracksSection
        }
        .listStyle(.plain)
        .contentMargins(.top, 0, for: .scrollContent)
        .ignoresSafeArea(edges: .top)
        .safeAreaInset(edge: .bottom) {
            if playback.hasSong {
                MiniPlayerView(showExpandedPlayer: $showExpandedPlayer)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 8)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.hidden, for: .navigationBar)
        .refreshable {
            await store.loadTracksLibrary(force: true)
            await store.loadAlbumReleaseDate(album: route.name, artist: hasInteractiveArtist ? artistName : nil)
        }
        .task(id: route) {
            await store.loadTracksLibrary()
            await store.loadAlbumReleaseDate(album: route.name, artist: hasInteractiveArtist ? artistName : nil)
        }
    }

    private var albumHeader: some View {
        VStack(spacing: 16) {
            CachedArtworkView(
                url: coverTrack.flatMap { JamAPIClient.shared.coverArtURL(for: $0, size: 500) },
                onImageLoaded: { img in
                    if let extracted = JamImageCache.extractDominantColor(from: img) {
                        withAnimation(.easeInOut(duration: 0.35)) {
                            dominantColor = extracted
                        }
                    }
                }
            ) {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(Color(.secondarySystemFill))
                    .overlay(
                        Image(systemName: "square.stack")
                            .font(.system(size: 52, weight: .medium))
                            .foregroundStyle(playback.themeAccentColor)
                    )
            }
            .frame(width: 256, height: 256)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .shadow(color: .black.opacity(0.32), radius: 16, y: 8)
            .padding(.top, topSafeAreaInset + 52)

            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 5) {
                    Text(route.name)
                        .font(.title2.bold())
                        .lineLimit(2)

                    subtitleRow
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                HStack(spacing: 12) {
                    Button {
                        playAll(shuffled: true)
                    } label: {
                        Image(systemName: "shuffle")
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(playback.themeAccentColor)
                            .frame(width: 36, height: 36)
                    }
                    .buttonStyle(.plain)
                    .disabled(tracks.isEmpty)

                    Button {
                        playAll(shuffled: false)
                    } label: {
                        Image(systemName: "play.fill")
                            .font(.title2)
                            .foregroundStyle(playback.themeAccentColor)
                            .frame(width: 36, height: 36)
                    }
                    .buttonStyle(.plain)
                    .disabled(tracks.isEmpty)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 16)
        }
        .frame(maxWidth: .infinity)
        .background(
            LinearGradient(
                colors: [
                    dominantColor ?? Color(.systemBackground),
                    Color(.systemBackground)
                ],
                startPoint: .top,
                endPoint: .bottom
            )
        )
    }

    private var subtitleRow: some View {
        HStack(spacing: 5) {
            if hasInteractiveArtist {
                Button {
                    onNavigate(.artist(JamArtistRoute(name: artistName)))
                } label: {
                    Text(artistName)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                .buttonStyle(.plain)
            } else {
                Text(artistName)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }

            Text("·")
                .foregroundStyle(.secondary)

            Text("\(tracks.count) song\(tracks.count == 1 ? "" : "s")")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .fixedSize()

            if let date = releaseDateText {
                Text("·")
                    .foregroundStyle(.secondary)
                Text(date)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize()
            }
        }
    }

    @ViewBuilder
    private var tracksSection: some View {
        Section {
            if store.isLoadingTracks && tracks.isEmpty {
                HStack {
                    Spacer()
                    ProgressView()
                        .padding(.vertical, 32)
                    Spacer()
                }
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            } else if tracks.isEmpty {
                Text("No songs found in this album")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 32)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            } else {
                ForEach(Array(tracks.enumerated()), id: \.offset) { _, track in
                    TrackRowView(
                        track: track,
                        isActive: playback.currentTrackId == track.id,
                        isPlaying: playback.isPlaying,
                        showArtwork: false,
                        showArtist: false,
                        showGoToArtist: true,
                        showGoToAlbum: false,
                        onTap: {
                            playback.playTrack(id: track.id, queueIds: tracks.map(\.id), shuffled: false)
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
                        onGoToAlbum: {}
                    )
                }
            }
        }
    }

    private func playAll(shuffled: Bool) {
        guard let first = shuffled ? tracks.randomElement() : tracks.first else { return }
        playback.playTrack(id: first.id, queueIds: tracks.map(\.id), shuffled: shuffled)
    }
}

// MARK: - Native Artist Detail View

struct NativeArtistDetailView: View {
    let route: JamArtistRoute
    @Binding var showExpandedPlayer: Bool
    let onNavigate: (JamNativeRoute) -> Void

    private var store: LibraryStore { .shared }
    private var playback: PlaybackStateManager { .shared }

    @State private var dominantColor: Color?

    private var trackGroups: (primary: [JamTrack], featured: [JamTrack]) {
        store.tracks(forArtist: route.name)
    }

    private var allTracks: [JamTrack] {
        trackGroups.featured + trackGroups.primary
    }

    private var artistAlbums: [JamAlbumSummary] {
        store.albums(forArtist: route.name)
    }

    private var artistImageURL: URL? {
        store.artistImageURL(for: route.name)
    }

    var body: some View {
        List {
            Section {
                artistHeaderAndAlbums
                    .listRowInsets(EdgeInsets())
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }

            if !trackGroups.featured.isEmpty {
                featuredTracksSection
            }

            primaryTracksSection
        }
        .listStyle(.plain)
        .contentMargins(.top, 0, for: .scrollContent)
        .ignoresSafeArea(edges: .top)
        .safeAreaInset(edge: .bottom) {
            if playback.hasSong {
                MiniPlayerView(showExpandedPlayer: $showExpandedPlayer)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 8)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.hidden, for: .navigationBar)
        .refreshable {
            await store.loadTracksLibrary(force: true)
            _ = await store.loadArtistImage(for: route.name)
        }
        .task(id: route.name) {
            await store.loadTracksLibrary()
            _ = await store.loadArtistImage(for: route.name)
        }
    }

    private var artistHeaderAndAlbums: some View {
        VStack(alignment: .leading, spacing: 0) {
            CachedArtworkView(
                url: artistImageURL,
                onImageLoaded: { img in
                    if let extracted = JamImageCache.extractDominantColor(from: img) {
                        withAnimation(.easeInOut(duration: 0.35)) {
                            dominantColor = extracted
                        }
                    }
                }
            ) {
                Rectangle()
                    .fill(Color(.secondarySystemFill))
                    .overlay(
                        Image(systemName: "person.fill")
                            .font(.system(size: 64, weight: .light))
                            .foregroundStyle(.secondary)
                    )
            }
            .frame(maxWidth: .infinity)
            .frame(height: 340)
            .clipped()
            .mask(
                LinearGradient(
                    stops: [
                        .init(color: .black, location: 0.0),
                        .init(color: .black, location: 0.55),
                        .init(color: .clear, location: 1.0)
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
            )

            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(route.name)
                        .font(.system(size: 34, weight: .bold))
                        .lineLimit(2)

                    Text("\(allTracks.count) song\(allTracks.count == 1 ? "" : "s")")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                Button {
                    playAllShuffled()
                } label: {
                    Image(systemName: "play.fill")
                        .font(.title2)
                        .foregroundStyle(playback.themeAccentColor)
                        .frame(width: 40, height: 40)
                }
                .buttonStyle(.plain)
                .disabled(allTracks.isEmpty)
            }
            .padding(.horizontal, 16)
            .padding(.top, 4)
            .padding(.bottom, artistAlbums.isEmpty ? 16 : 12)

            if !artistAlbums.isEmpty {
                albumsCarousel
                    .padding(.bottom, 14)
            }
        }
        .frame(maxWidth: .infinity)
        .background(
            LinearGradient(
                colors: [
                    dominantColor ?? Color(.systemBackground),
                    Color(.systemBackground)
                ],
                startPoint: .top,
                endPoint: .bottom
            )
        )
    }

    private var albumsCarousel: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            LazyHStack(spacing: 12) {
                ForEach(artistAlbums) { album in
                    Button {
                        onNavigate(.album(JamAlbumRoute(name: album.name, artist: album.artist)))
                    } label: {
                        ZStack(alignment: .bottomLeading) {
                            CachedArtworkView(url: JamAPIClient.shared.coverArtURL(for: album.coverTrack, size: 300)) {
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .fill(Color(.secondarySystemFill))
                                    .overlay(
                                        Image(systemName: "square.stack")
                                            .font(.title3)
                                            .foregroundStyle(.secondary)
                                    )
                            }
                            .frame(width: 124, height: 124)
                            .clipped()

                            LinearGradient(
                                colors: [.clear, .black.opacity(0.75)],
                                startPoint: .center,
                                endPoint: .bottom
                            )

                            Text(album.name)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.white)
                                .lineLimit(2)
                                .padding(8)
                        }
                        .frame(width: 124, height: 124)
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 16)
        }
    }

    @ViewBuilder
    private var primaryTracksSection: some View {
        Section {
            if store.isLoadingTracks && allTracks.isEmpty {
                HStack {
                    Spacer()
                    ProgressView()
                        .padding(.vertical, 32)
                    Spacer()
                }
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            } else if allTracks.isEmpty {
                Text("No songs found for this artist")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 32)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            } else {
                ForEach(Array(trackGroups.primary.enumerated()), id: \.offset) { _, track in
                    TrackRowView(
                        track: track,
                        isActive: playback.currentTrackId == track.id,
                        isPlaying: playback.isPlaying,
                        showArtwork: true,
                        showArtist: false,
                        showGoToArtist: false,
                        showGoToAlbum: true,
                        onTap: {
                            playback.playTrack(id: track.id, queueIds: allTracks.map(\.id), shuffled: false)
                        },
                        onAddToQueue: {
                            playback.addTrackToQueue(id: track.id)
                        },
                        onToggleStar: {
                            _ = Task { await store.toggleStar(for: track, in: "") }
                        },
                        onGoToArtist: {},
                        onGoToAlbum: {
                            onNavigate(.album(JamAlbumRoute(name: track.album, artist: track.artist)))
                        }
                    )
                }
            }
        } header: {
            if !trackGroups.featured.isEmpty && !trackGroups.primary.isEmpty {
                Text("Songs")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .padding(.top, 12)
            }
        }
    }

    private var featuredTracksSection: some View {
        Section {
            ForEach(Array(trackGroups.featured.enumerated()), id: \.offset) { _, track in
                TrackRowView(
                    track: track,
                    isActive: playback.currentTrackId == track.id,
                    isPlaying: playback.isPlaying,
                    showArtwork: true,
                    showArtist: true,
                    showGoToArtist: true,
                    showGoToAlbum: true,
                    onTap: {
                        playback.playTrack(id: track.id, queueIds: allTracks.map(\.id), shuffled: false)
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
                    onGoToAlbum: {
                        onNavigate(.album(JamAlbumRoute(name: track.album, artist: track.artist)))
                    }
                )
            }
        } header: {
            Text("Featured On")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)
        }
    }

    private func playAllShuffled() {
        guard let first = allTracks.randomElement() else { return }
        playback.playTrack(id: first.id, queueIds: allTracks.map(\.id), shuffled: true)
    }
}
