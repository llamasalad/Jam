import SwiftUI
import UIKit

struct MainSwiftUIView: View {
    private var state: PlaybackStateManager { .shared }
    private var store: LibraryStore { .shared }
    @State private var selectedTab: String = "library"
    @State private var browseMode: JamLibraryBrowseMode = .home
    @State private var isSearchActive: Bool = false
    @State private var searchQuery: String = ""
    @State private var showExpandedPlayer: Bool = false
    @State private var showThemePicker: Bool = false
    @State private var nativeNavPath = NavigationPath()
    @FocusState private var isSearchFieldFocused: Bool
    @State private var themeChangePulse: Int = 0
    @State private var qualityChangePulse: Int = 0
    @Namespace private var playerNamespace

    private var showNativeHome: Bool {
        selectedTab == "library" && !isSearchActive
    }

    private var showNativePlaylists: Bool {
        selectedTab == "playlists" && !isSearchActive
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
        NavigationStack(path: $nativeNavPath) {
            ZStack {
                if showNativeHome {
                    NativeHomeView(
                        browseMode: browseMode,
                        onNavigate: { route in
                            nativeNavPath.append(route)
                        }
                    )
                }

                if showNativePlaylists {
                    NativePlaylistsView(
                        onSelectPlaylist: { playlist in
                            nativeNavPath.append(JamNativeRoute.playlist(playlist))
                        }
                    )
                    .background(Color(.systemBackground))
                }

                if isSearchActive {
                    NativeSearchView(
                        query: searchQuery,
                        onNavigate: { route in
                            isSearchFieldFocused = false
                            nativeNavPath.append(route)
                        }
                    )
                }
            }
            .navigationDestination(for: JamNativeRoute.self) { route in
                switch route {
                case .playlist(let playlist):
                    NativePlaylistDetailView(
                        playlist: playlist,
                        onNavigate: { nextRoute in
                            nativeNavPath.append(nextRoute)
                        }
                    )
                case .album(let albumRoute):
                    NativeAlbumDetailView(
                        route: albumRoute,
                        onNavigate: { nextRoute in
                            nativeNavPath.append(nextRoute)
                        }
                    )
                case .artist(let artistRoute):
                    NativeArtistDetailView(
                        route: artistRoute,
                        onNavigate: { nextRoute in
                            nativeNavPath.append(nextRoute)
                        }
                    )
                }
            }
            .navigationTitle("")
            .navigationBarTitleDisplayMode(.inline)
            .safeAreaPadding(.bottom, state.hasSong ? 76 : 0)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    if showNativeHome {
                        Menu {
                            Picker("Browse", selection: $browseMode) {
                                ForEach(JamLibraryBrowseMode.allCases) { mode in
                                    Label(mode.rawValue, systemImage: mode.sfSymbol)
                                        .tag(mode)
                                }
                            }
                        } label: {
                            Image(systemName: "rectangle.stack")
                        }
                    }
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

                        Button(role: .destructive) {
                            nativeNavPath = NavigationPath()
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

                ToolbarItemGroup(placement: .bottomBar) {
                    if isSearchActive {
                        HStack(spacing: 8) {
                            Image(systemName: "magnifyingglass")
                                .frame(width: 44, height: 44)
                                .foregroundStyle(.secondary)

                            TextField("Search", text: $searchQuery)
                                .focused($isSearchFieldFocused)
                                .font(.body)
                                .foregroundStyle(.primary)
                                .autocorrectionDisabled()
                                .textInputAutocapitalization(.never)
                                .submitLabel(.search)

                                Button(action: {
                                    isSearchFieldFocused = false
                                    isSearchActive = false
                                    searchQuery = ""
                                }) {
                                    Image(systemName: "xmark")
                                        .foregroundStyle(.secondary)
                                        .frame(width: 44, height: 44)
                                }
                                .buttonStyle(.plain)
                        }

                    } else {
                        Button(action: {
                            withAnimation {
                                if selectedTab == "library" && browseMode != .home {
                                    browseMode = .home
                                }
                                nativeNavPath = NavigationPath()
                                selectedTab = "library"
                            }
                        }) {
                            Image(systemName: selectedTab == "library" ? "house.fill" : "house")
                                .frame(width: 44, height: 44)
                        }
                        .foregroundStyle(selectedTab == "library" ? .primary : .secondary)

                        Button(action: {
                            withAnimation {
                                if selectedTab == "playlists" {
                                    nativeNavPath = NavigationPath()
                                }
                                selectedTab = "playlists"
                            }
                            Task { await LibraryStore.shared.loadPlaylists() }
                        }) {
                            Image(systemName: "list.triangle")
                                .frame(width: 44, height: 44)
                        }
                        .foregroundStyle(selectedTab == "playlists" ? .primary : .secondary)

                        Spacer()

                        Button(action: {
                            withAnimation {
                                nativeNavPath = NavigationPath()
                                isSearchActive = true
                            }
                            Task { await LibraryStore.shared.loadTracksLibrary() }
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                                isSearchFieldFocused = true
                            }
                        }) {
                            Image(systemName: "magnifyingglass")
                                .frame(width: 44, height: 44)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .overlay(alignment: .bottom) {
            if state.hasSong {
                MiniPlayerView(showExpandedPlayer: $showExpandedPlayer)
                    .matchedTransitionSource(id: "expandedPlayer", in: playerNamespace)
                    .padding(.horizontal, 12)
                    .padding(.bottom, nativeNavPath.isEmpty ? 64 : 8)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .ignoresSafeArea(.keyboard)
        .animation(.spring(response: 0.35, dampingFraction: 0.85), value: state.hasSong)
        .animation(.spring(response: 0.35, dampingFraction: 0.85), value: isSearchActive)
        .animation(.spring(response: 0.35, dampingFraction: 0.85), value: nativeNavPath.isEmpty)
        .task {
            await state.loadCanvasMap()
            await store.loadHomeData()
            state.restoreSavedQueueIfNeeded()
        }
        .onChange(of: state.pendingNativeRoute) { _, route in
            guard let route else { return }
            state.pendingNativeRoute = nil
            isSearchFieldFocused = false
            nativeNavPath.append(route)
        }
        .sheet(isPresented: $showExpandedPlayer) {
            ExpandedPlayerView()
                .presentationDragIndicator(.visible)
                .navigationTransition(.zoom(sourceID: "expandedPlayer", in: playerNamespace))
        }
        .sheet(isPresented: $showThemePicker) {
            ThemePickerSheetView()
                .tint(state.themeAccentColor)
                .presentationDetents([.medium])
                .presentationDragIndicator(.visible)
        }
    }
}

struct MiniPlayerView: View {
    private var state: PlaybackStateManager { .shared }
    @Binding var showExpandedPlayer: Bool

    var body: some View {
        HStack(spacing: 12) {
            Button {
                showExpandedPlayer = true
            } label: {
                HStack(spacing: 12) {
                    AsyncImage(url: URL(string: state.coverUrl)) { phase in
                        switch phase {
                        case .success(let image):
                            image
                                .resizable()
                                .aspectRatio(contentMode: .fill)
                        case .failure:
                            Image(systemName: "music.note")
                                .font(.system(size: 18, weight: .medium))
                                .foregroundStyle(.secondary)
                        case .empty:
                            ProgressView()
                        @unknown default:
                            ProgressView()
                        }
                    }
                    .frame(width: 44, height: 44)
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .glassEffect(in: RoundedRectangle(cornerRadius: 8, style: .continuous))

                    VStack(alignment: .leading, spacing: 2) {
                        MarqueeText(text: state.title.isEmpty ? "Not Playing" : state.title, font: .headline)
                            .fontWeight(.semibold)

                        if !state.artist.isEmpty {
                            Text(state.artist)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            HStack(spacing: 4) {
                Button(action: { state.triggerPrev() }) {
                    Image(systemName: "backward.fill")
                        .imageScale(.large)
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(TransportButtonStyle())

                Button(action: { state.togglePlayPause() }) {
                    Image(systemName: state.isPlaying ? "pause.fill" : "play.fill")
                        .font(.title2)
                        .contentTransition(.symbolEffect(.replace))
                        .animation(.snappy(duration: 0.22), value: state.isPlaying)
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(TransportButtonStyle())

                Button(action: { state.triggerNext() }) {
                    Image(systemName: "forward.fill")
                        .imageScale(.large)
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(TransportButtonStyle())
            }
            .fixedSize()
        }
        .padding(.horizontal)
        .padding(.vertical, 6)
        .glassEffect()
        .contentShape(Rectangle())
        .onTapGesture {
            showExpandedPlayer = true
        }
    }
}

struct ExpandedPlayerView: View {
    private var state: PlaybackStateManager { .shared }
    @Environment(\.dismiss) private var dismiss
    @State private var showQueue: Bool = false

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

                    Button(action: {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        withAnimation(.spring(response: 0.3, dampingFraction: 0.85)) {
                            state.toggleLyricSnippet()
                        }
                    }) {
                        Image(systemName: state.lyricSnippetDisabled ? "quote.bubble" : "quote.bubble.fill")
                            .imageScale(.large)
                            .foregroundStyle(state.lyricSnippetDisabled ? .secondary : .primary)
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)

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
                if !isDragging {
                    let upper = max(state.duration, 1.0)
                    localTime = min(max(newTime, 0.0), upper)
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
            localTime = 0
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
    @Environment(\.dismiss) private var dismiss
    @State private var visibleTracker = VisibleLinesTracker()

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

            VStack {
                HStack {
                    Button(action: { state.togglePlayPause() }) {
                        Image(systemName: state.isPlaying ? "pause.fill" : "play.fill")
                            .font(.system(size: 20))
                            .contentTransition(.symbolEffect(.replace))
                            .animation(.snappy(duration: 0.22), value: state.isPlaying)
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(TransportButtonStyle())
                    Spacer()
                    Button(action: { dismiss() }) {
                        Image(systemName: "xmark")
                            .font(.system(size: 20))
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)
                }
                .padding()

                ScrollViewReader { proxy in
                    ScrollView(showsIndicators: false) {
                        LazyVStack(alignment: .leading, spacing: 30) {
                            if state.fullLyrics.isEmpty {
                                Text(state.isPreview ? "Lyrics disabled for preview songs" : (state.isFetchingLyrics ? "Loading lyrics..." : "No lyrics available"))
                                    .font(.title)
                                    .fontWeight(.medium)
                                    .foregroundStyle(.white.opacity(0.6))
                            } else {
                                ForEach(Array(state.fullLyrics.enumerated()), id: \.offset) { index, lyricDict in
                                    if let time = lyricDict["time"] as? Double,
                                       let text = lyricDict["text"] as? String {

                                        let isActive = state.activeLyricIndex == index

                                        Text(text.isEmpty ? "•" : text)
                                            .font(.system(size: 30, weight: .bold))
                                            .foregroundStyle(isActive ? .white : .white.opacity(0.2))
                                            .multilineTextAlignment(.leading)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                            .id(index)
                                            .animation(.easeOut(duration: 0.2), value: isActive)
                                            .onTapGesture {
                                                if time >= 0 {
                                                    state.performSeek(to: time)
                                                }
                                            }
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
                                                        withAnimation(.easeInOut(duration: 0.3)) {
                                                            proxy.scrollTo(index, anchor: .center)
                                                        }
                                                    }
                                                }
                                            }
                                    }
                                }
                            }
                        }
                        .padding(.horizontal, 32)
                        .padding(.bottom, 120)
                        .padding(.top, 40)
                    }
                    .onChange(of: state.fullLyrics.count) { _, newCount in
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
                    Button(action: { dismiss() }) {
                        Image(systemName: "xmark")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .frame(width: 32, height: 32)
                            .background(Color.primary.opacity(0.08))
                            .clipShape(Circle())
                    }
                    .buttonStyle(.plain)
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
                                QueueRowView(
                                    title: (item["title"] as? String) ?? "Unknown",
                                    artist: (item["artist"] as? String) ?? "",
                                    album: (item["album"] as? String) ?? "",
                                    coverUrl: (item["coverUrl"] as? String) ?? "",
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

                    if !artist.isEmpty {
                        Text(artist)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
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
                    if !artist.isEmpty {
                        Button {
                            onGoToArtist(artist)
                        } label: {
                            Label("Go to Artist", systemImage: "person.wave.2")
                        }
                    }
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