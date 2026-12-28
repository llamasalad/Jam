import SwiftUI
import UIKit
import PhotosUI

struct NativePlaylistsView: View {
    private var store: LibraryStore { .shared }
    private var playback: PlaybackStateManager { .shared }

    let onSelectPlaylist: (JamPlaylist) -> Void

    @State private var showCreateSheet = false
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
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                } else if store.userPlaylists.isEmpty {
                    VStack(spacing: 8) {
                        Text("No playlists yet")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        Button("Create Playlist") {
                            showCreateSheet = true
                        }
                        .buttonStyle(.bordered)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 16)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                } else {
                    ForEach(store.userPlaylists) { playlist in
                        PlaylistRowView(playlist: playlist)
                            .contentShape(Rectangle())
                            .onTapGesture {
                                onSelectPlaylist(playlist)
                            }
                            .listRowBackground(Color.clear)
                            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                Button(role: .destructive) {
                                    playlistToDelete = playlist
                                } label: {
                                    Label("Delete", systemImage: "trash")
                                }
                                .tint(.red)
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
                                .tint(.red)
                            }
                    }
                }
            } header: {
                HStack {
                    Text("Playlists")
                    Spacer()
                    Button {
                        showCreateSheet = true
                    } label: {
                        Image(systemName: "plus")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(playback.themeAccentColor)
                    }
                }
            }

            Section {
                ForEach(store.smartPlaylists) { playlist in
                    PlaylistRowView(playlist: playlist)
                        .contentShape(Rectangle())
                        .onTapGesture {
                            onSelectPlaylist(playlist)
                        }
                        .listRowBackground(Color.clear)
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
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Color(.systemBackground))
        .refreshable {
            await store.loadPlaylists(force: true)
        }
        .task {
            await store.loadPlaylists()
        }
        .sheet(isPresented: $showCreateSheet) {
            CreatePlaylistSheetView()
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
            .tint(.red)
            Button("Cancel", role: .cancel) { playlistToDelete = nil }
        }
    }
}

private struct PlaylistRowView: View {
    let playlist: JamPlaylist
    private var playback: PlaybackStateManager { .shared }
    private var store: LibraryStore { .shared }

    var body: some View {
        HStack(spacing: 14) {
            playlistArtwork
                .frame(width: 54, height: 54)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))

            VStack(alignment: .leading, spacing: 3) {
                Text(playlist.name)
                    .font(.body.weight(.semibold))
                    .lineLimit(1)

                if !playlist.isSmart || playlist.id == "smart:wishlist" {
                    let count = playlist.id == "smart:wishlist" ? store.wishlistCount : playlist.songCount
                    Text("\(count) song\(count == 1 ? "" : "s")")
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
        if playlist.isDailyMix, let coverURL = store.smartMixCoverURLs[playlist.id] {
            SmartMixCoverView(url: coverURL, mixKey: playlist.smartMixKey ?? "random")
        } else if playlist.isSmart {
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(Color(.secondarySystemFill))
                .overlay(
                    Image(systemName: playlist.sfSymbol)
                        .font(.system(size: 20, weight: .semibold))
                        .foregroundStyle(playback.themeAccentColor)
                )
        } else {
            CachedArtworkView(url: store.playlistImageURL(for: playlist)) {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(Color(.secondarySystemFill))
                    .overlay(
                        Image(systemName: "music.note.list")
                            .font(.system(size: 20, weight: .semibold))
                            .foregroundStyle(playback.themeAccentColor)
                    )
            }
        }
    }
}

struct SmartMixCoverView: View {
    let url: URL
    let mixKey: String

    private var tintColor: Color {
        switch mixKey {
        case "random": return Color(red: 139/255, green: 92/255, blue: 246/255)
        case "upbeat": return Color(red: 244/255, green: 63/255, blue: 94/255)
        case "chill": return Color(red: 16/255, green: 185/255, blue: 129/255)
        case "flow": return Color(red: 14/255, green: 165/255, blue: 233/255)
        default: return Color(red: 177/255, green: 109/255, blue: 21/255)
        }
    }

    var body: some View {
        ZStack {
            tintColor
            CachedArtworkView(url: url) {
                tintColor
            }
            .saturation(0)
            .contrast(1.2)
            .brightness(-0.05)
            .blendMode(.multiply)
        }
    }
}

// MARK: - Native Playlist Detail View

struct NativePlaylistDetailView: View {
    let playlist: JamPlaylist
    let onNavigate: (JamNativeRoute) -> Void

    private var store: LibraryStore { .shared }
    private var playback: PlaybackStateManager { .shared }

