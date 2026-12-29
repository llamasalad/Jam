import SwiftUI
import UIKit

enum JamMainTab: Hashable {
    case home
    case library
    case playlists
    case search
}

struct MainSwiftUIView: View {
    private var state: PlaybackStateManager { .shared }
    private var store: LibraryStore { .shared }
    private var party: ListeningPartyManager { .shared }
    @State private var selectedTab: JamMainTab = .home
    @State private var searchQuery: String = ""
    @State private var showExpandedPlayer: Bool = false
    @State private var showThemePicker: Bool = false
    @State private var showAudioSettings: Bool = false
    @State private var showListeningParty: Bool = false
    @State private var homeNavPath = NavigationPath()
    @State private var libraryNavPath = NavigationPath()
    @State private var playlistsNavPath = NavigationPath()
    @State private var searchNavPath = NavigationPath()
    @State private var themeChangePulse: Int = 0
    @State private var qualityChangePulse: Int = 0

    private var tabSelectionBinding: Binding<JamMainTab> {
        Binding(
            get: { selectedTab },
            set: { newValue in
                if newValue == selectedTab {
                    switch newValue {
                    case .home:
                        if !homeNavPath.isEmpty {
                            homeNavPath = NavigationPath()
                        }
                    case .library:
                        if !libraryNavPath.isEmpty {
                            libraryNavPath = NavigationPath()
                        }
                    case .playlists:
                        if !playlistsNavPath.isEmpty {
                            playlistsNavPath = NavigationPath()
                        }
                    case .search:
                        if !searchNavPath.isEmpty {
                            searchNavPath = NavigationPath()
                        }
                    }
                } else {
                    selectedTab = newValue
                }
            }
        )
    }

    var body: some View {
        Group {
            if !store.hasAuthToken {
                NativeAuthView()
            } else {
                mainAppView
            }
        }
        .preferredColorScheme(state.activeTheme.isLight ? .light : .dark)
    }

    private var mainAppView: some View {
        TabView(selection: tabSelectionBinding) {
            Tab(value: JamMainTab.home) {
                NavigationStack(path: $homeNavPath) {
                    NativeHomeView(
                        onNavigate: { route in
                            homeNavPath.append(route)
                        }
                    )
                    .navigationDestination(for: JamNativeRoute.self) { route in
                        nativeDestinationView(for: route, path: $homeNavPath)
                    }
                    .navigationTitle("")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        sharedTopBarToolbar()
                    }
                }
                .tint(.primary)
            } label: {
                Image(systemName: "house")
            }

            Tab(value: JamMainTab.library) {
                NavigationStack(path: $libraryNavPath) {
                    NativeLibraryView(
                        onNavigate: { route in
                            libraryNavPath.append(route)
                        }
                    )
                    .navigationDestination(for: JamNativeRoute.self) { route in
                        nativeDestinationView(for: route, path: $libraryNavPath)
                    }
                    .navigationTitle("")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        sharedTopBarToolbar()
                    }
                }
                .tint(.primary)
            } label: {
                Image(systemName: "square.stack")
            }

            Tab(value: JamMainTab.playlists) {
                NavigationStack(path: $playlistsNavPath) {
                    NativePlaylistsView(
                        onSelectPlaylist: { playlist in
                            playlistsNavPath.append(JamNativeRoute.playlist(playlist))
                        }
                    )
                    .background(Color(.systemBackground))
                    .navigationDestination(for: JamNativeRoute.self) { route in
                        nativeDestinationView(for: route, path: $playlistsNavPath)
                    }
                    .navigationTitle("")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        sharedTopBarToolbar()
                    }
                }
                .tint(.primary)
            } label: {
                Image(systemName: "music.note.list")
            }

            Tab(value: JamMainTab.search) {
                NavigationStack(path: $searchNavPath) {
                    NativeSearchView(
                        query: searchQuery,
                        onNavigate: { route in
                            searchNavPath.append(route)
                        }
                    )
                    .navigationDestination(for: JamNativeRoute.self) { route in
                        nativeDestinationView(for: route, path: $searchNavPath)
                    }
                    .navigationTitle("Search")
                    .navigationBarTitleDisplayMode(.inline)
                    .searchable(
                        text: $searchQuery,
                        placement: .navigationBarDrawer(displayMode: .always),
                        prompt: "Search"
                    )
                    .toolbar {
                        sharedTopBarToolbar()
                    }
                }
                .tint(.primary)
            } label: {
                Image(systemName: "magnifyingglass")
            }
        }
        .tint(state.themeAccentColor)
        .tabBarMinimizeBehavior(.never)
        .tabViewBottomAccessory {
            MiniPlayerView(showExpandedPlayer: $showExpandedPlayer)
                .tint(.primary)
        }
        .onChange(of: selectedTab) { _, newTab in
            switch newTab {
            case .home:
                break
            case .library:
                Task { await LibraryStore.shared.loadTracksLibrary() }
            case .playlists:
                Task { await LibraryStore.shared.loadPlaylists() }
            case .search:
                Task { await LibraryStore.shared.loadTracksLibrary() }
            }
        }
        .task {
            await state.loadCanvasMap()
            await store.loadHomeData()
            state.restoreSavedQueueIfNeeded()
        }
        .onChange(of: state.pendingNativeRoute) { _, route in
            guard let route else { return }
            state.pendingNativeRoute = nil
            switch selectedTab {
            case .home:
                homeNavPath.append(route)
            case .library:
                libraryNavPath.append(route)
            case .playlists:
                playlistsNavPath.append(route)
            case .search:
                searchNavPath.append(route)
            }
        }
        .sheet(isPresented: $showExpandedPlayer) {
            ExpandedPlayerView()
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showThemePicker) {
            ThemePickerSheetView()
                .tint(state.themeAccentColor)
                .presentationDetents([.medium])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showAudioSettings) {
            AudioSettingsSheetView()
                .presentationDetents([.large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showListeningParty) {
            NativePartySheetView()
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .onOpenURL { url in
            if party.handleIncomingURL(url) {
                showListeningParty = true
            }
        }
    }

    @ViewBuilder
    private func nativeDestinationView(for route: JamNativeRoute, path: Binding<NavigationPath>) -> some View {
        switch route {
        case .playlist(let playlist):
            NativePlaylistDetailView(
                playlist: playlist,
                onNavigate: { nextRoute in
                    path.wrappedValue.append(nextRoute)
                }
            )
        case .album(let albumRoute):
            NativeAlbumDetailView(
                route: albumRoute,
                onNavigate: { nextRoute in
                    path.wrappedValue.append(nextRoute)
                }
            )
        case .artist(let artistRoute):
            NativeArtistDetailView(
                route: artistRoute,
                onNavigate: { nextRoute in
                    path.wrappedValue.append(nextRoute)
                }
            )
        }
    }

    @ToolbarContentBuilder
    private func sharedTopBarToolbar() -> some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Button(action: {
                showListeningParty = true
            }) {
                Image(systemName: "antenna.radiowaves.left.and.right")
                    .foregroundStyle(party.isInParty ? state.themeAccentColor : Color.primary)
                    .overlay(alignment: .topTrailing) {
                        if party.isInParty {
                            Circle()
                                .fill(party.isConnected && !party.showSyncingBadge ? state.themeAccentColor : Color.secondary)
                                .frame(width: 7, height: 7)
                                .offset(x: 3, y: -3)
                        }
                    }
            }
            .accessibilityLabel("Listening Party")
        }

        ToolbarItem(placement: .topBarTrailing) {
            Button(action: {
                themeChangePulse += 1
                showThemePicker = true
            }) {
                Image(systemName: "paintpalette")
                    .symbolEffect(.bounce, value: themeChangePulse)
            }
        }

        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                ForEach([
                    ("Lossless", "original"),
                    ("Data Saver", "320")
                ], id: \.1) { quality in
                    Button(action: {
                        PlaybackStateManager.shared.setQuality(quality.1)
                        qualityChangePulse += 1
                    }) {
                        Text(quality.0)
                        if state.currentQuality == quality.1 {
                            Image(systemName: "checkmark")
                        }
                    }
                }

                Divider()

                Button {
                    showAudioSettings = true
                } label: {
                    Label("Audio & Equalizer", systemImage: "slider.vertical.3")
                }

                Divider()

                Button(role: .destructive) {
                    if party.isInParty {
                        party.leaveRoom()
                    }
                    homeNavPath = NavigationPath()
                    libraryNavPath = NavigationPath()
                    playlistsNavPath = NavigationPath()
                    searchNavPath = NavigationPath()
                    selectedTab = .home
                    store.signOut()
                } label: {
                    Label("Sign Out", systemImage: "rectangle.portrait.and.arrow.right")
                }
                .tint(.red)
            } label: {
                Image(systemName: "gear")
                    .symbolEffect(.bounce, value: qualityChangePulse)
            }
        }
    }
}

