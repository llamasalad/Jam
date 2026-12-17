import Foundation
import AVFoundation
import MediaToolbox
import Accelerate
import os

// MARK: - ReplayGain & Equalizer Types

enum ReplayGainMode: String, CaseIterable, Identifiable {
    case off = "off"
    case track = "track"
    case album = "album"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .off: return "Off"
        case .track: return "Track"
        case .album: return "Album"
        }
    }

    var description: String {
        switch self {
        case .off: return "Original track loudness"
        case .track: return "Consistent volume across all songs"
        case .album: return "Preserves album dynamics"
        }
    }
}

struct TrackReplayGain: Sendable, Hashable {
    let trackGain: Double?
    let albumGain: Double?
    let trackPeak: Double?
    let albumPeak: Double?

    var hasAnyTag: Bool {
        trackGain != nil || albumGain != nil
    }
}

struct JamEQPreset: Identifiable, Hashable {
    let id: String
    let name: String
    let gains: [Double] // 6 bands in dB (-12 ... +12)

    static let frequencies: [Double] = [60, 150, 400, 1000, 2400, 15000]
    static let labels: [String] = ["60", "150", "400", "1K", "2.4K", "15K"]
    static let bandCount: Int = 6

    static let flat = JamEQPreset(id: "flat", name: "Flat", gains: [0, 0, 0, 0, 0, 0])

    static let presets: [JamEQPreset] = [
        flat,
        JamEQPreset(id: "bass_boost", name: "Bass Boost", gains: [6.0, 4.5, 1.5, 0.0, 0.0, 0.5]),
        JamEQPreset(id: "vocal", name: "Vocal", gains: [-2.0, -1.0, 1.5, 4.0, 3.5, 1.0]),
        JamEQPreset(id: "electronic", name: "Electronic", gains: [5.0, 3.5, -1.0, 0.5, 3.0, 4.5]),
        JamEQPreset(id: "acoustic", name: "Acoustic", gains: [2.5, 1.5, 0.5, 1.0, 2.5, 3.0]),
        JamEQPreset(id: "rock", name: "Rock", gains: [4.0, 2.0, -1.0, 1.0, 3.0, 4.0]),
        JamEQPreset(id: "late_night", name: "Late Night", gains: [3.0, 1.5, 0.0, 1.0, -1.5, -3.0]),
        JamEQPreset(id: "treble_boost", name: "Treble Boost", gains: [0.0, 0.0, 0.5, 1.5, 3.5, 5.5]),
    ]

    static func named(_ id: String) -> JamEQPreset? {
        presets.first(where: { $0.id == id })
    }
}

// MARK: - Thread-Safe Shared DSP Settings

final class AudioDSPSettingsStore: @unchecked Sendable {
    struct Snapshot: Sendable {
        var generation: UInt64 = 1
        var eqEnabled: Bool = false
        var bandGains: [Double] = JamEQPreset.flat.gains
        var replayGainMode: ReplayGainMode = .off
        var preampDb: Double = 0.0
        var fallbackGainDb: Double = -4.0
        var preventClipping: Bool = true

        var isProcessingActive: Bool {
            eqEnabled || replayGainMode != .off
        }
    }

    static let shared = AudioDSPSettingsStore()

    private let lock = OSAllocatedUnfairLock(initialState: Snapshot())

    private init() {}

    func snapshot() -> Snapshot {
        lock.withLock { $0 }
    }

    func update(
        eqEnabled: Bool,
        bandGains: [Double],
        replayGainMode: ReplayGainMode,
        preampDb: Double,
        fallbackGainDb: Double,
        preventClipping: Bool
    ) {
        let clampedBands: [Double] = (0..<JamEQPreset.bandCount).map { idx in
            let v = idx < bandGains.count ? bandGains[idx] : 0.0
            return min(max(v, -12.0), 12.0)
        }
        let clampedPreamp = min(max(preampDb, -6.0), 6.0)
        let clampedFallback = min(max(fallbackGainDb, -12.0), 0.0)

        lock.withLock { state in
            state.eqEnabled = eqEnabled
            state.bandGains = clampedBands
            state.replayGainMode = replayGainMode
            state.preampDb = clampedPreamp
            state.fallbackGainDb = clampedFallback
            state.preventClipping = preventClipping
            state.generation &+= 1
        }
    }

