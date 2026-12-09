package com.collabdoc.version;

import java.time.Instant;

/**
 * The metadata returned when listing or creating versions.
 *
 * <p>The full stored text is deliberately omitted; {@code preview} carries at
 * most {@link VersionService#PREVIEW_LENGTH} characters so a version list stays
 * small while still being recognisable.</p>
 */
public record VersionSummary(
        int versionNo,
        int opCount,
        String createdBy,
        String label,
        Instant createdAt,
        String preview) {
}