struct MiniPlayerView: View {
    private var state: PlaybackStateManager { .shared }
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement
    @Binding var showExpandedPlayer: Bool

    private var isInline: Bool {
        placement == .inline
    }

    var body: some View {
        let artSize: CGFloat = isInline ? 30 : 36
        let artCorner: CGFloat = isInline ? 6 : 7

        HStack(spacing: isInline ? 8 : 10) {
            Button {
                if state.hasSong {
                    showExpandedPlayer = true
                }
            } label: {
                HStack(spacing: isInline ? 8 : 10) {
                    AsyncImage(url: URL(string: state.coverUrl)) { phase in
                        switch phase {
                        case .success(let image):
                            image
                                .resizable()
                                .aspectRatio(contentMode: .fill)
                        case .failure, .empty:
                            RoundedRectangle(cornerRadius: artCorner, style: .continuous)
                                .fill(Color(.tertiarySystemFill))
                                .overlay(
                                    Image(systemName: "music.note")
                                        .font(.system(size: isInline ? 13 : 16, weight: .medium))
                                        .foregroundStyle(.secondary)
                                )
                        @unknown default:
                            RoundedRectangle(cornerRadius: artCorner, style: .continuous)
                                .fill(Color(.tertiarySystemFill))
                        }
                    }
                    .frame(width: artSize, height: artSize)
                    .clipShape(RoundedRectangle(cornerRadius: artCorner, style: .continuous))

                    VStack(alignment: .leading, spacing: 1) {
                        MarqueeText(
                            text: state.hasSong ? state.title : "Not Playing",
                            font: .subheadline
                        )
                        .fontWeight(.semibold)
                        .foregroundStyle(state.hasSong ? .primary : .secondary)

                        if state.hasSong && !state.artist.isEmpty {
                            Text(state.artist)
                                .font(isInline ? .caption2 : .caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            HStack(spacing: isInline ? 2 : 4) {
                if !isInline {
                    Button(action: { state.triggerPrev() }) {
                        Image(systemName: "backward.fill")
                            .font(.subheadline)
                            .frame(width: 34, height: 36)
                    }
                    .buttonStyle(TransportButtonStyle())
                    .disabled(!state.hasSong)
                    .opacity(state.hasSong ? 1.0 : 0.4)
                }

                Button(action: { state.togglePlayPause() }) {
                    Image(systemName: state.isPlaying ? "pause.fill" : "play.fill")
                        .font(isInline ? .body.weight(.semibold) : .title3)
                        .contentTransition(.symbolEffect(.replace))
                        .animation(.snappy(duration: 0.22), value: state.isPlaying)
                        .frame(width: isInline ? 32 : 38, height: isInline ? 32 : 36)
                }
                .buttonStyle(TransportButtonStyle())
                .disabled(!state.hasSong)
                .opacity(state.hasSong ? 1.0 : 0.4)

                Button(action: { state.triggerNext() }) {
                    Image(systemName: "forward.fill")
                        .font(.subheadline)
                        .frame(width: isInline ? 30 : 34, height: isInline ? 32 : 36)
                }
                .buttonStyle(TransportButtonStyle())
                .disabled(!state.hasSong)
                .opacity(state.hasSong ? 1.0 : 0.4)
            }
            .fixedSize()
        }
        .padding(.horizontal, isInline ? 12 : 14)
        .contentShape(Rectangle())
        .onTapGesture {
            if state.hasSong {
                showExpandedPlayer = true
            }
        }
    }
}

struct ExpandedPlayerView: View {
    private var state: PlaybackStateManager { .shared }
    @Environment(\.dismiss) private var dismiss
    @State private var showQueue: Bool = false
    @State private var showFullLyrics: Bool = false

    var body: some View {
        ZStack {
            if !state.canvasUrl.isEmpty && !state.canvasDisabled {
                LoopedVideoPlayerView(urlString: state.canvasUrl, isPlaying: state.isPlaying)
                    .ignoresSafeArea()
                    .overlay(
                        LinearGradient(
                            colors: [.clear, .black.opacity(0.8)],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )
                    .ignoresSafeArea()
            } else {
                BlurredBackgroundView(url: state.coverUrl)
            }

            VStack(spacing: 16) {
                Spacer()
                AlbumArtView()

                if state.lyricSnippetDisabled {
                    Color.clear
                        .frame(height: 100)
                }

                TrackInfoView()

                if !state.lyricSnippetDisabled {
                    LyricSnippetView()
                        .transition(.opacity)
                }

                PlaybackProgressView()
                    .padding(.horizontal, 24)

                PlaybackControlsView()

                HStack(spacing: 20) {
                    Button(action: { showQueue = true }) {
                        Image(systemName: "list.dash")
                            .imageScale(.large)
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)

                    Image(systemName: state.lyricSnippetDisabled ? "quote.bubble" : "quote.bubble.fill")
                        .imageScale(.large)
                        .foregroundStyle(state.lyricSnippetDisabled ? .secondary : .primary)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                        .onTapGesture {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            withAnimation(.spring(response: 0.3, dampingFraction: 0.85)) {
                                state.toggleLyricSnippet()
                            }
                        }
                        .onLongPressGesture(minimumDuration: 0.4) {
                            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                            showFullLyrics = true
                        }
                        .accessibilityAddTraits(.isButton)
                        .accessibilityLabel(state.lyricSnippetDisabled ? "Show lyric snippet" : "Hide lyric snippet")
                        .accessibilityHint("Hold to open full lyrics")

                    if !state.canvasUrl.isEmpty {
                        Button(action: { state.toggleCanvas() }) {
                            Image(systemName: state.canvasDisabled ? "livephoto.play" : "livephoto.slash")
                                .imageScale(.large)
                                .frame(width: 44, height: 44)
                        }
                        .buttonStyle(.plain)
                    }

                    Button(action: { state.toggleStar() }) {
                        Image(systemName: state.isPreview ? (state.starred ? "bookmark.fill" : "bookmark") : (state.starred ? "star.fill" : "star"))
                            .imageScale(.large)
                            .foregroundStyle(state.starred ? (state.isPreview ? state.themeAccentColor : .yellow) : .primary)
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)
                }
                .padding()
                .sheet(isPresented: $showQueue) {
                    QueueView(onDismissAll: {
                        showQueue = false
                        dismiss()
                    })
                    .presentationDragIndicator(.visible)
                }
            }
            .padding(.top, 50)
        }
        .sheet(isPresented: $showFullLyrics) {
            FullLyricsView()
                .presentationDragIndicator(.visible)
        }
    }
}

private struct AlbumArtView: View {
    private var state: PlaybackStateManager { .shared }

    var body: some View {
        Group {
            if !state.canvasUrl.isEmpty && !state.canvasDisabled {
                Color.clear
                    .aspectRatio(1, contentMode: .fill)
                    .frame(maxWidth: .infinity)
            } else {
                AsyncImage(url: URL(string: state.coverUrl)) { phase in
                    switch phase {
                    case .success(let image):
                        image
                            .resizable()
                            .aspectRatio(1, contentMode: .fill)
                            .frame(maxWidth: .infinity)
                    case .failure:
                        RoundedRectangle(cornerRadius: 24, style: .continuous)
                            .glassEffect()
                            .aspectRatio(1, contentMode: .fill)
                            .frame(maxWidth: .infinity)
                            .overlay(
                                Image(systemName: "music.note")
                                    .font(.system(size: 48, weight: .light))
                                    .foregroundStyle(.secondary)
                            )
                    case .empty:
                        RoundedRectangle(cornerRadius: 24, style: .continuous)
                            .glassEffect()
                            .aspectRatio(1, contentMode: .fill)
                            .frame(maxWidth: .infinity)
                            .overlay(ProgressView())
                    @unknown default:
                        EmptyView()
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                .shadow(color: .black.opacity(0.3), radius: 24, x: 0, y: 16)
            }
        }
        .padding(.horizontal, 32)
    }
}

private struct TrackInfoView: View {
    private var state: PlaybackStateManager { .shared }
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: 4) {
            Button(action: {
                state.openAlbumDetail()
                dismiss()
            }) {
                MarqueeText(text: state.title.isEmpty ? "Not Playing" : state.title, font: .title2, alignment: .center)
                    .fontWeight(.bold)
                    .foregroundStyle(.primary)
            }
            .buttonStyle(.plain)

            Button(action: {
                state.openArtistDetail()
                dismiss()
            }) {
                MarqueeText(text: state.artist.isEmpty ? " " : state.artist, font: .title3, alignment: .center)
                    .fontWeight(.medium)
                    .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 24)
    }
}

private struct LyricStateKey: Equatable {
    let activeLyricIndex: Int?
    let currentLyric: String
    let nextLyric: String
    let isFetching: Bool
    let fetchFailed: Bool
}

private struct LyricCardButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.97 : 1.0)
            .opacity(configuration.isPressed ? 0.85 : 1.0)
            .animation(.easeOut(duration: 0.14), value: configuration.isPressed)
    }
}

private struct LyricSnippetView: View {
    private var state: PlaybackStateManager { .shared }
    @State private var showFullLyrics: Bool = false
    @State private var displayedCurrentLyric: String = ""
    @State private var displayedNextLyric: String = ""
    @State private var displayedIsFetching: Bool = false
    @State private var displayedFetchFailed: Bool = false
    @State private var lyricOpacity: Double = 1
    @State private var lyricOffset: CGFloat = 0

    var body: some View {
        Button(action: {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            showFullLyrics = true
        }) {
            ZStack(alignment: .topTrailing) {
                VStack(spacing: 8) {
                    if displayedIsFetching {
                        Image(systemName: "arrow.2.circlepath")
                            .font(.system(size: 18, weight: .bold))
                            .foregroundStyle(.primary)
                            .symbolEffect(.rotate, options: .repeating)
                    } else if displayedFetchFailed {
                        Text("No lyrics available")
                            .font(.system(size: 16, weight: .medium))
                            .foregroundStyle(.secondary)
                    } else if displayedCurrentLyric.isEmpty || displayedCurrentLyric == "•" || displayedCurrentLyric == "·" || displayedCurrentLyric == "\u{00b7}" {
                        Image(systemName: "ellipsis")
                            .font(.system(size: 18, weight: .bold))
                            .foregroundStyle(.primary)
                            .symbolEffect(.bounce, options: .repeating)
                    } else {
                        Text(displayedCurrentLyric)
                            .font(.system(size: 18, weight: .bold))
                            .foregroundStyle(.primary)
                            .multilineTextAlignment(.center)
                            .lineLimit(2)
                            .minimumScaleFactor(0.85)
                    }

                    let isNextBreak = displayedNextLyric.isEmpty || displayedNextLyric == "•" || displayedNextLyric == "·" || displayedNextLyric == "\u{00b7}"
                    if !displayedFetchFailed && !displayedIsFetching {
                        Text(isNextBreak ? " " : displayedNextLyric)
                            .font(.callout)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .lineLimit(1)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .opacity(lyricOpacity)
                .offset(y: lyricOffset)
            }
            .frame(maxWidth: .infinity)
            .frame(height: 100)
            .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.75)
            )
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(LyricCardButtonStyle())
        .accessibilityHint("Opens full lyrics")
        .padding(.horizontal, 24)
        .sheet(isPresented: $showFullLyrics) {
            FullLyricsView()
                .presentationDragIndicator(.visible)
        }
        .task {
            displayedCurrentLyric = state.currentLyric
            displayedNextLyric = state.nextLyric
            displayedIsFetching = state.isFetchingLyrics
            displayedFetchFailed = state.lyricsFetchFailed
        }
        .onChange(of: LyricStateKey(activeLyricIndex: state.activeLyricIndex, currentLyric: state.currentLyric, nextLyric: state.nextLyric, isFetching: state.isFetchingLyrics, fetchFailed: state.lyricsFetchFailed)) { _, _ in
            withAnimation(.easeOut(duration: 0.08)) {
                lyricOpacity = 0
                lyricOffset = 6
            } completion: {
                displayedCurrentLyric = state.currentLyric
                displayedNextLyric = state.nextLyric
                displayedIsFetching = state.isFetchingLyrics
                displayedFetchFailed = state.lyricsFetchFailed

                withAnimation(.easeOut(duration: 0.08)) {
                    lyricOpacity = 1
                    lyricOffset = 0
                }
            }
        }
    }
}

struct PlaybackProgressView: View {
    private var state: PlaybackStateManager { .shared }
    private var party: ListeningPartyManager { .shared }
    @State private var localTime: Double = 0
    @State private var isDragging: Bool = false

    var body: some View {
        VStack(spacing: 6) {
            Slider(
                value: Binding(
                    get: {
                        let upper = max(state.duration, 1.0)
                        return min(max(localTime, 0.0), upper)
                    },
                    set: { newValue in
                        localTime = newValue
                        if isDragging && party.isConnected {
                            party.sendScrubPreview(newValue)
                        }
                    }
                ),
                in: 0...max(state.duration, 1.0),
                onEditingChanged: { editing in
                    isDragging = editing
                    if !editing {
                        state.performSeek(to: localTime)
                    }
                }
            )
            .tint(.primary)
            .sliderThumbVisibility(.hidden)
            .onChange(of: state.currentTime, initial: true) { _, newTime in
                if !isDragging && !party.isRemoteScrubbing {
                    let upper = max(state.duration, 1.0)
                    localTime = min(max(newTime, 0.0), upper)
                }
            }
            .onChange(of: party.remoteScrubPosition) { _, remotePos in
                if !isDragging, let remotePos {
                    let upper = max(state.duration, 1.0)
                    localTime = min(max(remotePos, 0.0), upper)
                }
            }

            HStack {
                Text(formatTime(localTime))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
                Spacer()
                Text(formatTime(state.duration))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }
        }
        .onChange(of: state.title) { _, _ in
            let upper = max(state.duration, 1.0)
            localTime = min(max(state.currentTime, 0.0), upper)
            isDragging = false
        }
    }

    private func formatTime(_ t: Double) -> String {
        guard t.isFinite && t >= 0 else { return "0:00" }
        let mins = Int(t) / 60
        let secs = Int(t) % 60
        return "\(mins):\(String(format: "%02d", secs))"
    }
}

struct MarqueeText: View {
    let text: String
    let font: Font
    var alignment: Alignment = .leading

    @State private var measuredText: String = ""
    @State private var textWidth: CGFloat = 0
    @State private var containerWidth: CGFloat = 0
    @State private var offset: CGFloat = 0

    private var isOversized: Bool {
        measuredText == text && textWidth > containerWidth && containerWidth > 0
    }

    var body: some View {
        Text(text)
            .font(font)
            .lineLimit(1)
            .opacity(0)
            .frame(maxWidth: .infinity, alignment: alignment)
            .background(
                GeometryReader { geo in
                    Color.clear
                        .preference(key: ContainerWidthKey.self, value: geo.size.width)
                }
            )
            .overlay(
                GeometryReader { geo in
                    Text(text)
                        .font(font)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                        .background(
                            GeometryReader { textGeo in
                                Color.clear
                                    .preference(
                                        key: MeasuredTextKey.self,
                                        value: MeasuredText(text: text, width: textGeo.size.width)
                                    )
                            }
                        )
                        .frame(width: geo.size.width, alignment: isOversized ? .leading : alignment)
                        .offset(x: isOversized ? offset : 0)
                        .id(text)
                        .transition(.identity)
                        .animation(nil, value: isOversized)
                        .animation(nil, value: text)
                        .clipped()
                }
            )
            .onPreferenceChange(ContainerWidthKey.self) { newWidth in
                if containerWidth != newWidth {
                    var tx = Transaction()
                    tx.disablesAnimations = true
                    withTransaction(tx) {
                        containerWidth = newWidth
                    }
                }
            }
            .onPreferenceChange(MeasuredTextKey.self) { measured in
                if measured.text == text && (measuredText != measured.text || textWidth != measured.width) {
                    var tx = Transaction()
                    tx.disablesAnimations = true
                    withTransaction(tx) {
                        measuredText = measured.text
                        textWidth = measured.width
                    }
                }
            }
            .onChange(of: text) { _, _ in
                var tx = Transaction()
                tx.disablesAnimations = true
                withTransaction(tx) {
                    offset = 0
                }
            }
            .task(id: "\(text)_\(measuredText)_\(textWidth)_\(containerWidth)") {
                var tx = Transaction()
                tx.disablesAnimations = true
                withTransaction(tx) {
                    offset = 0
                }
                guard isOversized else { return }

                let scrollDistance = textWidth - containerWidth
                let duration = Double(scrollDistance) * 0.035 + 1.0

                try? await Task.sleep(nanoseconds: 1_000_000_000)

                while !Task.isCancelled {
                    withAnimation(.linear(duration: duration)) {
                        offset = -scrollDistance
                    }
                    try? await Task.sleep(nanoseconds: UInt64((duration + 1.5) * 1_000_000_000))
                    if Task.isCancelled { break }

                    withAnimation(.linear(duration: duration)) {
                        offset = 0
                    }
                    try? await Task.sleep(nanoseconds: UInt64((duration + 1.5) * 1_000_000_000))
                }
            }
    }
}

private struct MeasuredText: Equatable {
    let text: String
    let width: CGFloat
}

private struct MeasuredTextKey: PreferenceKey {
    static var defaultValue = MeasuredText(text: "", width: 0)
    static func reduce(value: inout MeasuredText, nextValue: () -> MeasuredText) {
        let next = nextValue()
        if !next.text.isEmpty {
            value = next
        }
    }
}

private struct ContainerWidthKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

class VisibleLinesTracker {
    var lines: Set<Int> = []
}

struct FullLyricsView: View {
    private var state: PlaybackStateManager { .shared }
    @State private var visibleTracker = VisibleLinesTracker()
    @State private var recentActiveIndex: Int = 0

    var body: some View {
        ZStack {
            AsyncImage(url: URL(string: state.coverUrl)) { phase in
                switch phase {
                case .success(let image):
                    image
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                case .failure, .empty:
                    Color.black
                @unknown default:
                    Color.black
                }
            }
            .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity)
            .ignoresSafeArea()
            .overlay(Color.black.opacity(0.6))
            .blur(radius: 40)
            .ignoresSafeArea()

            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    Button(action: { state.togglePlayPause() }) {
                        Image(systemName: state.isPlaying ? "pause.fill" : "play.fill")
                            .font(.system(size: 20))
                            .contentTransition(.symbolEffect(.replace))
                            .animation(.snappy(duration: 0.22), value: state.isPlaying)
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(TransportButtonStyle())

                    if !state.isPreview && (state.hasWordSyncedLyrics || !state.wordSyncedLyricsEnabled) {
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            withAnimation(.easeInOut(duration: 0.2)) {
                                state.toggleWordSyncedLyrics()
                            }
                        } label: {
                            Image(systemName: "music.mic")
                                .font(.system(size: 19, weight: .semibold))
                                .foregroundStyle(state.wordSyncedLyricsEnabled ? state.themeAccentColor : .white.opacity(0.45))
                                .frame(width: 44, height: 44)
                        }
                        .buttonStyle(TransportButtonStyle())
                        .accessibilityLabel(state.wordSyncedLyricsEnabled ? "Switch to LRCLIB lyrics" : "Enable word-by-word lyrics")
                    }

                    Spacer()
                }
                .padding()

                ScrollViewReader { proxy in
                    ScrollView(showsIndicators: false) {
                        LazyVStack(alignment: .leading, spacing: 28) {
                            if state.lyricLines.isEmpty {
                                Text(state.isPreview ? "Lyrics disabled for preview songs" : (state.isFetchingLyrics ? "Loading lyrics..." : "No lyrics available"))
                                    .font(.title)
                                    .fontWeight(.medium)
                                    .foregroundStyle(.white.opacity(0.6))
                            } else {
                                let anchorIndex = state.activeLyricIndex ?? recentActiveIndex
                                let anchorStartTime = state.lyricLines.indices.contains(anchorIndex)
                                    ? state.lyricLines[anchorIndex].startTime
                                    : 0
                                ForEach(state.lyricLines) { line in
                                    let index = line.id
                                    let isActive = state.activeLyricIndex == index
                                    let isInLiveWindow = index >= max(0, anchorIndex - 4) && index <= anchorIndex + 1
                                    let isStillOverlapping = index < anchorIndex && (line.endTime + 1.0) > anchorStartTime
                                    let shouldRunLiveClock = line.isWordSynced && (isInLiveWindow || isStillOverlapping)

                                    Button {
                                        if !line.isPlain && line.startTime >= 0 {
                                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                            state.performSeek(to: line.startTime)
                                        }
                                    } label: {
                                        FullLyricLineRow(
                                            line: line,
                                            isActive: isActive,
                                            shouldRunLiveClock: shouldRunLiveClock,
                                            isPlaying: state.isPlaying
                                        )
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .id(index)
                                    .onAppear {
                                        visibleTracker.lines.insert(index)
                                    }
                                    .onDisappear {
                                        visibleTracker.lines.remove(index)
                                    }
                                    .onChange(of: isActive) { _, new in
                                        if new {
                                            let isPreviousVisible = index > 0 && visibleTracker.lines.contains(index - 1)
                                            let isCurrentVisible = visibleTracker.lines.contains(index)
                                            if index == 0 || isPreviousVisible || isCurrentVisible {
                                                withAnimation(.spring(response: 0.55, dampingFraction: 0.78)) {
                                                    proxy.scrollTo(index, anchor: .center)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        .padding(.horizontal, 28)
                        .padding(.bottom, 140)
                        .padding(.top, 40)
                    }
                    .onChange(of: state.activeLyricIndex) { _, newIndex in
                        if let newIndex {
                            recentActiveIndex = newIndex
                        }
                    }
                    .onChange(of: state.activeTrackId) { _, _ in
                        recentActiveIndex = state.activeLyricIndex ?? 0
                    }
                    .onChange(of: state.lyricLines.count) { _, newCount in
                        recentActiveIndex = state.activeLyricIndex ?? 0
                        if newCount > 0 {
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                                if let activeIndex = state.activeLyricIndex {
                                    withAnimation(.easeInOut(duration: 0.3)) {
                                        proxy.scrollTo(activeIndex, anchor: .center)
                                    }
                                }
                            }
                        }
                    }
                    .onAppear {
                        recentActiveIndex = state.activeLyricIndex ?? 0
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                            if let activeIndex = state.activeLyricIndex {
                                proxy.scrollTo(activeIndex, anchor: .center)
                            }
                        }
                    }
                }
            }
        }
    }
}

private struct FullLyricLineRow: View {
    let line: LyricLineItem
    let isActive: Bool
    let shouldRunLiveClock: Bool
    let isPlaying: Bool

    private static let settleDelay: Double = 0.25
    private static let settleDuration: Double = 0.65

    private var frameAlignment: Alignment {
        line.isOppositeTurn ? .trailing : .leading
    }

    private var textAlignment: TextAlignment {
        line.isOppositeTurn ? .trailing : .leading
    }

    private var flowAlignment: HorizontalAlignment {
        line.isOppositeTurn ? .trailing : .leading
    }

    var body: some View {
        if shouldRunLiveClock {
            TimelineView(.animation(paused: !isPlaying)) { _ in
                let now = NativeAudioEngine.shared.exactPlaybackSeconds
                let postEnd = now - line.endTime
                let settleT = min(max((postEnd - Self.settleDelay) / Self.settleDuration, 0.0), 1.0)
                let settleEase = settleT * settleT * (3.0 - 2.0 * settleT)
                let activeWeight = postEnd <= 0 ? 1.0 : (1.0 - settleEase)
                let liveActive = now >= (line.startTime - 0.08) && now < (line.endTime + Self.settleDelay)

                VStack(alignment: flowAlignment, spacing: 8) {
                    if !line.words.isEmpty {
                        WordSyncedLineContent(
                            words: line.words,
                            now: now,
                            activeWeight: activeWeight,
                            fontSize: 30,
                            fontWeight: .bold,
                            wordSpacing: 8,
                            lineSpacing: 6,
                            alignment: flowAlignment
                        )
                    } else {
                        let litOpacity = 0.24 + (1.0 - 0.24) * activeWeight
                        Text(line.text.isEmpty ? "•" : line.text)
                            .font(.system(size: 30, weight: .bold))
                            .foregroundStyle(now >= line.startTime ? .white.opacity(litOpacity) : .white.opacity(0.24))
                            .multilineTextAlignment(textAlignment)
                    }

                    if !line.backgroundWords.isEmpty {
                        WordSyncedLineContent(
                            words: line.backgroundWords,
                            now: now,
                            activeWeight: activeWeight,
                            fontSize: 19,
                            fontWeight: .semibold,
                            wordSpacing: 5,
                            lineSpacing: 4,
                            alignment: flowAlignment
                        )
                        .opacity(0.85)
                    }
                }
                .frame(maxWidth: .infinity, alignment: frameAlignment)
                .scaleEffect(liveActive ? 1.0 : 0.95, anchor: line.isOppositeTurn ? .trailing : .leading)
                .animation(.spring(response: 0.45, dampingFraction: 0.72), value: liveActive)
            }
        } else {
            VStack(alignment: flowAlignment, spacing: 8) {
                if line.isWordSynced && !line.words.isEmpty {
                    LyricWordFlowLayout(
                        horizontalSpacing: 8,
                        verticalSpacing: 6,
                        alignment: flowAlignment
                    ) {
                        ForEach(line.words) { word in
                            Text(word.combinedText)
                                .font(.system(size: 30, weight: .bold))
                                .foregroundStyle(.white.opacity(0.24))
                                .fixedSize(horizontal: true, vertical: false)
                        }
                    }
                } else {
                    Text(line.text.isEmpty ? "•" : line.text)
                        .font(.system(size: 30, weight: .bold))
                        .foregroundStyle(line.isPlain ? .white.opacity(0.85) : (isActive ? .white : .white.opacity(0.24)))
                        .multilineTextAlignment(textAlignment)
                }

                if !line.backgroundWords.isEmpty {
                    LyricWordFlowLayout(
                        horizontalSpacing: 5,
                        verticalSpacing: 4,
                        alignment: flowAlignment
                    ) {
                        ForEach(line.backgroundWords) { word in
                            Text(word.combinedText)
                                .font(.system(size: 19, weight: .semibold))
                                .foregroundStyle(.white.opacity(0.24))
                                .fixedSize(horizontal: true, vertical: false)
                        }
                    }
                    .opacity(0.85)
                }
            }
            .frame(maxWidth: .infinity, alignment: frameAlignment)
            .scaleEffect((isActive || line.isPlain) ? 1.0 : 0.95, anchor: line.isOppositeTurn ? .trailing : .leading)
            .animation(.spring(response: 0.45, dampingFraction: 0.72), value: isActive)
        }
    }
}

private enum AmLyricsSpring {
    /// Underdamped harmonic spring settling from 1 -> 0 (ported from am-lyrics.js sampleSpring).
    static func position(elapsed t: Double, omega: Double = 6.2, damping: Double = 3.2) -> Double {
        guard t > 0 else { return 1.0 }
        let wd = sqrt(max(omega * omega - damping * damping, 0.0001))
        let decay = exp(-damping * t)
        return decay * (cos(wd * t) + (damping / wd) * sin(wd * t))
    }

    /// Critically damped rise curve 0 -> 1 (ported from am-lyrics.js springProgress).
    static func progress(elapsed t: Double, duration: Double) -> Double {
        guard t > 0 else { return 0.0 }
        let x = (2.0 * Double.pi * t) / max(0.001, duration)
        return 1.0 - (1.0 + x) * exp(-x)
    }
}

private struct WordSyncedLineContent: View {
    let words: [LyricWordGroup]
    let now: Double
    let activeWeight: Double
    let fontSize: CGFloat
    let fontWeight: Font.Weight
    let wordSpacing: CGFloat
    let lineSpacing: CGFloat
    let alignment: HorizontalAlignment

    var body: some View {
        LyricWordFlowLayout(
            horizontalSpacing: wordSpacing,
            verticalSpacing: lineSpacing,
            alignment: alignment
        ) {
            ForEach(words) { word in
                let isSettledPast = activeWeight <= 0.001
                let wordDur = max(word.endTime - word.startTime, 0.12)
                let elapsed = now - word.startTime
                let isStarted = !isSettledPast && elapsed > 0

                // Underdamped spring float (overshoots gently then floats at rest)
                let rise = isStarted ? (1.0 - AmLyricsSpring.position(elapsed: elapsed)) : 0.0

                // Sustained vocal swell & pulse (stronger on longer held notes)
                let sustain = min(max((wordDur - 0.35) / 0.75, 0.0), 1.0)
                let pulseWindow = min(2.2, max(wordDur * 0.9, 0.45))
                let pulse = isStarted
                    ? AmLyricsSpring.progress(elapsed: elapsed, duration: pulseWindow)
                        * (1.0 - AmLyricsSpring.progress(elapsed: elapsed - wordDur * 0.75, duration: pulseWindow))
                    : 0.0

                let floatY: CGFloat = isSettledPast
                    ? 0
                    : (-3.5 * CGFloat(rise * activeWeight) - CGFloat(3.0 * (0.35 + 0.65 * sustain) * pulse * activeWeight))
                let scale: CGFloat = isSettledPast
                    ? 1.0
                    : (1.0 + CGFloat((0.035 + 0.075 * sustain) * pulse * activeWeight))
                let glow: Double = isSettledPast
                    ? 0.0
                    : min(max(pulse * (0.5 + 0.5 * sustain) * activeWeight, 0.0), 1.0)

                HStack(spacing: 0) {
                    ForEach(word.syllables) { syl in
                        SyllableSweepText(
                            text: syl.text,
                            progress: isSettledPast ? 0.0 : syllableProgress(syl),
                            activeWeight: activeWeight,
                            fontSize: fontSize,
                            fontWeight: fontWeight
                        )
                    }
                }
                .scaleEffect(scale)
                .offset(y: floatY)
                .shadow(color: .white.opacity(0.55 * glow), radius: CGFloat(9.0 * glow))
            }
        }
    }

    private func syllableProgress(_ syl: LyricSyllable) -> Double {
        let dur = max(syl.endTime - syl.startTime, 0.08)
        return min(max((now - syl.startTime) / dur, 0.0), 1.0)
    }
}

private struct SyllableSweepText: View {
    let text: String
    let progress: Double
    let activeWeight: Double
    let fontSize: CGFloat
    let fontWeight: Font.Weight

    private static let dimOpacity: Double = 0.24

    var body: some View {
        let base = Text(text)
            .font(.system(size: fontSize, weight: fontWeight))
            .fixedSize(horizontal: true, vertical: false)

        if activeWeight <= 0.001 || progress <= 0.001 {
            base.foregroundStyle(.white.opacity(Self.dimOpacity))
        } else if progress >= 0.999 {
            let litOpacity = Self.dimOpacity + (1.0 - Self.dimOpacity) * activeWeight
            base.foregroundStyle(.white.opacity(litOpacity))
        } else {
            let litOpacity = Self.dimOpacity + (1.0 - Self.dimOpacity) * activeWeight
            let trail = max(0.0, progress - 0.16)
            let lead = min(1.0, progress + 0.22)
            base
                .opacity(0)
                .overlay(
                    LinearGradient(
                        stops: [
                            .init(color: .white.opacity(litOpacity), location: 0.0),
                            .init(color: .white.opacity(litOpacity), location: trail),
                            .init(color: .white.opacity(Self.dimOpacity), location: lead),
                            .init(color: .white.opacity(Self.dimOpacity), location: 1.0),
                        ],
                        startPoint: .leading,
                        endPoint: .trailing
                    )
                )
                .mask(base)
        }
    }
}

private struct LyricWordFlowLayout: Layout {
    var horizontalSpacing: CGFloat = 8
    var verticalSpacing: CGFloat = 6
    var alignment: HorizontalAlignment = .leading

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        let rows = computeRows(maxWidth: maxWidth, subviews: subviews)
        var totalHeight: CGFloat = 0
        var maxRowWidth: CGFloat = 0

        for (i, row) in rows.enumerated() {
            totalHeight += row.height
            if i + 1 < rows.count {
                totalHeight += verticalSpacing
            }
            maxRowWidth = max(maxRowWidth, row.width)
        }

        let finalWidth = maxWidth.isFinite ? maxWidth : maxRowWidth
        return CGSize(width: finalWidth, height: totalHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let rows = computeRows(maxWidth: bounds.width, subviews: subviews)
        var y = bounds.minY

        for row in rows {
            let startX: CGFloat
            switch alignment {
            case .trailing:
                startX = bounds.maxX - row.width
            case .center:
                startX = bounds.minX + (bounds.width - row.width) / 2
            default:
                startX = bounds.minX
            }

            var x = startX
            for item in row.items {
                let itemY = y + (row.height - item.size.height)
                subviews[item.index].place(
                    at: CGPoint(x: x, y: itemY),
                    proposal: ProposedViewSize(item.size)
                )
                x += item.size.width + horizontalSpacing
            }
            y += row.height + verticalSpacing
        }
    }

    private struct RowItem {
        let index: Int
        let size: CGSize
    }

    private struct Row {
        var items: [RowItem] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func computeRows(maxWidth: CGFloat, subviews: Subviews) -> [Row] {
        var rows: [Row] = []
        var current = Row()

        for (idx, subview) in subviews.enumerated() {
            let size = subview.sizeThatFits(.unspecified)
            let proposedWidth = current.items.isEmpty ? size.width : current.width + horizontalSpacing + size.width
            if !current.items.isEmpty && proposedWidth > maxWidth {
                rows.append(current)
                current = Row()
            }
            let addedWidth = current.items.isEmpty ? size.width : horizontalSpacing + size.width
            current.items.append(RowItem(index: idx, size: size))
            current.width += addedWidth
            current.height = max(current.height, size.height)
        }

        if !current.items.isEmpty {
            rows.append(current)
        }
        return rows
    }
}

struct QueueView: View {
    var onDismissAll: (() -> Void)? = nil

    private var state: PlaybackStateManager { .shared }
    private var store: LibraryStore { .shared }
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ZStack {
            Color(.systemBackground)
                .ignoresSafeArea()

            VStack(spacing: 0) {
                HStack(alignment: .center, spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Up Next")
                            .font(.title3.bold())
                        if !state.queue.isEmpty {
                            Text("\(state.queue.count) \(state.queue.count == 1 ? "song" : "songs")")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    if state.queue.count > 1 {
                        Button {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                state.clearQueue()
                            }
                        } label: {
                            Text("Clear")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 6)
                                .background(Color.primary.opacity(0.08), in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Clear queue")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 18)
                .padding(.bottom, 10)

                ScrollViewReader { proxy in
                    List {
                        if state.queue.isEmpty {
                            Text("Queue is empty")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .center)
                                .padding(.top, 48)
                                .listRowBackground(Color.clear)
                                .listRowSeparator(.hidden)
                        } else {
                            ForEach(Array(state.queue.enumerated()), id: \.offset) { index, item in
                                let isActive = index == state.queueIndex
                                let trackId = (item["id"] as? String) ?? ""
                                let resolvedTrack = store.tracks.first(where: { $0.id == trackId })
                                    ?? state.queueTrack(at: index)
                                let addedBy = (item["addedBy"] as? String) ?? ""
                                QueueRowView(
                                    title: (item["title"] as? String) ?? "Unknown",
                                    artist: (item["artist"] as? String) ?? "",
                                    album: (item["album"] as? String) ?? "",
                                    coverUrl: (item["coverUrl"] as? String) ?? "",
                                    addedBy: ListeningPartyManager.shared.isInParty ? addedBy : "",
                                    track: resolvedTrack,
                                    isActive: isActive,
                                    isPlaying: state.isPlaying,
                                    accentColor: state.themeAccentColor,
                                    onTap: {
                                        state.playQueueItem(at: index)
                                    },
                                    onRemove: {
                                        state.removeQueueItem(at: index)
                                    },
                                    onGoToArtist: { artistName in
                                        state.openArtistDetail(named: artistName)
                                        if let onDismissAll {
                                            onDismissAll()
                                        } else {
                                            dismiss()
                                        }
                                    },
                                    onGoToAlbum: { albumName, artistName in
                                        state.openAlbumDetail(named: albumName, artist: artistName.isEmpty ? nil : artistName)
                                        if let onDismissAll {
                                            onDismissAll()
                                        } else {
                                            dismiss()
                                        }
                                    }
                                )
                                .id(index)
                                .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 6))
                                .listRowBackground(
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .fill(isActive ? Color.primary.opacity(0.09) : Color.clear)
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 2)
                                )
                                .listRowSeparator(.hidden)
                            }
                            .onMove { source, destination in
                                state.moveQueueItem(from: source, to: destination)
                            }
                            .deleteDisabled(true)
                        }
                    }
                    .listStyle(.plain)
                    .scrollContentBackground(.hidden)
                    .environment(\.editMode, .constant(.active))
                    .onAppear {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                            if state.queueIndex >= 0 && state.queueIndex < state.queue.count {
                                withAnimation {
                                    proxy.scrollTo(state.queueIndex, anchor: .center)
                                }
                            }
                        }
                    }
                    .onChange(of: state.queueIndex) { _, newIndex in
                        if newIndex >= 0 && newIndex < state.queue.count {
                            withAnimation {
                                proxy.scrollTo(newIndex, anchor: .center)
                            }
                        }
                    }
                }
            }
        }
    }
}

private struct QueueRowView: View {
    let title: String
    let artist: String
    let album: String
    let coverUrl: String
    let addedBy: String
    let track: JamTrack?
    let isActive: Bool
    let isPlaying: Bool
    let accentColor: Color
    let onTap: () -> Void
    let onRemove: () -> Void
    let onGoToArtist: (String) -> Void
    let onGoToAlbum: (String, String) -> Void

    private var store: LibraryStore { .shared }

    private var artworkURL: URL? {
        coverUrl.isEmpty ? nil : URL(string: coverUrl)
    }

    var body: some View {
        HStack(spacing: 12) {
            HStack(spacing: 12) {
                CachedArtworkView(url: artworkURL) {
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                        .fill(Color(.tertiarySystemFill))
                        .overlay(
                            Image(systemName: "music.note")
                                .font(.system(size: 15, weight: .medium))
                                .foregroundStyle(.secondary)
                        )
                }
                .frame(width: 44, height: 44)
                .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))

                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(title.isEmpty ? "Untitled" : title)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(isActive ? accentColor : Color.primary)
                            .lineLimit(1)

                        if isActive {
                            NativeMusicBarsView(isPlaying: isPlaying)
                        }
                    }

                    if !artist.isEmpty || !addedBy.isEmpty {
                        HStack(spacing: 4) {
                            if !artist.isEmpty {
                                Text(artist)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            if !addedBy.isEmpty {
                                Text("· \(addedBy)")
                                    .font(.caption2.weight(.medium))
                                    .foregroundStyle(accentColor.opacity(0.88))
                                    .lineLimit(1)
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .contentShape(Rectangle())
            .onTapGesture(perform: onTap)

            if !isActive {
                Button(action: onRemove) {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(.secondary)
                        .frame(width: 28, height: 28)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Remove from queue")
            }
        }
        .padding(.vertical, 2)
        .contextMenu {
            if let track {
                if !track.isPreview {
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
                        title: title,
                        artist: artist,
                        onSelectArtist: { artistName in
                            onGoToArtist(artistName)
                        }
                    )
                    if !album.isEmpty {
                        Button {
                            onGoToAlbum(album, artist)
                        } label: {
                            Label("Go to Album", systemImage: "square.stack")
                        }
                    }
                } else {
                    let isWishlisted = store.isWishlisted(id: track.id)
                    if isWishlisted {
                        Button(role: .destructive) {
                            _ = Task { await store.removeFromWishlist(id: track.id) }
                        } label: {
                            Label("Remove from Wishlist", systemImage: "bookmark.slash")
                        }
                        .tint(.red)
                    } else {
                        Button {
                            UINotificationFeedbackGenerator().notificationOccurred(.success)
                            _ = Task { await store.addToWishlist(track) }
                        } label: {
                            Label("Add to Wishlist", systemImage: "bookmark")
                        }
                    }
                }
            }
            if !isActive {
                if track != nil {
                    Divider()
                }
                Button(role: .destructive, action: onRemove) {
                    Label("Remove from Queue", systemImage: "trash")
                }
                .tint(.red)
            }
        }
    }
}

private struct TransportButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.85 : 1.0)
            .animation(.spring(response: 0.22, dampingFraction: 0.7), value: configuration.isPressed)
    }
}

struct PlaybackControlsView: View {
    private var state: PlaybackStateManager { .shared }

    var body: some View {
        HStack(spacing: 24) {
            Button(action: { state.toggleShuffle() }) {
                Image(systemName: "shuffle")
                    .font(.system(size: 20, weight: .medium))
                    .foregroundStyle(state.shuffle ? .primary : .secondary)
                    .frame(width: 44, height: 44)
            }
            .buttonStyle(TransportButtonStyle())
                
            Button(action: { state.triggerPrev() }) {
                Image(systemName: "backward.fill")
                    .font(.system(size: 24, weight: .medium))
                    .foregroundStyle(.primary)
                    .frame(width: 54, height: 54)
            }
            .buttonStyle(TransportButtonStyle())

            Button(action: { state.togglePlayPause() }) {
                Image(systemName: state.isPlaying ? "pause.fill" : "play.fill")
                    .font(.system(size: 32, weight: .bold))
                    .foregroundStyle(.primary)
                    .contentTransition(.symbolEffect(.replace))
                    .animation(.snappy(duration: 0.22), value: state.isPlaying)
                    .frame(width: 72, height: 72)
            }
            .buttonStyle(TransportButtonStyle())

            Button(action: { state.triggerNext() }) {
                Image(systemName: "forward.fill")
                    .font(.system(size: 24, weight: .medium))
                    .foregroundStyle(.primary)
                    .frame(width: 54, height: 54)
            }
            .buttonStyle(TransportButtonStyle())

            Button(action: { state.cycleRepeat() }) {
                Image(systemName: state.repeatMode == "one" ? "repeat.1" : "repeat")
                    .font(.system(size: 20, weight: .medium))
                    .foregroundStyle(state.repeatMode == "off" ? .secondary : .primary)
                    .frame(width: 44, height: 44)
            }
            .buttonStyle(TransportButtonStyle())
        }
    }
}

struct BlurredBackgroundView: View {
    let url: String
    
    var body: some View {
        AsyncImage(url: URL(string: url)) { phase in
            switch phase {
            case .success(let image):
                image
                    .resizable()
                    .aspectRatio(contentMode: .fill)
            case .failure:
                Color.black
            case .empty:
                Color.black
            @unknown default:
                Color.black
            }
        }
        .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity)
        .scaleEffect(1.2)
        .ignoresSafeArea()
        .overlay(Color.black.opacity(0.6))
        .blur(radius: 40)
        .ignoresSafeArea()
    }
}

struct ThemePickerSheetView: View {
    private var state: PlaybackStateManager { .shared }
    @Environment(\.dismiss) private var dismiss

    private let columns = [
        GridItem(.flexible(), spacing: 12),
        GridItem(.flexible(), spacing: 12)
    ]

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVGrid(columns: columns, spacing: 12) {
                    ForEach(JamTheme.all) { theme in
                        let isSelected = state.currentTheme == theme.id
                        Button {
                            let gen = UIImpactFeedbackGenerator(style: .light)
                            gen.impactOccurred()
                            withAnimation(.easeInOut(duration: 0.2)) {
                                state.setTheme(theme.id)
                            }
                        } label: {
                            themeCard(theme, isSelected: isSelected)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .navigationTitle("Theme")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        dismiss()
                    }
                    .fontWeight(.semibold)
                }
            }
        }
    }

    @ViewBuilder
    private func themeCard(_ theme: JamTheme, isSelected: Bool) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(theme.surface)
                    .frame(height: 30)
                    .overlay(
                        HStack(spacing: 6) {
                            Circle()
                                .fill(theme.accent)
                                .frame(width: 14, height: 14)
                                .overlay(
                                    Image(systemName: "play.fill")
                                        .font(.system(size: 6, weight: .bold))
                                        .foregroundStyle(theme.bg)
                                )
                            VStack(alignment: .leading, spacing: 3) {
                                Capsule()
                                    .fill(theme.accent.opacity(0.9))
                                    .frame(width: 44, height: 4)
                                Capsule()
                                    .fill(theme.muted.opacity(0.6))
                                    .frame(width: 28, height: 3)
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 8)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .strokeBorder(theme.muted.opacity(theme.isLight ? 0.25 : 0.12), lineWidth: 0.5)
                    )
            }

            HStack(spacing: 6) {
                Text(theme.name)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(theme.accent)
                    .lineLimit(1)

                Spacer(minLength: 4)

                if isSelected {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(theme.accent)
                } else {
                    Circle()
                        .fill(theme.accent)
                        .frame(width: 10, height: 10)
                }
            }
        }
        .padding(12)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(theme.bg)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(
                    isSelected ? theme.accent : theme.muted.opacity(0.3),
                    lineWidth: isSelected ? 2 : 1
                )
        )
    }
}