    static func computeTargetGain(state: Snapshot, trackRG: TrackReplayGain) -> (linear: Float, appliedDb: Double) {
        guard state.replayGainMode != .off else {
            return (1.0, 0.0)
        }

        let baseGainDb: Double
        let peak: Double?
        switch state.replayGainMode {
        case .off:
            return (1.0, 0.0)
        case .track:
            baseGainDb = trackRG.trackGain ?? trackRG.albumGain ?? state.fallbackGainDb
            peak = trackRG.trackPeak ?? trackRG.albumPeak
        case .album:
            baseGainDb = trackRG.albumGain ?? trackRG.trackGain ?? state.fallbackGainDb
            peak = trackRG.albumPeak ?? trackRG.trackPeak
        }

        let totalDb = baseGainDb + state.preampDb
        var linear = pow(10.0, totalDb / 20.0)

        if state.preventClipping, let peak, peak > 0.001 {
            let maxLinear = 0.98 / peak
            if linear > maxLinear {
                linear = maxLinear
            }
        }

        linear = min(max(linear, 0.05), 4.0)
        let effectiveDb = 20.0 * log10(linear)
        return (Float(linear), effectiveDb)
    }
}

// MARK: - Biquad Coefficient Design (RBJ Audio EQ Cookbook)

private enum BiquadDesigner {
    static func coefficients(gains: [Double], sampleRate: Double) -> [Double] {
        let sr = sampleRate > 8000 ? sampleRate : 44100.0
        var coeffs = [Double]()
        coeffs.reserveCapacity(JamEQPreset.bandCount * 5)

        for i in 0..<JamEQPreset.bandCount {
            let freq = JamEQPreset.frequencies[i]
            let gainDb = i < gains.count ? gains[i] : 0.0

            if abs(gainDb) < 0.05 || freq >= sr * 0.45 {
                coeffs.append(contentsOf: [1.0, 0.0, 0.0, 0.0, 0.0])
                continue
            }

            let a = pow(10.0, gainDb / 40.0)
            let w0 = 2.0 * Double.pi * freq / sr
            let cosW0 = cos(w0)
            let sinW0 = sin(w0)

            let b0, b1, b2, a0, a1, a2: Double
            if i == 0 {
                // Low-shelf (S = 1.0)
                let alpha = sinW0 / sqrt(2.0)
                let twoSqrtAAlpha = 2.0 * sqrt(a) * alpha
                b0 = a * ((a + 1.0) - (a - 1.0) * cosW0 + twoSqrtAAlpha)
                b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cosW0)
                b2 = a * ((a + 1.0) - (a - 1.0) * cosW0 - twoSqrtAAlpha)
                a0 = (a + 1.0) + (a - 1.0) * cosW0 + twoSqrtAAlpha
                a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cosW0)
                a2 = (a + 1.0) + (a - 1.0) * cosW0 - twoSqrtAAlpha
            } else if i == JamEQPreset.bandCount - 1 {
                // High-shelf (S = 1.0)
                let alpha = sinW0 / sqrt(2.0)
                let twoSqrtAAlpha = 2.0 * sqrt(a) * alpha
                b0 = a * ((a + 1.0) + (a - 1.0) * cosW0 + twoSqrtAAlpha)
                b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cosW0)
                b2 = a * ((a + 1.0) + (a - 1.0) * cosW0 - twoSqrtAAlpha)
                a0 = (a + 1.0) - (a - 1.0) * cosW0 + twoSqrtAAlpha
                a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cosW0)
                a2 = (a + 1.0) - (a - 1.0) * cosW0 - twoSqrtAAlpha
            } else {
                // Peaking EQ (Q = 1.1)
                let q = 1.1
                let alpha = sinW0 / (2.0 * q)
                b0 = 1.0 + alpha * a
                b1 = -2.0 * cosW0
                b2 = 1.0 - alpha * a
                a0 = 1.0 + alpha / a
                a1 = -2.0 * cosW0
                a2 = 1.0 - alpha / a
            }

            guard a0 != 0 && a0.isFinite else {
                coeffs.append(contentsOf: [1.0, 0.0, 0.0, 0.0, 0.0])
                continue
            }
            coeffs.append(contentsOf: [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0])
        }

        return coeffs
    }
}

