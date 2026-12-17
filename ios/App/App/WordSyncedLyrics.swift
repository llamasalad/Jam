import Foundation

// MARK: - Word & Syllable Synced Lyric Models

struct LyricSyllable: Identifiable, Hashable, Sendable {
    let id: Int
    let text: String
    let startTime: Double // seconds
    let endTime: Double   // seconds
    let isPart: Bool
    let isBackground: Bool
}

struct LyricWordGroup: Identifiable, Hashable, Sendable {
    let id: Int
    let syllables: [LyricSyllable]

    var startTime: Double { syllables.first?.startTime ?? 0 }
    var endTime: Double { syllables.last?.endTime ?? startTime }
    var combinedText: String { syllables.map(\.text).joined() }
}

struct LyricLineItem: Identifiable, Hashable, Sendable {
    let id: Int
    let startTime: Double
    let endTime: Double
    let text: String
    let words: [LyricWordGroup]
    let backgroundWords: [LyricWordGroup]
    let isWordSynced: Bool
    let isOppositeTurn: Bool
    let isPlain: Bool

    var isBreak: Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty || trimmed == "•" || trimmed == "·" || trimmed == "\u{00b7}"
    }
}

// MARK: - LyricsPlus (KPoe) Fetcher & Parser

enum WordSyncedLyricsClient {
    private static let session: URLSession = {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 8
        config.timeoutIntervalForResource = 12
        return URLSession(configuration: config)
    }()

    static func fetchWordSyncedLines(
        title: String,
        artist: String,
        album: String,
        duration: Double
    ) async -> [LyricLineItem]? {
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanArtist = artist.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanTitle.isEmpty, !cleanArtist.isEmpty else { return nil }

        var comps = URLComponents(string: "https://lyricsplus.binimum.org/v2/lyrics/get")
        var items = [
            URLQueryItem(name: "title", value: cleanTitle),
            URLQueryItem(name: "artist", value: cleanArtist),
            URLQueryItem(name: "source", value: "apple,lyricsplus,musixmatch,spotify,qq,deezer,musixmatch-word"),
        ]
        let cleanAlbum = album.trimmingCharacters(in: .whitespacesAndNewlines)
        if !cleanAlbum.isEmpty {
            items.append(URLQueryItem(name: "album", value: cleanAlbum))
        }
        if duration > 0 && duration.isFinite {
            items.append(URLQueryItem(name: "duration", value: String(Int(duration.rounded()))))
        }
        comps?.queryItems = items

        guard let url = comps?.url else { return nil }

        var req = URLRequest(url: url)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Jam/1.0", forHTTPHeaderField: "User-Agent")

        guard let (data, response) = try? await session.data(for: req),
              let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }

        let parsed = parseKPoeResponse(json)
        guard let parsed, isTrulyWordSynced(parsed) else {
            return nil
        }
        return parsed
    }

    /// Verifies the response actually has genuine per-word/syllable timestamps rather than
    /// single-blob lines or words all stamped with the same line start time.
    private static func isTrulyWordSynced(_ lines: [LyricLineItem]) -> Bool {
        var multiWordLineCount = 0
        var genuineWordSyncedLines = 0

        for line in lines {
            let spaceWordCount = line.text.split(whereSeparator: { $0.isWhitespace }).count
            if spaceWordCount >= 2 {
                multiWordLineCount += 1
            }

            let allSyllables = line.words.flatMap(\.syllables)
            guard line.isWordSynced, allSyllables.count >= 2 else { continue }

            // Require at least 2 distinct start times (>15ms apart) within the line
            var distinctBuckets = Set<Int>()
            for syl in allSyllables {
                distinctBuckets.insert(Int((syl.startTime * 66.0).rounded()))
            }
            if distinctBuckets.count >= 2 {
                genuineWordSyncedLines += 1
            }
        }

        guard genuineWordSyncedLines > 0 else { return false }
        if multiWordLineCount >= 4 {
            let ratio = Double(genuineWordSyncedLines) / Double(multiWordLineCount)
            return genuineWordSyncedLines >= 3 && ratio >= 0.35
        }
        return genuineWordSyncedLines >= 1
    }

    private static func parseKPoeResponse(_ root: [String: Any]) -> [LyricLineItem]? {
        let rawLines: [[String: Any]]
        if let arr = root["lyrics"] as? [[String: Any]] {
            rawLines = arr
        } else if let dataDict = root["data"] as? [String: Any],
                  let arr = dataDict["lyrics"] as? [[String: Any]] {
            rawLines = arr
        } else if let arr = root["data"] as? [[String: Any]] {
            rawLines = arr
        } else {
            return nil
        }
        guard !rawLines.isEmpty else { return nil }

        let responseType = (root["type"] as? String)?.lowercased() ?? ""
        let isLineOnlyType = responseType == "line"
            || responseType == "static"
            || responseType == "unsynced"
            || responseType == "plain"
            || responseType == "none"
        if isLineOnlyType {
            return nil
        }

        var primarySinger: String? = nil
        var result: [LyricLineItem] = []
        result.reserveCapacity(rawLines.count)

        for (lineIdx, entry) in rawLines.enumerated() {
            let lineStart = toSeconds(entry["time"], fallback: 0)
            let lineDur = toSeconds(entry["duration"], fallback: 0)
            let explicitEnd = toSeconds(entry["endTime"], fallback: -1)
            let lineEnd = explicitEnd > lineStart ? explicitEnd : (lineDur > 0 ? lineStart + lineDur : lineStart + 3.0)

            var isOpposite = false
            if let elementDict = entry["element"] as? [String: Any],
               let singer = elementDict["singer"] as? String, !singer.isEmpty {
                if primarySinger == nil {
                    primarySinger = singer
                } else if singer != primarySinger {
                    isOpposite = true
                }
            } else if let elementArr = entry["element"] as? [String] {
                isOpposite = elementArr.contains("opposite") || elementArr.contains("right")
            }

            let rawSyllables = (entry["syllabus"] as? [[String: Any]])
                ?? (entry["words"] as? [[String: Any]])
                ?? []

            var mainSyllables: [LyricSyllable] = []
            var bgSyllables: [LyricSyllable] = []

            if !isLineOnlyType && !rawSyllables.isEmpty {
                for (sIdx, sDict) in rawSyllables.enumerated() {
                    guard let sText = sDict["text"] as? String, !sText.isEmpty else { continue }
                    let sStart = toSeconds(sDict["time"], fallback: lineStart)
                    let sDur = toSeconds(sDict["duration"], fallback: 0)
                    let sEnd = (sDur <= 0 && rawSyllables.count == 1) ? lineEnd : max(sStart + max(sDur, 0.08), sStart + 0.08)
                    let isPart = (sDict["part"] as? Bool) ?? false
                    let isBg = (sDict["isBackground"] as? Bool) ?? false

                    let syl = LyricSyllable(
                        id: sIdx,
                        text: sText,
                        startTime: sStart,
                        endTime: sEnd,
                        isPart: isPart,
                        isBackground: isBg
                    )
                    if isBg {
                        bgSyllables.append(syl)
                    } else {
                        mainSyllables.append(syl)
                    }
                }
            }

            let fallbackText = (entry["text"] as? String) ?? ""
            let wordGroups = groupIntoWords(mainSyllables, fallbackLineText: fallbackText)
            let bgWordGroups = groupIntoWords(bgSyllables, fallbackLineText: "")

            let displayText: String
            if !fallbackText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                displayText = fallbackText
            } else {
                displayText = wordGroups.map(\.combinedText).joined(separator: " ")
            }

            let allMainSyllables = wordGroups.flatMap(\.syllables)
            var distinctLineTimes = Set<Int>()
            for syl in allMainSyllables {
                distinctLineTimes.insert(Int((syl.startTime * 66.0).rounded()))
            }
            let hasDistinctWordTiming = allMainSyllables.count >= 2 && distinctLineTimes.count >= 2
            let hasSingleTimedWord = wordGroups.count == 1 && allMainSyllables.count == 1
            let isWordSynced = !isLineOnlyType && (hasDistinctWordTiming || hasSingleTimedWord || !bgWordGroups.isEmpty)
            let effectiveStart = wordGroups.first?.startTime ?? lineStart
            let lastContentEnd = max(wordGroups.last?.endTime ?? 0, bgWordGroups.last?.endTime ?? 0)
            let explicitLineEnd = explicitEnd > lineStart ? explicitEnd : (lineDur > 0 ? lineStart + lineDur : 0)
            let effectiveEnd: Double
            if lastContentEnd > effectiveStart {
                effectiveEnd = max(lastContentEnd, explicitLineEnd)
            } else if explicitLineEnd > effectiveStart {
                effectiveEnd = explicitLineEnd
            } else {
                effectiveEnd = lineEnd
            }

            result.append(LyricLineItem(
                id: lineIdx,
                startTime: effectiveStart,
                endTime: effectiveEnd,
                text: displayText,
                words: wordGroups,
                backgroundWords: bgWordGroups,
                isWordSynced: isWordSynced,
                isOppositeTurn: isOpposite,
                isPlain: false
            ))
        }

        // Fill in next-line boundaries cleanly for lines with missing duration
        for i in 0..<result.count {
            if i + 1 < result.count {
                let nextStart = result[i + 1].startTime
                if result[i].endTime <= result[i].startTime && nextStart > result[i].startTime {
                    let old = result[i]
                    result[i] = LyricLineItem(
                        id: old.id,
                        startTime: old.startTime,
                        endTime: nextStart,
                        text: old.text,
                        words: old.words,
                        backgroundWords: old.backgroundWords,
                        isWordSynced: old.isWordSynced,
                        isOppositeTurn: old.isOppositeTurn,
                        isPlain: old.isPlain
                    )
                }
            }
        }

        return result
    }

    /// Groups multi-syllable words using boundary whitespace (matching am-lyrics.js) with
    /// a `part` / line-space fallback for providers that strip whitespace from syllables.
    private static func groupIntoWords(
        _ syllables: [LyricSyllable],
        fallbackLineText: String
    ) -> [LyricWordGroup] {
        guard !syllables.isEmpty else { return [] }

        let hasAnyBoundaryWhitespace = syllables.contains {
            $0.text.first?.isWhitespace == true || $0.text.last?.isWhitespace == true
        }

        var groups: [LyricWordGroup] = []
        var current: [LyricSyllable] = []

        if hasAnyBoundaryWhitespace {
            for i in 0..<syllables.count {
                let syl = syllables[i]
                let trimmed = syl.text.trimmingCharacters(in: .whitespaces)
                if !trimmed.isEmpty {
                    current.append(LyricSyllable(
                        id: syl.id,
                        text: trimmed,
                        startTime: syl.startTime,
                        endTime: syl.endTime,
                        isPart: syl.isPart,
                        isBackground: syl.isBackground
                    ))
                }

                let nextSyl = (i + 1 < syllables.count) ? syllables[i + 1] : nil
                let endsWithSpace = syl.text.last?.isWhitespace == true
                let nextStartsWithSpace = nextSyl?.text.first?.isWhitespace == true

                if (nextSyl == nil || endsWithSpace || nextStartsWithSpace) && !current.isEmpty {
                    groups.append(LyricWordGroup(id: groups.count, syllables: current))
                    current = []
                }
            }
        } else {
            let anyHasPart = syllables.contains(where: \.isPart)
            let lineHasSpaces = fallbackLineText
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .contains(where: \.isWhitespace)

            for syl in syllables {
                let trimmed = syl.text.trimmingCharacters(in: .whitespaces)
                if !trimmed.isEmpty {
                    current.append(LyricSyllable(
                        id: syl.id,
                        text: trimmed,
                        startTime: syl.startTime,
                        endTime: syl.endTime,
                        isPart: syl.isPart,
                        isBackground: syl.isBackground
                    ))
                }

                let shouldBreak = anyHasPart ? !syl.isPart : lineHasSpaces
                if shouldBreak && !current.isEmpty {
                    groups.append(LyricWordGroup(id: groups.count, syllables: current))
                    current = []
                }
            }
        }

        if !current.isEmpty {
            groups.append(LyricWordGroup(id: groups.count, syllables: current))
        }
        return groups
    }

    /// Matches am-lyrics.js `toMilliseconds`: integer values are ms, fractional values are seconds.
    private static func toSeconds(_ raw: Any?, fallback: Double) -> Double {
        let num: Double
        if let d = raw as? Double {
            num = d
        } else if let i = raw as? Int {
            num = Double(i)
        } else if let s = raw as? String, let parsed = Double(s) {
            num = parsed
        } else {
            return fallback
        }
        guard num.isFinite && !num.isNaN else { return fallback }
        if num.rounded() == num {
            return max(0, num / 1000.0)
        }
        return max(0, num)
    }
}
