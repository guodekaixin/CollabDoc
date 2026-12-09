package com.collabdoc.awareness;

/**
 * Wire projection of one room member inside an {@code AWARENESS} or
 * {@code AWARENESS_SNAPSHOT} frame:
 * <pre>
 * {"username":"alice","cursor":{...}|null,"selectionEnd":{...}|null,"lastActive":123}
 * </pre>
 *
 * <p>Deliberately omits the internal session id.  Null cursors are emitted as
 * JSON {@code null} (the mapper does not suppress nulls), matching the
 * protocol.</p>
 */
public record AwarenessUser(String username,
                            Cursor cursor,
                            Cursor selectionEnd,
                            long lastActive) {

    public static AwarenessUser from(Presence presence) {
        return new AwarenessUser(presence.username(), presence.cursor(),
                presence.selectionEnd(), presence.lastActive());
    }
}
