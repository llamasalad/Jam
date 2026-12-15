import SwiftUI
import UIKit

struct NativeAuthView: View {
    private var state: PlaybackStateManager { .shared }
    private var store: LibraryStore { .shared }

    @State private var tokenInput: String = ""
    @State private var isVerifying: Bool = false
    @State private var errorMessage: String? = nil
    @FocusState private var isFieldFocused: Bool

    var body: some View {
        ZStack {
            Color(.systemBackground)
                .ignoresSafeArea()

            VStack(spacing: 24) {
                Spacer()

                VStack(spacing: 10) {
                    Image(systemName: "waveform.circle.fill")
                        .font(.system(size: 64))
                        .foregroundStyle(state.themeAccentColor)

                    Text("Jam!")
                        .font(.largeTitle.bold())

                    Text("Enter your access token to sign in")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }

                VStack(spacing: 12) {
                    SecureField("Access token", text: $tokenInput)
                        .focused($isFieldFocused)
                        .textContentType(.password)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .submitLabel(.go)
                        .onSubmit {
                            Task { await signIn() }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 14)
                        .background(Color(.secondarySystemBackground))
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

                    if let errorMessage {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(.red)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }

                    Button {
                        Task { await signIn() }
                    } label: {
                        HStack {
                            if isVerifying {
                                ProgressView()
                                    .tint(.black)
                            } else {
                                Text("Sign In")
                                    .font(.headline)
                            }
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                        .background(state.themeAccentColor)
                        .foregroundStyle(Color(red: 13/255, green: 13/255, blue: 15/255))
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(tokenInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isVerifying)
                }
                .padding(.horizontal, 28)

                Spacer()
                Spacer()
            }
        }
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                isFieldFocused = true
            }
        }
    }

    private func signIn() async {
        let trimmed = tokenInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !isVerifying else { return }

        isFieldFocused = false
        isVerifying = true
        errorMessage = nil
        defer { isVerifying = false }

        let valid = await JamAPIClient.shared.verifyAuthToken(trimmed)
        if valid {
            JamAPIClient.shared.authToken = trimmed
            store.markAuthTokenAvailable()
            await state.loadCanvasMap()
            await store.loadHomeData(force: true)
            state.restoreSavedQueueIfNeeded()
        } else {
            errorMessage = "Invalid token. Please try again."
        }
    }
}
