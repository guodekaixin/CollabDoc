package com.collabdoc.version;

import java.time.Instant;

/**
 * One stored document version as read from {@code doc_version}.
 *
 * <p>{@code content} is the visible text exactly as the replayed document
 * produced it when the version was saved; {@code opCount} is the size of
 * {@code op_log} at that moment.  Restore uses both to reconstruct the target
 * text and to decide which characters have to be added or tombstoned.</p>
 */
public record DocumentVersion(
        long id,
        String docId,
        int versionNo,
        String content,
        int opCount,
        String createdBy,
        String label,
        Instant createdAt) {
}
