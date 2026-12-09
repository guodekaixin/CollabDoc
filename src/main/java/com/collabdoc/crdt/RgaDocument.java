package com.collabdoc.crdt;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * A single in-memory RGA (Replicated Growable Array) replica.
 *
 * <p>The document keeps every character ever inserted in a causally ordered
 * sequence. Deletions only mark a character as a tombstone, so tombstones stay
 * available as insertion anchors and all replicas can keep using the same
 * identifiers.</p>
 *
 * <p>This class is deliberately transport-agnostic: callers feed operations to
 * {@link #applyRemote(Operation)}. Delivery may be out of order and duplicated;
 * operations whose reference or target has not arrived yet are buffered until
 * they can be applied.</p>
 *
 * <p>Instances are not thread-safe.</p>
 */
public final class RgaDocument {

    private final String siteId;
    private final List<CharNode> sequence = new ArrayList<>();
    private final Map<CharId, CharNode> nodesById = new HashMap<>();
    private final List<Operation> pending = new ArrayList<>();
    private long lamportClock;

    public RgaDocument(String siteId) {
        this.siteId = Objects.requireNonNull(siteId, "siteId");
    }

    public String siteId() {
        return siteId;
    }

    public long lamportClock() {
        return lamportClock;
    }

    /**
     * Inserts a locally generated character after {@code refId}.
     *
     * @param value the character to insert
     * @param refId the preceding character, or {@code null} to insert at the
     *              beginning of the document
     * @return the identifier assigned to the new character
     */
    public CharId localInsert(char value, CharId refId) {
        if (refId != null && !nodesById.containsKey(refId)) {
            throw new IllegalArgumentException("Unknown reference character: " + refId);
        }
        if (refId != null) {
            lamportClock = Math.max(lamportClock, refId.lamport());
        }
        CharId id = new CharId(++lamportClock, siteId);
        insertNode(id, value, refId);
        applyPending();
        return id;
    }

    /**
     * Marks a locally known character as deleted without physically removing it.
     */
    public void localDelete(CharId targetId) {
        CharNode node = nodesById.get(Objects.requireNonNull(targetId, "targetId"));
        if (node == null) {
            throw new IllegalArgumentException("Unknown character: " + targetId);
        }
        node.tombstone = true;
    }

    /**
     * Merges an operation received from another replica.
     *
     * <p>Operations that depend on a character which has not been seen yet are
     * queued and retried after each successful insertion, so the final state
     * does not depend on delivery order.</p>
     */
    public void applyRemote(Operation op) {
        Objects.requireNonNull(op, "op");
        observe(op);
        if (tryApply(op)) {
            applyPending();
        } else {
            pending.add(op);
        }
    }

    /**
     * Returns all non-tombstoned characters in document order.
     */
    public String content() {
        StringBuilder result = new StringBuilder(sequence.size());
        for (CharNode node : sequence) {
            if (!node.tombstone) {
                result.append(node.value);
            }
        }
        return result.toString();
    }

    /**
     * Returns the non-tombstoned characters in document order as
     * {@code (CharId, char)} pairs.
     *
     * <p>This is a read-only view: it never inserts, deletes, tombstones or
     * buffers anything.  Version restore uses it to align the current visible
     * text with a stored version's text without disturbing the replica.</p>
     *
     * @return an immutable list of the visible characters, in document order
     */
    public List<VisibleChar> visibleSequence() {
        List<VisibleChar> visible = new ArrayList<>();
        for (CharNode node : sequence) {
            if (!node.tombstone) {
                visible.add(new VisibleChar(node.id, node.value));
            }
        }
        return List.copyOf(visible);
    }

    /**
     * One visible character: its stable RGA identifier and its value.
     */
    public record VisibleChar(CharId id, char value) {
    }

    /**
     * Returns the number of characters that are currently visible.
     */
    public int visibleChars() {
        int count = 0;
        for (CharNode node : sequence) {
            if (!node.tombstone) {
                count++;
            }
        }
        return count;
    }

    /**
     * Reports whether {@code id} names a character that exists in this replica
     * and has not been tombstoned.
     *
     * <p>This is a read-only query: it never inserts, deletes or buffers
     * anything, so it is safe to use for derived metadata such as whether a
     * comment anchor is still present in the visible document.</p>
     *
     * @return {@code true} only when the character exists and is visible;
     *         {@code false} for an unknown id, a tombstone, or {@code null}
     */
    public boolean isVisible(CharId id) {
        if (id == null) {
            return false;
        }
        CharNode node = nodesById.get(id);
        return node != null && !node.tombstone;
    }

    /**
     * Returns the number of stored characters, including tombstones.
     * Useful for diagnostics and tests.
     */
    public int totalChars() {
        return sequence.size();
    }

    /**
     * Returns the number of received operations still waiting for a missing
     * reference or target.
     */
    public int pendingOperationCount() {
        return pending.size();
    }

    private void observe(Operation op) {
        lamportClock = Math.max(lamportClock, op.targetId().lamport());
        if (op.refId() != null) {
            lamportClock = Math.max(lamportClock, op.refId().lamport());
        }
    }

    private boolean tryApply(Operation op) {
        return switch (op.type()) {
            case INSERT -> tryApplyInsert(op);
            case DELETE -> tryApplyDelete(op);
        };
    }

    private boolean tryApplyInsert(Operation op) {
        // Idempotency: the same INSERT delivered twice changes nothing.
        if (nodesById.containsKey(op.targetId())) {
            return true;
        }
        if (op.refId() != null && !nodesById.containsKey(op.refId())) {
            return false;
        }
        insertNode(op.targetId(), op.value(), op.refId());
        return true;
    }

    private boolean tryApplyDelete(Operation op) {
        CharNode node = nodesById.get(op.targetId());
        if (node == null) {
            return false;
        }
        node.tombstone = true;
        return true;
    }

    private void applyPending() {
        boolean progress = true;
        while (progress) {
            progress = false;
            Iterator<Operation> iterator = pending.iterator();
            while (iterator.hasNext()) {
                if (tryApply(iterator.next())) {
                    iterator.remove();
                    progress = true;
                }
            }
        }
    }

    private void insertNode(CharId id, char value, CharId refId) {
        CharNode node = new CharNode(id, value, refId);
        sequence.add(insertionIndex(refId, id), node);
        nodesById.put(id, node);
    }

    /**
     * RGA positioning rule: start immediately after the reference character
     * (or at index 0 for the document root) and skip characters whose
     * {@link CharId} is greater than the new one.
     *
     * <p>Characters sharing a reference are therefore kept in descending
     * {@code CharId} order. Skipping a sibling also skips its entire subtree,
     * because a child always has a greater Lamport timestamp than its parent;
     * the first character outside the reference's subtree has a smaller
     * identifier and stops the scan.</p>
     */
    private int insertionIndex(CharId refId, CharId newId) {
        int index = (refId == null) ? 0 : indexOf(refId) + 1;
        while (index < sequence.size()
                && sequence.get(index).id.compareTo(newId) > 0) {
            index++;
        }
        return index;
    }

    private int indexOf(CharId id) {
        for (int i = 0; i < sequence.size(); i++) {
            if (sequence.get(i).id.equals(id)) {
                return i;
            }
        }
        throw new IllegalStateException("Character missing from sequence: " + id);
    }

    private static final class CharNode {
        private final CharId id;
        private final char value;
        private final CharId refId;
        private boolean tombstone;

        private CharNode(CharId id, char value, CharId refId) {
            this.id = id;
            this.value = value;
            this.refId = refId;
        }
    }
}