    @Environment(\.dismiss) private var dismiss
    @State private var filterText = ""
    @State private var showSearchBar = false
    @State private var showDeezerSearch = false
    @State private var showRenameAlert = false
    @State private var renameText = ""
    @State private var showDeleteConfirm = false
    @State private var showPhotoPicker = false
    @State private var selectedPhotoItem: PhotosPickerItem? = nil
    @State private var isUploadingImage = false
    @State private var isReordering = false
    @State private var dominantColor: Color? = nil

    private var topSafeAreaInset: CGFloat {
        (UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first?.windows.first { $0.isKeyWindow }?
            .safeAreaInsets.top) ?? 54
    }

    private var isWishlist: Bool {
        playlist.id == "smart:wishlist"
    }

    private var isHitsOrWishlist: Bool {
        playlist.id == "smart:charts" || playlist.id == "smart:wishlist"
    }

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

            tracksSection
        }
        .listStyle(.plain)
        .contentMargins(.top, livePlaylist.isSmart ? nil : (0 as CGFloat?), for: .scrollContent)
        .ignoresSafeArea(edges: livePlaylist.isSmart ? Edge.Set() : .top)
        .environment(\.editMode, .constant(isReordering ? .active : .inactive))
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(livePlaylist.isSmart ? Visibility.automatic : Visibility.hidden, for: .navigationBar)
        .toolbar {
            if !livePlaylist.isSmart {
                ToolbarItem(placement: .topBarTrailing) {
                    if isReordering {
                        Button("Done") {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                isReordering = false
                            }
                        }
                        .fontWeight(.semibold)
                    } else {
                        Menu {
                            Button {
                                renameText = livePlaylist.name
                                showRenameAlert = true
                            } label: {
                                Label("Rename", systemImage: "pencil")
                            }
                            Button {
                                showPhotoPicker = true
                            } label: {
                                Label("Change Image", systemImage: "photo")
                            }
                            if tracks.count > 1 {
                                Button {
                                    withAnimation(.easeInOut(duration: 0.2)) {
                                        showSearchBar = false
                                        filterText = ""
                                        isReordering = true
                                    }
                                } label: {
                                    Label("Reorder Songs", systemImage: "arrow.up.arrow.down")
                                }
                            }
                            Button(role: .destructive) {
                                showDeleteConfirm = true
                            } label: {
                                Label("Delete Playlist", systemImage: "trash")
                            }
                            .tint(.red)
                        } label: {
                            Image(systemName: "ellipsis.circle")
                        }
                    }
                }
            }
        }
        .refreshable {
            _ = await store.loadTracks(for: playlist, force: true)
        }
        .task(id: playlist.id) {
            dominantColor = nil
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
            .tint(.red)
            Button("Cancel", role: .cancel) {}
        }
        .sheet(isPresented: $showDeezerSearch) {
            DeezerSearchSheetView()
                .tint(playback.themeAccentColor)
        }
        .photosPicker(isPresented: $showPhotoPicker, selection: $selectedPhotoItem, matching: .images)
        .onChange(of: selectedPhotoItem) { _, newItem in
            guard let newItem else { return }
            selectedPhotoItem = nil
            Task {
                isUploadingImage = true
                defer { isUploadingImage = false }
                if let data = try? await newItem.loadTransferable(type: Data.self),
                   let image = UIImage(data: data) {
                    if let extracted = JamImageCache.extractDominantColor(from: image) {
                        withAnimation(.easeInOut(duration: 0.35)) {
                            dominantColor = extracted
                        }
                    }
                    _ = await store.uploadPlaylistImage(playlistId: livePlaylist.id, image: image)
                }
            }
        }
    }

    @ViewBuilder
    private var tracksSection: some View {
        Section {
            if isLoading {
                HStack {
                    Spacer()
                    ProgressView()
                        .padding(.vertical, 32)
                    Spacer()
                }
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            } else if filteredTracks.isEmpty {
                Text(tracks.isEmpty ? "No songs in this playlist" : "No matching songs")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 32)
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            } else {
                ForEach(Array(filteredTracks.enumerated()), id: \.offset) { index, track in
                    TrackRowView(
                        track: track,
                        isActive: playback.currentTrackId == track.id,
                        isPlaying: playback.isPlaying,
                        showDuration: !isWishlist,
                        showRemoveAction: isWishlist || (!playlist.isSmart && filterText.isEmpty),
                        removeActionLabel: isWishlist ? "Remove from Wishlist" : "Remove from Playlist",
                        showInLibraryBadge: isWishlist
                            ? store.isInLibraryForWishlist(track)
                            : (isHitsOrWishlist && store.isInLibrary(track)),
                        currentPlaylistId: playlist.isSmart ? nil : playlist.id,
                        onTap: {
                            playTrack(track)
                        },
                        onAddToQueue: {
                            playback.addTrackToQueue(id: track.id)
                        },
                        onToggleStar: {
                            _ = Task { await store.toggleStar(for: track, in: playlist.id) }
                        },
                        onGoToArtist: {
                            onNavigate(.artist(JamArtistRoute(name: track.artist)))
                        },
                        onSelectArtist: { artistName in
                            onNavigate(.artist(JamArtistRoute(name: artistName)))
                        },
                        onGoToAlbum: {
                            onNavigate(.album(JamAlbumRoute(name: track.album, artist: track.artist)))
                        },
                        onRemove: removeAction(for: track, at: index)
                    )
                    .moveDisabled(livePlaylist.isSmart || !filterText.isEmpty)
                    .deleteDisabled(true)
                }
                .onMove { source, destination in
                    guard !livePlaylist.isSmart && filterText.isEmpty else { return }
                    _ = Task { await store.reorderTracks(in: playlist.id, from: source, to: destination) }
                }
            }
        }
    }

    private func removeAction(for track: JamTrack, at index: Int) -> (() -> Void)? {
        if isWishlist {
            return {
                _ = Task { await store.removeFromWishlist(id: track.id) }
            }
        }
        if !playlist.isSmart && filterText.isEmpty {
            return {
                _ = Task { await store.removeTrack(at: index, from: playlist.id) }
            }
        }
        return nil
    }

    private var headerView: some View {
        VStack(spacing: 16) {
            detailCover
                .frame(width: 240, height: 240)
                .overlay {
                    if isUploadingImage {
                        Color.black.opacity(0.45)
                            .overlay(ProgressView().tint(.white))
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .shadow(color: .black.opacity(0.25), radius: 14, y: 8)
                .padding(.top, livePlaylist.isSmart ? 12 : topSafeAreaInset + 52)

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
                        if isWishlist {
                            showDeezerSearch = true
                        } else {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                isReordering = false
                                showSearchBar.toggle()
                                if !showSearchBar { filterText = "" }
                            }
                        }
                    } label: {
                        Image(systemName: "magnifyingglass")
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(playback.themeAccentColor)
                            .frame(width: 36, height: 36)
                    }
                    .buttonStyle(.plain)

                    Button {
                        playAll(shuffled: true)
                    } label: {
                        Image(systemName: "shuffle")
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(playback.themeAccentColor)
                            .frame(width: 36, height: 36)
                    }
                    .buttonStyle(.plain)
                    .disabled(filteredTracks.isEmpty)

                    Button {
                        playAll(shuffled: false)
                    } label: {
                        Image(systemName: "play.fill")
                            .font(.title2)
                            .foregroundStyle(playback.themeAccentColor)
                            .frame(width: 36, height: 36)
                    }
                    .buttonStyle(.plain)
                    .disabled(filteredTracks.isEmpty)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 12)
        }
        .frame(maxWidth: .infinity)
        .background {
            if !livePlaylist.isSmart {
                LinearGradient(
                    colors: [
                        dominantColor ?? Color(.systemBackground),
                        Color(.systemBackground)
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
            }
        }
    }

    @ViewBuilder
    private var detailCover: some View {
        if livePlaylist.isDailyMix, let coverURL = store.smartMixCoverURLs[livePlaylist.id] {
            SmartMixCoverView(url: coverURL, mixKey: livePlaylist.smartMixKey ?? "random")
        } else if livePlaylist.isSmart {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(Color(.secondarySystemFill))
                .overlay(
                    Image(systemName: livePlaylist.sfSymbol)
                        .font(.system(size: 56, weight: .semibold))
                        .foregroundStyle(playback.themeAccentColor)
                )
        } else {
            CachedArtworkView(
                url: store.playlistImageURL(for: livePlaylist),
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
                        Image(systemName: "music.note.list")
                            .font(.system(size: 56, weight: .semibold))
                            .foregroundStyle(playback.themeAccentColor)
                    )
            }
        }
    }

    private func playTrack(_ track: JamTrack) {
        let list = filteredTracks
        if track.isPreview {
            let localMatch = isWishlist
                ? store.findWishlistLibraryMatch(title: track.title, artist: track.artist, album: track.album)
                : store.findLibraryMatch(title: track.title, artist: track.artist)
            if let localMatch {
                playback.playTrack(id: localMatch.id, queueIds: [localMatch.id], shuffled: false)
            } else {
                playback.playPreviewTracks(list, startingAt: track.id)
            }
        } else {
            playback.playTrack(id: track.id, queueIds: list.map(\.id), shuffled: false)
        }
    }

    private func playAll(shuffled: Bool) {
        let list = filteredTracks
        guard let first = shuffled ? list.randomElement() : list.first else { return }
        if first.isPreview {
            let ordered = shuffled ? list.shuffled() : list
            playback.playPreviewTracks(ordered, startingAt: ordered[0].id, explicitShuffle: shuffled)
        } else {
            playback.playTrack(id: first.id, queueIds: list.map(\.id), shuffled: shuffled, explicitShuffle: shuffled)
        }
    }
}

