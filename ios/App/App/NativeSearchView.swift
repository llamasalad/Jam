import SwiftUI
import UIKit

struct NativeSearchView: View {
    let query: String
    let onNavigate: (JamNativeRoute) -> Void

    private var store: LibraryStore { .shared }
    private var playback: PlaybackStateManager { .shared }

    private var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var results: (tracks: [JamTrack], artists: [String], albums: [JamAlbumSummary]) {
        store.searchLibrary(query: trimmedQuery)
    }

    var body: some View {
        Group {
            if trimmedQuery.isEmpty {
                emptyPromptView
            } else if store.isLoadingTracks && store.tracks.isEmpty {
                VStack(spacing: 12) {
                    ProgressView()
                    Text("Loading library...")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if results.tracks.isEmpty && results.artists.isEmpty && results.albums.isEmpty {
                VStack(spacing: 10) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 36, weight: .light))
                        .foregroundStyle(.secondary)
                    Text("No results for \"\(trimmedQuery)\"")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                resultsList
            }
        }
        .background(Color(.systemBackground))
        .task {
            await store.loadTracksLibrary()
        }
    }

    private var emptyPromptView: some View {
        VStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 38, weight: .light))
                .foregroundStyle(.secondary)
            Text("Search songs, artists, and albums")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var resultsList: some View {
        let searchData = results
        let displayTracks = Array(searchData.tracks.prefix(100))

        return List {
            if !searchData.artists.isEmpty {
                Section("Artists") {
                    ForEach(searchData.artists, id: \.self) { artistName in
                        Button {
                            onNavigate(.artist(JamArtistRoute(name: artistName)))
                        } label: {
                            HStack(spacing: 12) {
                                SearchArtistAvatar(artistName: artistName)
                                Text(artistName)
                                    .font(.body.weight(.medium))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.tertiary)
                            }
                            .padding(.vertical, 3)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }

            if !searchData.albums.isEmpty {
                Section("Albums") {
                    ForEach(searchData.albums) { album in
                        Button {
                            onNavigate(.album(JamAlbumRoute(name: album.name, artist: album.artist)))
                        } label: {
                            HStack(spacing: 12) {
                                CachedArtworkView(url: JamAPIClient.shared.coverArtURL(for: album.coverTrack, size: 120)) {
                                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                                        .fill(Color(.tertiarySystemFill))
                                        .overlay(
                                            Image(systemName: "square.stack")
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                        )
                                }
                                .frame(width: 46, height: 46)
                                .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))

                                VStack(alignment: .leading, spacing: 3) {
                                    Text(album.name)
                                        .font(.body.weight(.medium))
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    Text("\(album.artist) · \(album.songCount) song\(album.songCount == 1 ? "" : "s")")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)

                                Image(systemName: "chevron.right")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.tertiary)
                            }
                            .padding(.vertical, 3)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }

            if !displayTracks.isEmpty {
                Section("Songs") {
                    ForEach(Array(displayTracks.enumerated()), id: \.offset) { _, track in
                        TrackRowView(
                            track: track,
                            isActive: playback.currentTrackId == track.id,
                            isPlaying: playback.isPlaying,
                            onTap: {
                                playback.playTrack(id: track.id, queueIds: displayTracks.map(\.id), shuffled: false)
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
                    }
                }
            }
        }
        .listStyle(.plain)
        .scrollDismissesKeyboard(.immediately)
    }
}

private struct SearchArtistAvatar: View {
    let artistName: String
    private var store: LibraryStore { .shared }

    var body: some View {
        CachedArtworkView(url: store.artistImageURL(for: artistName)) {
            Circle()
                .fill(Color(.tertiarySystemFill))
                .overlay(
                    Image(systemName: "person.fill")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundStyle(.secondary)
                )
        }
        .frame(width: 44, height: 44)
        .clipShape(Circle())
        .task(id: artistName) {
            _ = await store.loadArtistImage(for: artistName)
        }
    }
}