// MARK: - Audio & Equalizer Settings Sheet

struct AudioSettingsSheetView: View {
    private var state: PlaybackStateManager { .shared }
    @Environment(\.dismiss) private var dismiss

    private var isFlat: Bool {
        state.eqBands.allSatisfy { abs($0) < 0.05 }
    }

    var body: some View {
        NavigationStack {
            List {
                normalizationSection
                equalizerSection
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Audio & Equalizer")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        dismiss()
                    }
                    .fontWeight(.semibold)
                }
            }
        }
    }

    // MARK: - Volume Normalization

    @ViewBuilder
    private var normalizationSection: some View {
        Section {
            Toggle("Volume Normalization", isOn: Binding(
                get: { state.volumeNormalizationEnabled },
                set: { state.volumeNormalizationEnabled = $0 }
            ))
            .tint(state.themeAccentColor)
        } footer: {
            Text("Balances loudness automatically across all songs.")
        }
    }

    // MARK: - Multiband Equalizer

    @ViewBuilder
    private var equalizerSection: some View {
        Section {
            Toggle("Equalizer", isOn: Binding(
                get: { state.eqEnabled },
                set: { state.eqEnabled = $0 }
            ))
            .tint(state.themeAccentColor)

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(JamEQPreset.presets) { preset in
                        let selected = state.eqPresetId == preset.id
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            withAnimation(.easeOut(duration: 0.18)) {
                                if !state.eqEnabled {
                                    state.eqEnabled = true
                                }
                                state.selectEQPreset(preset)
                            }
                        } label: {
                            Text(preset.name)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(selected ? Color(red: 13/255, green: 13/255, blue: 15/255) : Color.primary)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 7)
                                .background(
                                    selected ? state.themeAccentColor : Color(.tertiarySystemFill),
                                    in: Capsule()
                                )
                        }
                        .buttonStyle(.plain)
                    }

                    if state.eqPresetId == "custom" {
                        Text("Custom")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Color(red: 13/255, green: 13/255, blue: 15/255))
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .background(state.themeAccentColor, in: Capsule())
                    }
                }
                .padding(.vertical, 4)
            }
            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))

            VStack(spacing: 12) {
                HStack(spacing: 8) {
                    ForEach(0..<JamEQPreset.bandCount, id: \.self) { idx in
                        VerticalEQSlider(
                            label: JamEQPreset.labels[idx],
                            value: idx < state.eqBands.count ? state.eqBands[idx] : 0.0,
                            accentColor: state.themeAccentColor,
                            isEnabled: state.eqEnabled,
                            onChange: { newVal in
                                state.setEQBand(at: idx, gainDb: newVal)
                            }
                        )
                    }
                }
                .padding(.top, 8)
                .padding(.bottom, 4)

                if !isFlat {
                    HStack {
                        Spacer()
                        Button("Reset") {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            withAnimation(.easeOut(duration: 0.18)) {
                                state.resetEQ()
                            }
                        }
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(state.themeAccentColor)
                        .buttonStyle(.plain)
                    }
                }
            }
            .padding(.vertical, 4)
        } header: {
            Text("Multiband Equalizer")
        }
    }
}

