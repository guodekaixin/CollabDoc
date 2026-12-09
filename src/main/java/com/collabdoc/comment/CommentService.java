package com.collabdoc.comment;

import com.collabdoc.crdt.CharId;
import com.collabdoc.crdt.RgaDocument;
import com.collabdoc.persistence.DocumentStore;
import java.util.List;
import org.springframework.stereotype.Service;

/**
 * Comment use cases: creating, listing, resolving and deleting comments, and
 * deriving whether each comment's anchor is still visible.
 *
 * <p>Authorization is enforced by the controller, which knows the caller's
 * {@code DocRole}; this service only enforces comment-specific invariants
 * (existing reply target) and the anchor/tombstone rule.</p>
 */
@Service
public class CommentService {

    private final CommentRepository repository;
    private final DocumentStore documentStore;

    public CommentService(CommentRepository repository, DocumentStore documentStore) {
        this.repository = repository;
        this.documentStore = documentStore;
    }

    /**
     * Creates a comment anchored at a character.
     *
     * @throws CommentValidationException when {@code parentId} does not name an
     *         existing comment on the same document
     */
    public Comment create(String docId, String author, String content,
                          long anchorLamport, String anchorSiteId, Long parentId) {
        if (parentId != null && repository.findById(docId, parentId).isEmpty()) {
            throw new CommentValidationException(
                    "parentId " + parentId + " does not name a comment on this document");
        }
        Comment stored = repository.insert(
                docId, author, content, anchorLamport, anchorSiteId, parentId);
        return withOrphaned(stored, documentStore.restore(docId));
    }

    /**
     * Lists comments newest first and decorates each with its current
     * {@code orphaned} flag.
     *
     * @param resolved {@code TRUE}/{@code FALSE} to filter, or {@code null} for
     *        all comments
     */
    public List<Comment> list(String docId, Boolean resolved) {
        RgaDocument document = documentStore.restore(docId);
        return repository.find(docId, resolved).stream()
                .map(comment -> withOrphaned(comment, document))
                .toList();
    }

    /**
     * Sets or toggles the resolved flag.
     *
     * @param resolved {@code null} to toggle the current value, otherwise the
     *        explicit value to store
     * @throws CommentNotFoundException when the comment does not exist
     */
    public Comment resolve(String docId, long id, Boolean resolved) {
        Comment existing = get(docId, id);
        boolean target = (resolved == null) ? !existing.resolved() : resolved;
        if (!repository.updateResolved(docId, id, target)) {
            throw new CommentNotFoundException("comment " + id + " no longer exists");
        }
        Comment updated = get(docId, id);
        return withOrphaned(updated, documentStore.restore(docId));
    }

    /**
     * Deletes a comment and every reply below it.
     *
     * @throws CommentNotFoundException when the comment does not exist
     */
    public void delete(String docId, long id) {
        get(docId, id);
        repository.deleteWithReplies(docId, id);
    }

    /**
     * @throws CommentNotFoundException when the comment does not exist on the
     *         document
     */
    public Comment get(String docId, long id) {
        return repository.findById(docId, id)
                .orElseThrow(() -> new CommentNotFoundException(
                        "comment " + id + " does not exist on document " + docId));
    }

    /**
     * Computes the orphan flag from a fresh server replica.  The check is
     * read-only: {@link RgaDocument#isVisible(CharId)} neither inserts nor
     * tombstones anything.
     */
    private static Comment withOrphaned(Comment comment, RgaDocument document) {
        boolean visible = document.isVisible(
                new CharId(comment.anchorLamport(), comment.anchorSiteId()));
        return comment.withOrphaned(!visible);
    }
}
