import SwiftUI
import UIKit

struct NativePartySheetView: View {
    private var party: ListeningPartyManager { .shared }
    private var state: PlaybackStateManager { .shared }
    @Environment(\.dismiss) private var dismiss

    @State private var codeInput: String = ""
    @State private var copiedCodeFeedback: Bool = false
    @State private var copiedLinkFeedback: Bool = false
    @State private var pulseActive: Bool = false

    private var accent: Color { state.themeAccentColor }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 18) {
                    if party.isInParty {
                        activePartyContent
                    } else {
                        setupPartyContent
                    }
                }
                .padding(.horizontal, 18)
                .padding(.top, 12)
                .padding(.bottom, 28)
            }
            .background(Color(.systemGroupedBackground).ignoresSafeArea())
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if party.isInParty {
                    ToolbarItem(placement: .topBarLeading) {
                        statusPill
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        dismiss()
                    }
                    .fontWeight(.semibold)
                }
            }
        }
        .tint(accent)
        .onAppear {
            if let pending = party.pendingInviteCode, !pending.isEmpty {
                codeInput = pending
                party.pendingInviteCode = nil
            }
            withAnimation(.easeInOut(duration: 1.2).repeatForever(autoreverses: true)) {
                pulseActive = true
            }
        }
        .onChange(of: party.pendingInviteCode) { _, newCode in
            if let newCode, !newCode.isEmpty {
                codeInput = newCode
                party.pendingInviteCode = nil
            }
        }
    }

    private var statusPill: some View {
        let isLive = party.isConnected && !party.showSyncingBadge
        return HStack(spacing: 5) {
            Circle()
                .fill(isLive ? accent : Color.secondary)
                .frame(width: 6, height: 6)
                .opacity(pulseActive ? 0.45 : 1.0)
            Text(isLive ? "LIVE" : "SYNCING")
                .font(.caption2.weight(.bold))
                .tracking(0.6)
                .lineLimit(1)
        }
        .foregroundStyle(isLive ? accent : Color.secondary)
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(
            Capsule(style: .continuous)
                .fill(isLive ? accent.opacity(0.16) : Color(.tertiarySystemFill))
        )
        .fixedSize(horizontal: true, vertical: false)
    }

    private var setupPartyContent: some View {
        VStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 8) {
                Text("YOUR NAME")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .tracking(0.7)

                TextField(
                    "Listener",
                    text: Binding(
                        get: { party.displayName },
                        set: { party.displayName = $0 }
                    )
                )
                .textInputAutocapitalization(.words)
                .autocorrectionDisabled()
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(Color(.secondarySystemGroupedBackground))
                )
            }

            Button {
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                Task {
                    await party.createRoom()
                }
            } label: {
                HStack(spacing: 8) {
                    if party.isConnecting {
                        ProgressView()
                            .tint(.black)
                    } else {
                        Image(systemName: "antenna.radiowaves.left.and.right")
                            .font(.subheadline.weight(.semibold))
                    }
                    Text("Start Party")
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(.black)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 13)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(accent)
                )
            }
            .buttonStyle(.plain)
            .disabled(party.isConnecting)

            HStack(spacing: 10) {
                Rectangle()
                    .fill(Color(.separator))
                    .frame(height: 0.5)
                Text("OR JOIN A ROOM")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .tracking(0.6)
                Rectangle()
                    .fill(Color(.separator))
                    .frame(height: 0.5)
            }
            .padding(.vertical, 2)

            HStack(spacing: 10) {
                TextField("Room code", text: $codeInput)
                    .font(.system(.body, design: .monospaced).weight(.semibold))
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .submitLabel(.join)
                    .onChange(of: codeInput) { _, newValue in
                        let normalized = ListeningPartyManager.normalizeCode(newValue)
                        if normalized != newValue {
                            codeInput = normalized
                        }
                    }
                    .onSubmit {
                        party.joinRoom(code: codeInput)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .background(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(Color(.secondarySystemGroupedBackground))
                    )

                Button {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    party.joinRoom(code: codeInput)
                } label: {
                    Text("Join")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.black)
                        .padding(.horizontal, 20)
                        .padding(.vertical, 12)
                        .background(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .fill(accent)
                        )
                }
                .buttonStyle(.plain)
                .disabled(codeInput.count < 4 || party.isConnecting)
                .opacity(codeInput.count < 4 ? 0.55 : 1.0)
            }

            if let error = party.errorMessage, !error.isEmpty {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(Color.red.opacity(0.12))
                    )
            }
        }
    }

    private var activePartyContent: some View {
        VStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 10) {
                Text("ROOM CODE")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .tracking(0.7)

                HStack(spacing: 10) {
                    Button {
                        UIPasteboard.general.string = party.roomId
                        UINotificationFeedbackGenerator().notificationOccurred(.success)
                        copiedCodeFeedback = true
                        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                            copiedCodeFeedback = false
                        }
                    } label: {
                        HStack(spacing: 6) {
                            Text(party.roomId)
                                .font(.system(size: 26, weight: .bold, design: .monospaced))
                                .tracking(2)
                                .foregroundStyle(.primary)
                            Image(systemName: copiedCodeFeedback ? "checkmark" : "doc.on.doc")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(copiedCodeFeedback ? accent : .secondary)
                        }
                    }
                    .buttonStyle(.plain)

                    Spacer()

                    Button {
                        if let url = JamAPIClient.shared.partyInviteURL(roomId: party.roomId) {
                            UIPasteboard.general.string = url.absoluteString
                        } else {
                            UIPasteboard.general.string = party.roomId
                        }
                        UINotificationFeedbackGenerator().notificationOccurred(.success)
                        copiedLinkFeedback = true
                        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                            copiedLinkFeedback = false
                        }
                    } label: {
                        Text(copiedLinkFeedback ? "Copied" : "Copy Link")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.primary)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .background(
                                RoundedRectangle(cornerRadius: 9, style: .continuous)
                                    .fill(Color(.tertiarySystemFill))
                            )
                    }
                    .buttonStyle(.plain)

                    if let inviteURL = JamAPIClient.shared.partyInviteURL(roomId: party.roomId) {
                        ShareLink(item: inviteURL) {
                            Image(systemName: "square.and.arrow.up")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.primary)
                                .frame(width: 32, height: 32)
                                .background(
                                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                                        .fill(Color(.tertiarySystemFill))
                                )
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .padding(14)
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(Color(.secondarySystemGroupedBackground))
            )

            VStack(alignment: .leading, spacing: 10) {
                Text("LISTENERS (\(party.members.count))")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .tracking(0.7)

                VStack(spacing: 8) {
                    ForEach(party.members) { member in
                        HStack(spacing: 10) {
                            Circle()
                                .fill(accent)
                                .frame(width: 7, height: 7)
                            Text(member.id == party.peerId ? "\(member.name) (You)" : member.name)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                            Spacer()
                            Text(member.platform == "ios" ? "iOS" : "Web")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(
                                    Capsule(style: .continuous)
                                        .fill(Color(.tertiarySystemFill))
                                )
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 10)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(Color(.secondarySystemGroupedBackground))
                        )
                    }
                }
            }

            HStack(spacing: 10) {
                Button {
                    party.forceResync()
                } label: {
                    Text("Sync Now")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.primary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .fill(Color(.secondarySystemGroupedBackground))
                        )
                }
                .buttonStyle(.plain)
                .disabled(!party.isConnected)

                Button {
                    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                    party.leaveRoom()
                    dismiss()
                } label: {
                    Text("Leave Party")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.red)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .fill(Color.red.opacity(0.14))
                        )
                }
                .buttonStyle(.plain)
            }
            .padding(.top, 4)
        }
    }
}