// MARK: - Create Playlist Sheet

private struct CreatePlaylistSheetView: View {
    private var store: LibraryStore { .shared }
    private var playback: PlaybackStateManager { .shared }

    @Environment(\.dismiss) private var dismiss
    @FocusState private var isNameFocused: Bool

    @State private var name = ""
    @State private var selectedPhotoItem: PhotosPickerItem? = nil
    @State private var selectedImage: UIImage? = nil
    @State private var isCreating = false

    private var canCreate: Bool {
        !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !isCreating
    }

    var body: some View {
        let accentColor = playback.themeAccentColor
        NavigationStack {
            VStack(spacing: 24) {
                VStack(spacing: 12) {
                    PhotosPicker(selection: $selectedPhotoItem, matching: .images) {
                        ZStack(alignment: .bottomTrailing) {
                            Group {
                                if let selectedImage {
                                    Image(uiImage: selectedImage)
                                        .resizable()
                                        .scaledToFill()
                                } else {
                                    Color(.secondarySystemFill)
                                        .overlay(
                                            VStack(spacing: 8) {
                                                Image(systemName: "photo.badge.plus")
                                                    .font(.system(size: 36, weight: .medium))
                                                    .foregroundStyle(accentColor)
                                                Text("Add Image")
                                                    .font(.caption.weight(.medium))
                                                    .foregroundStyle(.secondary)
                                            }
                                        )
                                }
                            }
                            .frame(width: 156, height: 156)
                            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))

                            if selectedImage != nil {
                                Image(systemName: "pencil.circle.fill")
                                    .font(.title2)
                                    .symbolRenderingMode(.palette)
                                    .foregroundStyle(.white, accentColor)
                                    .padding(8)
                            }
                        }
                    }
                    .buttonStyle(.plain)

                    HStack(spacing: 16) {
                        PhotosPicker(selection: $selectedPhotoItem, matching: .images) {
                            Text(selectedImage == nil ? "Choose Image" : "Change Image")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(accentColor)
                        }

                        if selectedImage != nil {
                            Button(role: .destructive) {
                                selectedImage = nil
                                selectedPhotoItem = nil
                            } label: {
                                Text("Remove")
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(.red)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .padding(.top, 20)

                TextField("Playlist name", text: $name)
                    .focused($isNameFocused)
                    .font(.body)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .background(Color(.secondarySystemBackground))
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .submitLabel(.done)
                    .onSubmit {
                        if canCreate {
                            Task { await create() }
                        }
                    }
                    .padding(.horizontal, 20)

                Spacer()
            }
            .navigationTitle("New Playlist")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        dismiss()
                    }
                    .disabled(isCreating)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if isCreating {
                        ProgressView()
                    } else {
                        Button("Create") {
                            Task { await create() }
                        }
                        .fontWeight(.semibold)
                        .disabled(!canCreate)
                    }
                }
            }
        }
        .presentationDetents([.medium])
        .presentationDragIndicator(.visible)
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                isNameFocused = true
            }
        }
        .onChange(of: selectedPhotoItem) { _, newItem in
            guard let newItem else { return }
            Task {
                if let data = try? await newItem.loadTransferable(type: Data.self),
                   let image = UIImage(data: data) {
                    selectedImage = image
                }
            }
        }
    }

    private func create() async {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !isCreating else { return }
        isCreating = true
        defer { isCreating = false }

        if let created = await store.createPlaylist(name: trimmed) {
            if let selectedImage {
                _ = await store.uploadPlaylistImage(playlistId: created.id, image: selectedImage)
            }
            dismiss()
        }
    }
}

