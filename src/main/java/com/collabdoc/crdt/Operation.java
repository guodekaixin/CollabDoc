package com.collabdoc.crdt;

import java.util.Objects;

/**
 * A character-level RGA operation.
 *
 * <p>For {@link OpType#INSERT}, {@code targetId} identifies the newly inserted
 * character, {@code refId} is the character it was inserted after (may be
 * {@code null} for the beginning of the document), and {@code value} is its
 * content. For {@link OpType#DELETE}, {@code targetId} is the character to
 * tombstone; {@code refId} and {@code value} are unused.</p>
 */
public record Operation(OpType type, CharId targetId, CharId refId, char value) {

    public Operation {
        Objects.requireNonNull(type, "type");
        Objects.requireNonNull(targetId, "targetId");
    }

    public static Operation insert(CharId targetId, CharId refId, char value) {
        return new Operation(OpType.INSERT, targetId, refId, value);
    }

    public static Operation delete(CharId targetId) {
        return new Operation(OpType.DELETE, targetId, null, '\0');
    }
}
