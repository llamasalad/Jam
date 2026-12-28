import SwiftUI
import UIKit

struct TrackRowView: View {
    let track: JamTrack
    let isActive: Bool
    let isPlaying: Bool
    var showArtwork: Bool = true
    var showArtist: Bool = true
    var showAlbumInSubtitle: Bool = false
    var showDuration: Bool = true
    var showGoToArtist: Bool = true
    var showGoToAlbum: Bool = true
    var showRemoveAction: Bool = false
    var removeActionLabel: String = "Remove from Playlist"
    var showInLibraryBadge: Bool = false
    var currentPlaylistId: String? = nil
    var excludedArtistName: String? = nil
    let onTap: () -> Void
    let onAddToQueue: () -> Void
    let onToggleStar: () -> Void
    let onGoToArtist: () -> Void
    var onSelectArtist: ((String) -> Void)? = nil
    let onGoToAlbum: () -> Void
    var onRemove: (() -> Void)? = nil

    private var playback: PlaybackStateManager { .shared }

    private var subtitleText: String {
        let artistPart = (showArtist && !track.artist.isEmpty) ? track.artist : ""
        let albumPart = (showAlbumInSubtitle && !track.album.isEmpty) ? track.album : ""
        if !artistPart.isEmpty && !albumPart.isEmpty {
            return "\(artistPart) · \(albumPart)"
        }
        return artistPart.isEmpty ? albumPart : artistPart
    }

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 12) {
                if showArtwork {
                    CachedArtworkView(url: JamAPIClient.shared.coverArtURL(for: track, size: 120)) {
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .fill(Color(.tertiarySystemFill))
                            .overlay(
                                Image(systemName: "music.note")
                                    .font(.system(size: 15, weight: .medium))
                                    .foregroundStyle(.secondary)
                            )
                    }
                    .frame(width: 46, height: 46)
                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                }

                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(track.title.isEmpty ? "Untitled" : track.title)
                            .font(.body.weight(.medium))
                            .foregroundStyle(isActive ? playback.themeAccentColor : Color.primary)
                            .lineLimit(1)

                        if isActive {
                            NativeMusicBarsView(isPlaying: isPlaying)
                        }
                    }

                    if !subtitleText.isEmpty || showInLibraryBadge {
                        HStack(spacing: 6) {
                            if !subtitleText.isEmpty {
                                Text(subtitleText)
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            if showInLibraryBadge {
                                InLibraryBadgeView()
                                    .fixedSize()
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if showDuration && !track.formattedDuration.isEmpty {
                    Text(track.formattedDuration)
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.vertical, showArtwork ? 4 : 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            if !track.isPreview {
                Button(action: onAddToQueue) {
                    Label("Queue", systemImage: "text.badge.plus")
                }
                .tint(playback.themeAccentColor)
            }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: showRemoveAction) {
            if showRemoveAction, let onRemove {
                Button(role: .destructive, action: onRemove) {
                    Label("Remove", systemImage: "trash")
                }
                .tint(.red)
            }
        }
        .contextMenu {
            if !track.isPreview {
                Button(action: onAddToQueue) {
                    Label("Add to Queue", systemImage: "text.badge.plus")
                }
                AddToPlaylistMenuView(track: track, excludingPlaylistId: currentPlaylistId)
                Button(action: onToggleStar) {
                    Label(
                        track.starred ? "Remove from Favorites" : "Add to Favorites",
                        systemImage: track.starred ? "star.slash" : "star"
                    )
                }
                if showGoToArtist {
                    GoToArtistMenuView(
                        title: track.title,
                        artist: track.artist,
                        excludingArtist: excludedArtistName,
                        onSelectArtist: { artistName in
                            if let onSelectArtist {
                                onSelectArtist(artistName)
                            } else {
                                onGoToArtist()
                            }
                        }
                    )
                }
                if showGoToAlbum && !track.album.isEmpty {
                    Button(action: onGoToAlbum) {
                        Label("Go to Album", systemImage: "square.stack")
                    }
                }
            } else if !showRemoveAction {
                let isWishlisted = LibraryStore.shared.isWishlisted(id: track.id)
                if isWishlisted {
                    Button(role: .destructive) {
                        _ = Task { await LibraryStore.shared.removeFromWishlist(id: track.id) }
                    } label: {
                        Label("Remove from Wishlist", systemImage: "bookmark.slash")
                    }
                    .tint(.red)
                } else {
                    Button {
                        UINotificationFeedbackGenerator().notificationOccurred(.success)
                        _ = Task { await LibraryStore.shared.addToWishlist(track) }
                    } label: {
                        Label("Add to Wishlist", systemImage: "bookmark")
                    }
                }
            }
            if showRemoveAction, let onRemove {
                if !track.isPreview {
                    Divider()
                }
                Button(role: .destructive, action: onRemove) {
                    Label(removeActionLabel, systemImage: "trash")
                }
                .tint(.red)
            }
        }
    }
}

struct InLibraryBadgeView: View {
    private var playback: PlaybackStateManager { .shared }

    var body: some View {
        Text("In Library")
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(playback.themeAccentColor)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(playback.themeAccentColor.opacity(0.16), in: Capsule())
    }
}

struct GoToArtistMenuView: View {
    let title: String
    let artist: String
    var excludingArtist: String? = nil
    let onSelectArtist: (String) -> Void

    private var artists: [String] {
        LibraryStore.shared.artistsForTrack(title: title, artist: artist, excluding: excludingArtist)
    }

    @ViewBuilder
    var body: some View {
        if artists.count > 1 {
            Menu {
                ForEach(artists, id: \.self) { name in
                    Button(name) {
                        onSelectArtist(name)
                    }
                }
            } label: {
                Label("Go to Artist", systemImage: "person.wave.2")
            }
        } else if let single = artists.first {
            Button {
                onSelectArtist(single)
            } label: {
                Label("Go to Artist", systemImage: "person.wave.2")
            }
        }
    }
}

struct AddToPlaylistMenuView: View {
    let track: JamTrack
    var excludingPlaylistId: String? = nil
    private var store: LibraryStore { .shared }

    var body: some View {
        let available = store.playlistsAvailableToAdd(trackId: track.id, excludingPlaylistId: excludingPlaylistId)
        if !track.isPreview && !available.isEmpty {
            Menu {
                ForEach(available) { playlist in
                    Button(playlist.name) {
                        _ = Task { await store.addTrack(track, toPlaylist: playlist.id) }
                    }
                }
            } label: {
                Label("Add to Playlist", systemImage: "music.note.list")
            }
        }
    }
}

struct NativeMusicBarsView: View {
    let isPlaying: Bool
    @State private var animate = false

    var body: some View {
        HStack(alignment: .bottom, spacing: 2) {
            bar(height: isPlaying ? (animate ? 12 : 4) : 3, duration: 0.48)
            bar(height: isPlaying ? (animate ? 5 : 13) : 3, duration: 0.36)
            bar(height: isPlaying ? (animate ? 10 : 4) : 3, duration: 0.54)
        }
        .frame(width: 13, height: 13, alignment: .bottom)
        .onAppear {
            if isPlaying { animate = true }
        }
        .onChange(of: isPlaying) { _, playing in
            animate = playing
        }
    }

    @ViewBuilder
    private func bar(height: CGFloat, duration: Double) -> some View {
        Capsule()
            .fill(PlaybackStateManager.shared.themeAccentColor)
            .frame(width: 3, height: height)
            .animation(
                isPlaying
                    ? .easeInOut(duration: duration).repeatForever(autoreverses: true)
                    : .easeOut(duration: 0.2),
                value: animate
            )
            .animation(.easeOut(duration: 0.2), value: isPlaying)
    }
}
