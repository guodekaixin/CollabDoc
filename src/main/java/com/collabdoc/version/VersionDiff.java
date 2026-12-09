package com.collabdoc.version;

import java.util.List;

/**
 * Line-level diff between two versions.
 *
 * <p>{@code from} is the numeric source version.  {@code to} is the numeric
 * target version rendered as a string, or the literal {@code "current"} when
 * the caller asked to compare against the live replayed content.</p>
 *
 * <p><strong>{@code additions} and {@code deletions} are changed LINE
 * counts</strong>, not character counts: they are the number of {@code "add"}
 * and {@code "remove"} entries in {@code lines} respectively.  Per-line text is
 * available in {@code lines} for callers that need characters.</p>
 */
public record VersionDiff(
        int from,
        String to,
        int additions,
        int deletions,
        List<DiffLine> lines) {
}