// MARK: - Native Deezer Search Sheet (Wishlist)

private struct DeezerSearchSheetView: View {
    private var store: LibraryStore { .shared }
    private var playback: PlaybackStateManager { .shared }

    @Environment(\.dismiss) private var dismiss
    @FocusState private var isQueryFocused: Bool

    @State private var query = ""
    @State private var results: [DeezerSearchTrack] = []
    @State private var isSearching = false
    @State private var hasSearched = false
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                HStack(spacing: 10) {
                    Image(systemName: "magnifyingglass")
                        .foregroundStyle(.secondary)

                    TextField("Search songs on Deezer...", text: $query)
                        .focused($isQueryFocused)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .submitLabel(.search)
                        .onSubmit {
                            Task { await runSearch() }
                        }

                    if !query.isEmpty {
                        Button {
                            query = ""
                            results = []
                            hasSearched = false
                            errorMessage = nil
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .foregroundStyle(.secondary)
                        }
                        .buttonStyle(.plain)
                    }

                    Button("Search") {
                        Task { await runSearch() }
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(playback.themeAccentColor)
                    .disabled(query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isSearching)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(Color(.secondarySystemBackground))
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .padding(.horizontal, 16)
                .padding(.vertical, 10)

                if isSearching {
                    Spacer()
                    ProgressView("Searching Deezer...")
                    Spacer()
                } else if let errorMessage {
                    Spacer()
                    Text(errorMessage)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)
                    Spacer()
                } else if results.isEmpty {
                    Spacer()
                    Text(hasSearched ? "No results found" : "Enter a song or artist to add to your Wishlist")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)
                    Spacer()
                } else {
                    List {
                        ForEach(results) { item in
                            let previewTrack = item.toJamTrack()
                            let localMatch = store.findWishlistLibraryMatch(title: item.title, artist: item.artist?.name, album: item.album?.title)
                            let wishlistTrack = localMatch ?? previewTrack
                            let wishlisted = store.isWishlisted(id: wishlistTrack.id) || store.isWishlisted(id: previewTrack.id)

                            HStack(spacing: 12) {
                                CachedArtworkView(url: item.coverURL) {
                                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                                        .fill(Color(.tertiarySystemFill))
                                        .overlay(
                                            Image(systemName: "music.note")
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                        )
                                }
                                .frame(width: 46, height: 46)
                                .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))

                                VStack(alignment: .leading, spacing: 3) {
                                    HStack(spacing: 6) {
                                        Text(item.title ?? "Untitled")
                                            .font(.body.weight(.medium))
                                            .lineLimit(1)

                                        if localMatch != nil {
                                            InLibraryBadgeView()
                                                .fixedSize()
                                        }
                                    }

                                    HStack(spacing: 4) {
                                        Text(item.artist?.name ?? "Unknown")
                                            .lineLimit(1)
                                        if let albumTitle = item.album?.title, !albumTitle.isEmpty {
                                            Text("·")
                                            Text(albumTitle)
                                                .lineLimit(1)
                                        }
                                        if !item.formattedDuration.isEmpty {
                                            Text("·")
                                            Text(item.formattedDuration)
                                        }
                                    }
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                                .onTapGesture {
                                    if let localMatch {
                                        playback.playTrack(id: localMatch.id, queueIds: [localMatch.id], shuffled: false)
                                    } else {
                                        playback.playPreviewTracks([previewTrack], startingAt: previewTrack.id)
                                    }
                                }

                                Button {
                                    Task {
                                        if wishlisted {
                                            if store.isWishlisted(id: wishlistTrack.id) {
                                                await store.removeFromWishlist(id: wishlistTrack.id)
                                            }
                                            if previewTrack.id != wishlistTrack.id && store.isWishlisted(id: previewTrack.id) {
                                                await store.removeFromWishlist(id: previewTrack.id)
                                            }
                                        } else {
                                            await store.addToWishlist(wishlistTrack)
                                        }
                                    }
                                } label: {
                                    Image(systemName: wishlisted ? "bookmark.fill" : "bookmark")
                                        .font(.title3)
                                        .foregroundStyle(wishlisted ? playback.themeAccentColor : Color.secondary)
                                        .frame(width: 36, height: 36)
                                }
                                .buttonStyle(.plain)
                            }
                            .padding(.vertical, 2)
                        }
                    }
                    .listStyle(.plain)
                }
            }
            .navigationTitle("Add to Wishlist")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        dismiss()
                    }
                }
            }
        }
        .task {
            if store.tracks.isEmpty {
                await store.loadTracksLibrary()
            }
        }
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                isQueryFocused = true
            }
        }
    }

    private func runSearch() async {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        isQueryFocused = false
        isSearching = true
        hasSearched = true
        errorMessage = nil
        defer { isSearching = false }

        do {
            results = try await JamAPIClient.shared.searchDeezer(query: trimmed)
        } catch {
            results = []
            errorMessage = error.localizedDescription
        }
    }
}
