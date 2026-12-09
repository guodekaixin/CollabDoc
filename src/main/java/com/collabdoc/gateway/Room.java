package com.collabdoc.gateway;

import com.collabdoc.crdt.Operation;
import com.collabdoc.crdt.RgaDocument;
import com.collabdoc.metrics.CollabMetrics;
import java.io.IOException;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

/**
 * One collaborative document: the sessions currently editing it and the
 * authoritative {@link RgaDocument} replica owned by the server.
 *
 * <p>Sessions are kept in a concurrent set; the document itself is not
 * thread-safe, so every access to it is guarded by the document's monitor.</p>
 */
public final class Room {

    private static final Logger log = LoggerFactory.getLogger(Room.class);

    private final String docId;
    private final RgaDocument document;
    private final CollabMetrics metrics;
    private final Set<WebSocketSession> sessions = ConcurrentHashMap.newKeySet();

    Room(String docId) {
        this(docId, new RgaDocument("SERVER"), CollabMetrics.noop());
    }

    Room(String docId, CollabMetrics metrics) {
        this(docId, new RgaDocument("SERVER"), metrics);
    }

    /**
     * Creates a room around an already restored replica.  Used when durable
     * history exists for the document.
     */
    Room(String docId, RgaDocument document) {
        this(docId, document, CollabMetrics.noop());
    }

    Room(String docId, RgaDocument document, CollabMetrics metrics) {
        this.docId = Objects.requireNonNull(docId, "docId");
        this.document = Objects.requireNonNull(document, "document");
        this.metrics = Objects.requireNonNull(metrics, "metrics");
    }

    public String docId() {
        return docId;
    }

    RgaDocument document() {
        return document;
    }

    void addSession(WebSocketSession session) {
        sessions.add(Objects.requireNonNull(session, "session"));
    }

    void removeSession(WebSocketSession session) {
        sessions.remove(session);
    }

    public boolean isEmpty() {
        return sessions.isEmpty();
    }

    int sessionCount() {
        return sessions.size();
    }

    Set<WebSocketSession> sessions() {
        return Set.copyOf(sessions);
    }

    /**
     * Merges an operation into the server replica in a thread-safe way.
     */
    void apply(Operation operation) {
        Objects.requireNonNull(operation, "operation");
        long startedAt = System.nanoTime();
        try {
            synchronized (document) {
                document.applyRemote(operation);
            }
        } finally {
            metrics.recordMerge(System.nanoTime() - startedAt);
        }
    }

    String content() {
        synchronized (document) {
            return document.content();
        }
    }

    long lamportClock() {
        synchronized (document) {
            return document.lamportClock();
        }
    }

    /**
     * Sends {@code payload} to every session in this room except {@code sender}.
     *
     * <p>A failing session does not prevent delivery to the remaining members;
     * the failure is logged and the session will be removed when its close
     * event arrives.</p>
     */
    void broadcast(String payload, WebSocketSession sender) {
        TextMessage message = new TextMessage(payload);
        for (WebSocketSession session : sessions) {
            if (session.equals(sender) || !session.isOpen()) {
                continue;
            }
            try {
                synchronized (session) {
                    session.sendMessage(message);
                }
            } catch (IOException e) {
                log.warn("Failed to broadcast to session {} in room {}: {}",
                        session.getId(), docId, e.getMessage());
            }
        }
    }
}