private struct VerticalEQSlider: View {
    let label: String
    let value: Double // -12 ... +12
    let accentColor: Color
    let isEnabled: Bool
    let onChange: (Double) -> Void

    private let trackHeight: CGFloat = 156

    private var normalized: CGFloat {
        CGFloat((min(max(value, -12.0), 12.0) + 12.0) / 24.0)
    }

    private var formattedValue: String {
        let rounded = (value * 2.0).rounded() / 2.0
        if abs(rounded) < 0.1 { return "0" }
        if rounded.truncatingRemainder(dividingBy: 1) == 0 {
            return String(format: "%+.0f", rounded)
        }
        return String(format: "%+.1f", rounded)
    }

    var body: some View {
        VStack(spacing: 8) {
            Text(formattedValue)
                .font(.system(size: 10, weight: .semibold).monospacedDigit())
                .foregroundStyle(isEnabled && abs(value) >= 0.1 ? accentColor : .secondary)
                .frame(height: 14)

            GeometryReader { geo in
                let h = geo.size.height
                let thumbY = h * (1.0 - normalized)
                let midY = h * 0.5
                let fillTop = min(thumbY, midY)
                let fillHeight = max(abs(thumbY - midY), 2)

                ZStack {
                    Capsule()
                        .fill(Color(.tertiarySystemFill))
                        .frame(width: 5, height: h)

                    Rectangle()
                        .fill(Color.primary.opacity(0.22))
                        .frame(width: 14, height: 1)
                        .position(x: geo.size.width / 2, y: midY)

                    Capsule()
                        .fill(isEnabled ? accentColor : Color.secondary.opacity(0.45))
                        .frame(width: 5, height: fillHeight)
                        .position(x: geo.size.width / 2, y: fillTop + fillHeight / 2)

                    Circle()
                        .fill(Color.white)
                        .frame(width: 18, height: 18)
                        .shadow(color: .black.opacity(0.25), radius: 3, y: 1)
                        .overlay(
                            Circle()
                                .strokeBorder(isEnabled ? accentColor : Color.secondary.opacity(0.5), lineWidth: 2)
                        )
                        .position(x: geo.size.width / 2, y: thumbY)
                }
                .contentShape(Rectangle())
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { drag in
                            guard isEnabled else { return }
                            let clampedY = min(max(drag.location.y, 0), h)
                            let ratio = 1.0 - (clampedY / h)
                            let db = Double(ratio) * 24.0 - 12.0
                            onChange(db)
                        }
                )
                .onTapGesture(count: 2) {
                    guard isEnabled else { return }
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    onChange(0.0)
                }
            }
            .frame(height: trackHeight)

            Text(label)
                .font(.system(size: 11, weight: .medium).monospacedDigit())
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity)
        .opacity(isEnabled ? 1.0 : 0.5)
    }
}