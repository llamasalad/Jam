import SwiftUI
import UIKit

struct NativePlaylistsView: View {
    private var store: LibraryStore { .shared }
    private var playback: PlaybackStateManager { .shared }

    let onSelectPlaylist: (JamPlaylist) -> Void
    let onOpenWebSmartPlaylist: (JamPlaylist) -> Void

    @State private var showCreateAlert = false
    @State private var newPlaylistName = ""
    @State private var playlistToRename: JamPlaylist? = nil
    @State private var renameText = ""
    @State private var playlistToDelete: JamPlaylist? = nil

    var body: some View {
        List {
            Section {
                if store.userPlaylists.isEmpty && store.isLoadingPlaylists {
                    HStack {
                        Spacer()
                        ProgressView()
                            .padding(.vertical, 16)
                        Spacer()
                    }
                    .listRowBackground(Color.clear)
                } else if store.userPlaylists.isEmpty {
                    VStack(spacing: 8) {
                        Text("No playlists yet")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        Button("Create Playlist") {
                            newPlaylistName = ""
                            showCreateAlert = true
                        }
                        .buttonStyle(.bordered)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 16)
                    .listRowBackground(Color.clear)
                } else {
                    ForEach(store.userPlaylists) { playlist in
                        PlaylistRowView(playlist: playlist)
                            .contentShape(Rectangle())
                            .onTapGesture {
                                onSelectPlaylist(playlist)
                            }
                            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                Button(role: .destructive) {
                                    playlistToDelete = playlist
                                } label: {
                                    Label("Delete", systemImage: "trash")
                                }
                            }
                            .contextMenu {
                                Button {
                                    renameText = playlist.name
                                    playlistToRename = playlist
                                } label: {
                                    Label("Rename", systemImage: "pencil")
                                }
                                Button(role: .destructive) {
                                    playlistToDelete = playlist
                                } label: {
                                    Label("Delete Playlist", systemImage: "trash")
                                }
                            }
                    }
                }
            } header: {
                HStack {
                    Text("Playlists")
                    Spacer()
                    Button {
                        newPlaylistName = ""
                        showCreateAlert = true
                    } label: {
                        Image(systemName: "plus")
                            .font(.subheadline.weight(.semibold))
                    }
                }
            }

            Section("Smart Playlists") {
                ForEach(store.smartPlaylists) { playlist in
                    PlaylistRowView(playlist: playlist)
                        .contentShape(Rectangle())
                        .onTapGesture {
                            if playlist.supportsNativeDetail {
                                onSelectPlaylist(playlist)
                            } else {
                                onOpenWebSmartPlaylist(playlist)
                            }
                        }
                }
            }

            if let error = store.errorMessage, store.userPlaylists.isEmpty {
                Section {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.automatic)
        .refreshable {
            await store.loadPlaylists(force: true)
        }
        .task {
            await store.loadPlaylists()
        }
        .alert("New Playlist", isPresented: $showCreateAlert) {
            TextField("Playlist name", text: $newPlaylistName)
            Button("Cancel", role: .cancel) {}
            Button("Create") {
                let name = newPlaylistName
                Task { await store.createPlaylist(name: name) }
            }
        }
        .alert("Rename Playlist", isPresented: Binding(
            get: { playlistToRename != nil },
            set: { if !$0 { playlistToRename = nil } }
        )) {
            TextField("Playlist name", text: $renameText)
            Button("Cancel", role: .cancel) { playlistToRename = nil }
            Button("Save") {
                if let pl = playlistToRename {
                    let updated = renameText
                    playlistToRename = nil
                    Task { await store.renamePlaylist(id: pl.id, newName: updated) }
                }
            }
        }
        .confirmationDialog(
            "Delete \"\(playlistToDelete?.name ?? "Playlist")\"?",
            isPresented: Binding(
                get: { playlistToDelete != nil },
                set: { if !$0 { playlistToDelete = nil } }
            ),
            titleVisibility: .visible
        ) {
            Button("Delete", role: .destructive) {
                if let pl = playlistToDelete {
                    playlistToDelete = nil
                    Task { await store.deletePlaylist(id: pl.id) }
                }
            }
            Button("Cancel", role: .cancel) { playlistToDelete = nil }
        }
    }
}

private struct PlaylistRowView: View {
    let playlist: JamPlaylist

