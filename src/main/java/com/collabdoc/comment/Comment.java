package com.collabdoc.comment;

import java.time.Instant;
import java.util.Objects;

/**
 * A comment stored on a document.
 *
 * <p>The anchor is the RGA character the comment is attached to: the
 * {@code (lamport, siteId)} pair that identifies that character in every
 * replica.  The pair is not a foreign key because characters live in the
 * replayed operation log, not in their own table.</p>
 *
 * <p>{@code orphaned} is derived at read time from the document replica: it is
 * {@code true} when the anchor character has been deleted (tombstoned) or
 * never existed.  It is never persisted.</p>
 *
 * @param parentId id of the comment this one replies to, or {@code null} for a
 *        top-level comment
 * @param orphaned whether the anchor character is no longer visible
 */
public record Comment(
        long id,
        String docId,
        String author,
        String content,
        long anchorLamport,
        String anchorSiteId,
        Long parentId,
        boolean resolved,
        Instant createdAt,
        boolean orphaned) {

    public Comment {
        Objects.requireNonNull(docId, "docId");
        Objects.requireNonNull(author, "author");
        Objects.requireNonNull(content, "content");
        Objects.requireNonNull(anchorSiteId, "anchorSiteId");
    }

    /**
     * @return a copy of this comment with the derived {@code orphaned} flag set
     */
    public Comment withOrphaned(boolean orphaned) {
        return new Comment(id, docId, author, content, anchorLamport, anchorSiteId,
                parentId, resolved, createdAt, orphaned);
    }
}
