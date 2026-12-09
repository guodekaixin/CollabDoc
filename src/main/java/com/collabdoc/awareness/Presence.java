package com.collabdoc.awareness;

import java.util.Objects;

/**
 * One collaborator's ephemeral presence in a document.
 *
 * <p>Instances are immutable; {@link AwarenessService} replaces the entry on
 * every update.  {@code sessionId} is internal bookkeeping used for stable
 * ordering and is never serialized — use {@link AwarenessUser} for the wire
 * representation.</p>
 *
 * <p>Nothing here is persisted: presence lives only in memory for the life of
 * the room.</p>
 */
public record Presence(String username,
                       String sessionId,
                       Cursor cursor,
                       Cursor selectionEnd,
                       long lastActive) {

    public Presence {
        Objects.requireNonNull(username, "username");
        Objects.requireNonNull(sessionId, "sessionId");
    }

    /**
     * @return a copy with refreshed cursor fields and wall-clock activity time
     */
    public Presence updated(Cursor cursor, Cursor selectionEnd, long at) {
        return new Presence(username, sessionId, cursor, selectionEnd, at);
    }

    /**
     * @return {@code true} when this update carries no cursor information and
     *         therefore only refreshes activity (a heartbeat)
     */
    public static boolean isHeartbeat(Cursor cursor, Cursor selectionEnd) {
        return cursor == null && selectionEnd == null;
    }
}