    var body: some View {
        HStack(spacing: 14) {
            playlistArtwork
                .frame(width: 54, height: 54)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))

            VStack(alignment: .leading, spacing: 3) {
                Text(playlist.name)
                    .font(.body.weight(.semibold))
                    .lineLimit(1)

                if !playlist.isSmart {
                    Text("\(playlist.songCount) song\(playlist.songCount == 1 ? "" : "s")")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            Spacer()

            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.tertiary)
        }
        .padding(.vertical, 3)
    }

    @ViewBuilder
    private var playlistArtwork: some View {
        if playlist.isSmart {
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(Color(.secondarySystemFill))
                .overlay(
                    Image(systemName: playlist.sfSymbol)
                        .font(.system(size: 20, weight: .semibold))
                        .foregroundStyle(Color.accentColor)
                )
        } else {
            CachedArtworkView(url: JamAPIClient.shared.playlistImageURL(for: playlist)) {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(Color(.secondarySystemFill))
                    .overlay(
                        Image(systemName: "music.note.list")
                            .font(.system(size: 20, weight: .semibold))
                            .foregroundStyle(Color.accentColor)
                    )
            }
        }
    }
}

// MARK: - Native Playlist Detail View

struct NativePlaylistDetailView: View {
    let playlist: JamPlaylist
    @Binding var showExpandedPlayer: Bool
    let onNavigateToWebDetail: () -> Void

    private var store: LibraryStore { .shared }
    private var playback: PlaybackStateManager { .shared }

    @Environment(\.dismiss) private var dismiss
    @State private var filterText = ""
    @State private var showSearchBar = false
    @State private var showRenameAlert = false
    @State private var renameText = ""
    @State private var showDeleteConfirm = false

    private var livePlaylist: JamPlaylist {
        store.userPlaylists.first(where: { $0.id == playlist.id }) ?? playlist
    }

    private var tracks: [JamTrack] {
        store.playlistTracks[playlist.id] ?? []
    }

