package com.collabdoc.awareness;

import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.WebSocketSession;

/**
 * In-memory, room-scoped awareness state: who is connected to a document and
 * where their cursor is.
 *
 * <p>State is kept per document as {@code docId -> (sessionId -> Presence)}.
 * All maps are {@link ConcurrentHashMap}s because WebSocket frames for the
 * same room may be dispatched on different container threads.  Nothing is
 * written to MySQL/H2 and this service owns no schema.</p>
 *
 * <h2>Throttling</h2>
 * Cursor movement is high frequency, so UPDATE-driven broadcasts are rate
 * limited per document (default {@value #DEFAULT_MIN_BROADCAST_INTERVAL_MILLIS}
 * ms).  The decision lives <em>in this service</em>: {@link #update} always
 * mutates state and returns whether the caller should broadcast.  This keeps
 * the throttle atomic with the state write and lets {@link #snapshot} reflect
 * every update even when a broadcast is skipped.  JOIN and LEAVE never consult
 * the throttle, so presence membership stays immediately correct.
 */
@Component
public class AwarenessService {

    /** Minimum spacing between UPDATE-driven broadcasts for one document. */
    public static final long DEFAULT_MIN_BROADCAST_INTERVAL_MILLIS = 100L;

    /**
     * Mirrors {@code DocIdHandshakeInterceptor.USERNAME_ATTRIBUTE}; that
     * constant is package-private in the gateway package, so the value is
     * duplicated here rather than widening another class's API.
     */
    static final String USERNAME_ATTRIBUTE = "username";

    private final ConcurrentHashMap<String, ConcurrentHashMap<String, Presence>> presences =
            new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, Long> lastUpdateBroadcastAt =
            new ConcurrentHashMap<>();
    private final long minBroadcastIntervalMillis;

    public AwarenessService() {
        this(DEFAULT_MIN_BROADCAST_INTERVAL_MILLIS);
    }

    /** Visible for tests/embedded use so the interval can be pinned. */
    public AwarenessService(long minBroadcastIntervalMillis) {
        if (minBroadcastIntervalMillis < 0) {
            throw new IllegalArgumentException("minBroadcastIntervalMillis must be >= 0");
        }
        this.minBroadcastIntervalMillis = minBroadcastIntervalMillis;
    }

    /**
     * Registers {@code session} in the document's presence list with an empty
     * cursor.  The username comes from the handshake attribute, falling back to
     * a stable label derived from the session id for sessions created without
     * the interceptor (unit tests, embedded use).
     */
    public Presence join(String docId, WebSocketSession session) {
        Objects.requireNonNull(session, "session");
        return join(docId, session.getId(), usernameOf(session));
    }

    public Presence join(String docId, String sessionId, String username) {
        Objects.requireNonNull(docId, "docId");
        Objects.requireNonNull(sessionId, "sessionId");
        Objects.requireNonNull(username, "username");
        Presence presence = new Presence(username, sessionId, null, null,
                System.currentTimeMillis());
        presences.computeIfAbsent(docId, key -> new ConcurrentHashMap<>())
                .put(sessionId, presence);
        return presence;
    }

    /**
     * Applies a cursor update to a registered session.
     *
     * <p>State is always updated, including for heartbeats (both cursor fields
     * null), which only refresh {@code lastActive}.  A heartbeat never
     * broadcasts because no visible field changed.</p>
     *
     * @return {@code true} when the caller should broadcast an {@code AWARENESS}
     *         frame to the other room members; {@code false} when the update was
     *         throttled, was a heartbeat, or the session is not registered
     */
    public boolean update(String docId, WebSocketSession session,
                          Cursor cursor, Cursor selectionEnd) {
        Objects.requireNonNull(session, "session");
        return update(docId, session.getId(), cursor, selectionEnd);
    }

    public boolean update(String docId, String sessionId,
                          Cursor cursor, Cursor selectionEnd) {
        Objects.requireNonNull(docId, "docId");
        Objects.requireNonNull(sessionId, "sessionId");
        ConcurrentHashMap<String, Presence> room = presences.get(docId);
        if (room == null) {
            return false;
        }
        long now = System.currentTimeMillis();
        Presence updated = room.computeIfPresent(sessionId,
                (id, current) -> current.updated(cursor, selectionEnd, now));
        if (updated == null) {
            return false;
        }
        if (Presence.isHeartbeat(cursor, selectionEnd)) {
            return false;
        }
        return allowUpdateBroadcast(docId, now);
    }

    /**
     * Atomically records the broadcast time when the interval has elapsed.
     * Using {@code compute} means two threads racing on the same document
     * cannot both win the same window.
     */
    private boolean allowUpdateBroadcast(String docId, long now) {
        AtomicBoolean allowed = new AtomicBoolean(false);
        lastUpdateBroadcastAt.compute(docId, (key, previous) -> {
            if (previous == null || now - previous >= minBroadcastIntervalMillis) {
                allowed.set(true);
                return now;
            }
            return previous;
        });
        return allowed.get();
    }

    public void leave(String docId, WebSocketSession session) {
        Objects.requireNonNull(session, "session");
        leave(docId, session.getId());
    }

    /**
     * Removes the session's presence.  The per-document map (and its throttle
     * timestamp) is dropped once the last member leaves so empty rooms do not
     * leak.
     */
    public void leave(String docId, String sessionId) {
        if (docId == null || sessionId == null) {
            return;
        }
        presences.computeIfPresent(docId, (key, room) -> {
            room.remove(sessionId);
            return room.isEmpty() ? null : room;
        });
        if (!presences.containsKey(docId)) {
            lastUpdateBroadcastAt.remove(docId);
        }
    }

    /**
     * Returns the full, deterministically ordered user list for a document.
     *
     * <p>Ordering is by username then session id so snapshots and broadcasts
     * are stable across calls, which keeps tests (and clients that render a
     * participant list) deterministic.</p>
     */
    public List<AwarenessUser> snapshot(String docId) {
        Map<String, Presence> room = presences.get(docId);
        if (room == null) {
            return List.of();
        }
        return room.values().stream()
                .sorted(Comparator.comparing(Presence::username)
                        .thenComparing(Presence::sessionId))
                .map(AwarenessUser::from)
                .toList();
    }

    /**
     * @return the wire label for a session: the handshake username when present,
     *         otherwise {@code session-<id>}
     */
    static String usernameOf(WebSocketSession session) {
        Map<String, Object> attributes = session.getAttributes();
        Object value = (attributes == null) ? null : attributes.get(USERNAME_ATTRIBUTE);
        if (value instanceof String username && !username.isBlank()) {
            return username;
        }
        return "session-" + session.getId();
    }
}