// MARK: - CoreAudio Tap Context & Factory

private final class AudioTapContext {
    let trackReplayGain: TrackReplayGain

    var sampleRate: Double = 44100.0
    var channelCount: Int = 2
    var isFloat32: Bool = false
    var isNonInterleaved: Bool = true
    var maxFrames: Int = 0

    var biquadSetup: vDSP_biquad_Setup?
    var delays: [[Float]] = []
    var scratchIn: [Float] = []
    var scratchOut: [Float] = []
    var coeffsDoubleBuffer: [Double] = Array(repeating: 0.0, count: JamEQPreset.bandCount * 5)
    var coeffsFloatBuffer: [Float] = Array(repeating: 0.0, count: JamEQPreset.bandCount * 5)

    var lastGeneration: UInt64 = 0
    var eqEnabled: Bool = false
    var preventClipping: Bool = true
    var currentGain: Float = 1.0
    var targetGain: Float = 1.0

    init(trackReplayGain: TrackReplayGain) {
        self.trackReplayGain = trackReplayGain
    }

    func prepare(maxFrames: Int, format: AudioStreamBasicDescription) {
        cleanup()

        self.sampleRate = format.mSampleRate > 0 ? format.mSampleRate : 44100.0
        self.channelCount = max(1, min(Int(format.mChannelsPerFrame), 8))
        let flags = format.mFormatFlags
        self.isFloat32 = (flags & kAudioFormatFlagIsFloat) != 0 && format.mBitsPerChannel == 32
        self.isNonInterleaved = (flags & kAudioFormatFlagIsNonInterleaved) != 0
        self.maxFrames = max(maxFrames, 4096)

        let delayLength = 2 * JamEQPreset.bandCount + 2
        self.delays = (0..<channelCount).map { _ in Array(repeating: 0.0, count: delayLength) }
        self.scratchIn = Array(repeating: 0.0, count: self.maxFrames)
        self.scratchOut = Array(repeating: 0.0, count: self.maxFrames)

        let snap = AudioDSPSettingsStore.shared.snapshot()
        self.coeffsDoubleBuffer = BiquadDesigner.coefficients(gains: snap.bandGains, sampleRate: self.sampleRate)
        self.coeffsFloatBuffer = self.coeffsDoubleBuffer.map { Float($0) }
        self.biquadSetup = coeffsDoubleBuffer.withUnsafeBufferPointer { ptr in
            vDSP_biquad_CreateSetup(ptr.baseAddress!, vDSP_Length(JamEQPreset.bandCount))
        }
        self.eqEnabled = snap.eqEnabled
        self.preventClipping = snap.preventClipping
        let computed = AudioDSPSettingsStore.computeTargetGain(state: snap, trackRG: trackReplayGain)
        self.targetGain = computed.linear
        self.currentGain = computed.linear
        self.lastGeneration = snap.generation
    }

    func cleanup() {
        if let setup = biquadSetup {
            vDSP_biquad_DestroySetup(setup)
            biquadSetup = nil
        }
        delays = []
        scratchIn = []
        scratchOut = []
    }

