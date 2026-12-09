package com.collabdoc.awareness;

import com.collabdoc.crdt.CharId;
import java.util.Objects;

/**
 * A collaborator's cursor (or selection endpoint) on the wire.
 *
 * <p>The JSON representation is exactly the same as
 * {@link CharId}: {@code {"lamport":N,"siteId":"S"}}.  This record exists so
 * the awareness package has an explicit, small model without inventing a
 * different wire shape; {@link #toCharId()} / {@link #of(CharId)} convert to
 * and from the CRDT identity used everywhere else.</p>
 */
public record Cursor(long lamport, String siteId) {

    public Cursor {
        Objects.requireNonNull(siteId, "siteId");
    }

    public static Cursor of(CharId id) {
        Objects.requireNonNull(id, "id");
        return new Cursor(id.lamport(), id.siteId());
    }

    public CharId toCharId() {
        return new CharId(lamport, siteId);
    }
}