    private var filteredTracks: [JamTrack] {
        let q = filterText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return tracks }
        return tracks.filter {
            $0.title.lowercased().contains(q)
                || $0.artist.lowercased().contains(q)
                || $0.album.lowercased().contains(q)
        }
    }

    private var isLoading: Bool {
        store.loadingPlaylistIds.contains(playlist.id) && tracks.isEmpty
    }

    var body: some View {
        List {
            Section {
                headerView
                    .listRowInsets(EdgeInsets())
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }

            if showSearchBar {
                Section {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass")
                            .foregroundStyle(.secondary)
                        TextField("Filter in playlist", text: $filterText)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                        if !filterText.isEmpty {
                            Button {
                                filterText = ""
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .foregroundStyle(.secondary)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }

            Section {
                if isLoading {
                    HStack {
                        Spacer()
                        ProgressView()
                            .padding(.vertical, 32)
                        Spacer()
                    }
                    .listRowBackground(Color.clear)
                } else if filteredTracks.isEmpty {
                    Text(tracks.isEmpty ? "No songs in this playlist" : "No matching songs")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .center)
                        .padding(.vertical, 32)
                        .listRowBackground(Color.clear)
                } else {
                    ForEach(Array(filteredTracks.enumerated()), id: \.offset) { index, track in
                        TrackRowView(
                            track: track,
                            isActive: playback.currentTrackId == track.id,
                            isPlaying: playback.isPlaying,
                            showRemoveAction: !playlist.isSmart && filterText.isEmpty,
                            onTap: {
                                playTrack(track)
                            },
                            onAddToQueue: {
                                playback.addTrackToQueue(id: track.id)
                            },
                            onToggleStar: {
                                Task { await store.toggleStar(for: track, in: playlist.id) }
                            },
                            onGoToArtist: {
                                onNavigateToWebDetail()
                                playback.openArtistDetail(named: track.artist)
                            },
                            onGoToAlbum: {
                                onNavigateToWebDetail()
                                playback.openAlbumDetail(named: track.album)
                            },
                            onRemove: !playlist.isSmart && filterText.isEmpty ? {
                                Task { await store.removeTrack(at: index, from: playlist.id) }
                            } : nil
                        )
                    }
                }
            }
        }
        .listStyle(.plain)
        .safeAreaInset(edge: .bottom) {
            if playback.hasSong {
                MiniPlayerView(showExpandedPlayer: $showExpandedPlayer)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 8)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !livePlaylist.isSmart {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button {
                            renameText = livePlaylist.name
                            showRenameAlert = true
                        } label: {
                            Label("Rename", systemImage: "pencil")
                        }
                        Button(role: .destructive) {
                            showDeleteConfirm = true
                        } label: {
                            Label("Delete Playlist", systemImage: "trash")
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                    }
                }
            }
        }
        .refreshable {
            _ = await store.loadTracks(for: playlist, force: true)
        }
        .task(id: playlist.id) {
            _ = await store.loadTracks(for: playlist)
        }
        .alert("Rename Playlist", isPresented: $showRenameAlert) {
            TextField("Playlist name", text: $renameText)
            Button("Cancel", role: .cancel) {}
            Button("Save") {
                let updated = renameText
                Task { await store.renamePlaylist(id: playlist.id, newName: updated) }
            }
        }
        .confirmationDialog("Delete \"\(livePlaylist.name)\"?", isPresented: $showDeleteConfirm, titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                Task {
                    await store.deletePlaylist(id: playlist.id)
                    dismiss()
                }
            }
            Button("Cancel", role: .cancel) {}
        }
    }

    private var headerView: some View {
        VStack(spacing: 16) {
            detailCover
                .frame(width: 240, height: 240)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .shadow(color: .black.opacity(0.25), radius: 14, y: 8)
                .padding(.top, 12)

            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(livePlaylist.name)
                        .font(.title.bold())
                        .lineLimit(2)

                    if livePlaylist.showsTrackCount {
                        let count = tracks.isEmpty ? livePlaylist.songCount : tracks.count
                        Text("\(count) song\(count == 1 ? "" : "s")")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                HStack(spacing: 14) {
                    Button {
                        withAnimation(.easeInOut(duration: 0.2)) {
                            showSearchBar.toggle()
                            if !showSearchBar { filterText = "" }
                        }
                    } label: {
                        Image(systemName: "magnifyingglass")
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(Color.accentColor)
                            .frame(width: 36, height: 36)
                    }
                    .buttonStyle(.plain)

                    Button {
                        playAll(shuffled: true)
                    } label: {
                        Image(systemName: "shuffle")
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(Color.accentColor)
                            .frame(width: 36, height: 36)
                    }
                    .buttonStyle(.plain)
                    .disabled(filteredTracks.isEmpty)

                    Button {
                        playAll(shuffled: false)
                    } label: {
                        Image(systemName: "play.fill")
                            .font(.title2)
                            .foregroundStyle(Color.accentColor)
                            .frame(width: 36, height: 36)
                    }
                    .buttonStyle(.plain)
                    .disabled(filteredTracks.isEmpty)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 12)
        }
    }

    @ViewBuilder
    private var detailCover: some View {
        if livePlaylist.isSmart {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(Color(.secondarySystemFill))
                .overlay(
                    Image(systemName: livePlaylist.sfSymbol)
                        .font(.system(size: 56, weight: .semibold))
                        .foregroundStyle(Color.accentColor)
                )
        } else {
            CachedArtworkView(url: JamAPIClient.shared.playlistImageURL(for: livePlaylist)) {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(Color(.secondarySystemFill))
                    .overlay(
                        Image(systemName: "music.note.list")
                            .font(.system(size: 56, weight: .semibold))
                            .foregroundStyle(Color.accentColor)
                    )
            }
        }
    }

    private func playTrack(_ track: JamTrack) {
        let list = filteredTracks
        if track.isPreview {
            playback.playPreviewTracks(list, startingAt: track.id)
        } else {
            playback.playTrack(id: track.id, queueIds: list.map(\.id), shuffled: false)
        }
    }

    private func playAll(shuffled: Bool) {
        let list = filteredTracks
        guard let first = shuffled ? list.randomElement() : list.first else { return }
        if first.isPreview {
            let ordered = shuffled ? list.shuffled() : list
            playback.playPreviewTracks(ordered, startingAt: ordered[0].id)
        } else {
            playback.playTrack(id: first.id, queueIds: list.map(\.id), shuffled: shuffled)
        }
    }
}