    func syncSettingsIfNeeded() {
        let snap = AudioDSPSettingsStore.shared.snapshot()
        guard snap.generation != lastGeneration else { return }
        lastGeneration = snap.generation

        let wasEQEnabled = eqEnabled
        eqEnabled = snap.eqEnabled
        preventClipping = snap.preventClipping

        let computed = AudioDSPSettingsStore.computeTargetGain(state: snap, trackRG: trackReplayGain)
        targetGain = computed.linear

        if eqEnabled, let setup = biquadSetup {
            let newCoeffs = BiquadDesigner.coefficients(gains: snap.bandGains, sampleRate: sampleRate)
            for i in 0..<min(coeffsFloatBuffer.count, newCoeffs.count) {
                coeffsFloatBuffer[i] = Float(newCoeffs[i])
            }
            coeffsFloatBuffer.withUnsafeBufferPointer { ptr in
                vDSP_biquad_SetCoefficientsSingle(setup, ptr.baseAddress!, 0, vDSP_Length(JamEQPreset.bandCount))
            }
            if !wasEQEnabled {
                for ch in 0..<delays.count {
                    for j in 0..<delays[ch].count {
                        delays[ch][j] = 0.0
                    }
                }
            }
        }
    }

    @inline(__always)
    private func applyGainAndSoftLimit(buffer: UnsafeMutablePointer<Float>, count: Int) {
        let target = targetGain
        var gain = currentGain
        let useLimiter = preventClipping || eqEnabled
        let threshold: Float = 0.94
        let knee: Float = 0.06
        let invKnee: Float = 1.0 / knee
        let slew: Float = 0.004

        for i in 0..<count {
            gain += (target - gain) * slew
            var s = buffer[i] * gain
            if !s.isFinite {
                s = 0.0
            } else if useLimiter {
                let mag = abs(s)
                if mag > threshold {
                    let shaped = threshold + knee * tanhf((mag - threshold) * invKnee)
                    s = s >= 0 ? shaped : -shaped
                }
            }
            buffer[i] = s
        }
        currentGain = gain
    }

    func process(bufferList: UnsafeMutablePointer<AudioBufferList>, frameCount: Int) {
        guard isFloat32, frameCount > 0, frameCount <= maxFrames else { return }

        syncSettingsIfNeeded()

        let gainUnity = abs(currentGain - 1.0) < 0.0005 && abs(targetGain - 1.0) < 0.0005
        if !eqEnabled && gainUnity {
            return
        }

        let buffers = UnsafeMutableAudioBufferListPointer(bufferList)

        if isNonInterleaved {
            let count = min(buffers.count, delays.count)
            let savedGain = currentGain
            for ch in 0..<count {
                guard let raw = buffers[ch].mData else { continue }
                let samples = raw.assumingMemoryBound(to: Float.self)
                let sampleCount = min(frameCount, Int(buffers[ch].mDataByteSize) / MemoryLayout<Float>.size)
                guard sampleCount > 0 else { continue }

                if eqEnabled, let setup = biquadSetup {
                    delays[ch].withUnsafeMutableBufferPointer { delayPtr in
                        scratchOut.withUnsafeMutableBufferPointer { outPtr in
                            vDSP_biquad(
                                setup,
                                delayPtr.baseAddress!,
                                samples,
                                1,
                                outPtr.baseAddress!,
                                1,
                                vDSP_Length(sampleCount)
                            )
                            samples.update(from: outPtr.baseAddress!, count: sampleCount)
                        }
                    }
                }

                currentGain = savedGain
                applyGainAndSoftLimit(buffer: samples, count: sampleCount)
            }
        } else if let first = buffers.first, let raw = first.mData {
            let interleaved = raw.assumingMemoryBound(to: Float.self)
            let channels = min(channelCount, delays.count)
            let totalSamples = Int(first.mDataByteSize) / MemoryLayout<Float>.size
            let frames = min(frameCount, totalSamples / max(channels, 1))
            guard frames > 0 else { return }

            let savedGain = currentGain
            for ch in 0..<channels {
                for f in 0..<frames {
                    scratchIn[f] = interleaved[f * channels + ch]
                }

                if eqEnabled, let setup = biquadSetup {
                    delays[ch].withUnsafeMutableBufferPointer { delayPtr in
                        scratchIn.withUnsafeBufferPointer { inPtr in
                            scratchOut.withUnsafeMutableBufferPointer { outPtr in
                                vDSP_biquad(
                                    setup,
                                    delayPtr.baseAddress!,
                                    inPtr.baseAddress!,
                                    1,
                                    outPtr.baseAddress!,
                                    1,
                                    vDSP_Length(frames)
                                )
                            }
                        }
                    }
                    scratchOut.withUnsafeMutableBufferPointer { outPtr in
                        currentGain = savedGain
                        applyGainAndSoftLimit(buffer: outPtr.baseAddress!, count: frames)
                    }
                    for f in 0..<frames {
                        interleaved[f * channels + ch] = scratchOut[f]
                    }
                } else {
                    scratchIn.withUnsafeMutableBufferPointer { inPtr in
                        currentGain = savedGain
                        applyGainAndSoftLimit(buffer: inPtr.baseAddress!, count: frames)
                    }
                    for f in 0..<frames {
                        interleaved[f * channels + ch] = scratchIn[f]
                    }
                }
            }
        }
    }

    deinit {
        cleanup()
    }
}

private let jamTapInit: MTAudioProcessingTapInitCallback = { _, clientInfo, tapStorageOut in
    tapStorageOut.pointee = clientInfo
}

private let jamTapFinalize: MTAudioProcessingTapFinalizeCallback = { tap in
    let storage = MTAudioProcessingTapGetStorage(tap)
    Unmanaged<AudioTapContext>.fromOpaque(storage).release()
}

private let jamTapPrepare: MTAudioProcessingTapPrepareCallback = { tap, maxFrames, processingFormat in
    let storage = MTAudioProcessingTapGetStorage(tap)
    let context = Unmanaged<AudioTapContext>.fromOpaque(storage).takeUnretainedValue()
    context.prepare(maxFrames: Int(maxFrames), format: processingFormat.pointee)
}

private let jamTapUnprepare: MTAudioProcessingTapUnprepareCallback = { tap in
    let storage = MTAudioProcessingTapGetStorage(tap)
    let context = Unmanaged<AudioTapContext>.fromOpaque(storage).takeUnretainedValue()
    context.cleanup()
}

private let jamTapProcess: MTAudioProcessingTapProcessCallback = { tap, numberFrames, _, bufferListInOut, numberFramesOut, flagsOut in
    let status = MTAudioProcessingTapGetSourceAudio(
        tap,
        numberFrames,
        bufferListInOut,
        flagsOut,
        nil,
        numberFramesOut
    )
    guard status == noErr else { return }

    let frames = Int(numberFramesOut.pointee)
    guard frames > 0 else { return }

    let storage = MTAudioProcessingTapGetStorage(tap)
    let context = Unmanaged<AudioTapContext>.fromOpaque(storage).takeUnretainedValue()
    context.process(bufferList: bufferListInOut, frameCount: frames)
}

enum AudioDSPFactory {
    static func makeAudioMix(for audioTrack: AVAssetTrack, replayGain: TrackReplayGain) -> AVMutableAudioMix? {
        let context = AudioTapContext(trackReplayGain: replayGain)
        let clientInfo = Unmanaged.passRetained(context).toOpaque()

        var callbacks = MTAudioProcessingTapCallbacks(
            version: kMTAudioProcessingTapCallbacksVersion_0,
            clientInfo: clientInfo,
            init: jamTapInit,
            finalize: jamTapFinalize,
            prepare: jamTapPrepare,
            unprepare: jamTapUnprepare,
            process: jamTapProcess
        )

        var tapRef: Unmanaged<MTAudioProcessingTap>?
        let status = MTAudioProcessingTapCreate(
            kCFAllocatorDefault,
            &callbacks,
            kMTAudioProcessingTapCreationFlag_PostEffects,
            &tapRef
        )
        guard status == noErr, let tap = tapRef?.takeRetainedValue() else {
            Unmanaged<AudioTapContext>.fromOpaque(clientInfo).release()
            return nil
        }

        let inputParams = AVMutableAudioMixInputParameters(track: audioTrack)
        inputParams.audioTapProcessor = tap

        let mix = AVMutableAudioMix()
        mix.inputParameters = [inputParams]
        return mix
    }
}
