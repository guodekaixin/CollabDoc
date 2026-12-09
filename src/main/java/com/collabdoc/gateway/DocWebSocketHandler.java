package com.collabdoc.gateway;

import com.collabdoc.auth.DocRole;
import com.collabdoc.crdt.Operation;
import com.collabdoc.crdt.VectorClock;
import com.collabdoc.metrics.CollabMetrics;
import com.collabdoc.persistence.DocumentStore;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.URI;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;

/**
 * WebSocket endpoint for collaborative editing.
 *
 * <p>Every incoming text frame is expected to be an {@link Operation} encoded
 * as JSON. The operation is merged into the room's server replica, appended to
 * durable storage and then forwarded verbatim to the other sessions in the
 * same room.</p>
 *
 * <p>A client may announce the last Lamport timestamp it has observed either
 * through the handshake query string ({@code ?lastLamport=N}) or through an
 * initial {@code {"type":"HANDSHAKE","lastLamport":N}} message.  Missing
 * operations are then sent back one by one as {@code SYNC} frames.</p>
 */
@Component
public class DocWebSocketHandler extends TextWebSocketHandler {

    private static final Logger log = LoggerFactory.getLogger(DocWebSocketHandler.class);

    private final RoomManager roomManager;
    private final DocumentStore documentStore;
    private final CollabMetrics metrics;
    private final ObjectMapper objectMapper;

    @Autowired
    public DocWebSocketHandler(RoomManager roomManager,
                               DocumentStore documentStore,
                               CollabMetrics metrics) {
        this.roomManager = roomManager;
        this.documentStore = documentStore;
        this.metrics = metrics;
        this.objectMapper = createObjectMapper();
    }

    /**
     * Kept for callers that do not need durable storage (unit tests, embedded
     * uses).  With no store, no operations are persisted and no SYNC history
     * is sent.
     */
    public DocWebSocketHandler(RoomManager roomManager, DocumentStore documentStore) {
        this(roomManager, documentStore, CollabMetrics.noop());
    }

    public DocWebSocketHandler(RoomManager roomManager) {
        this(roomManager, null, CollabMetrics.noop());
    }

    /**
     * Mapper used for the wire format. Jackson supports records out of the box;
     * unknown properties and nulls for primitive fields are tolerated so that
     * clients may omit {@code refId}/{@code value} for DELETE operations.
     */
    static ObjectMapper createObjectMapper() {
        return new ObjectMapper()
                .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)
                .configure(DeserializationFeature.FAIL_ON_NULL_FOR_PRIMITIVES, false);
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) throws Exception {
        String docId = resolveDocId(session);
        if (docId == null) {
            log.warn("Closing WebSocket session {} without a docId", session.getId());
            session.close(CloseStatus.BAD_DATA);
            return;
        }
        Room room = roomManager.join(docId, session);
        session.sendMessage(new TextMessage(welcomeMessage(docId)));
        VectorClock vector = resolveVector(session);
        if (vector != null) {
            sendSync(session, docId, vector);
        } else {
            // Legacy clients only send the single Lamport high-water mark.
            sendSync(session, docId, resolveLastLamport(session));
        }
        log.info("Session {} joined room {} ({} member(s))",
                session.getId(), docId, room.sessionCount());
    }

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) throws Exception {
        String docId = resolveDocId(session);
        Room room = (docId == null) ? null : roomManager.room(docId);
        if (room == null) {
            sendError(session, "No active room for this session");
            return;
        }

        JsonNode root;
        try {
            root = objectMapper.readTree(message.getPayload());
        } catch (JsonProcessingException e) {
            log.debug("Rejected malformed operation from {}: {}", session.getId(), e.getMessage());
            sendError(session, "Malformed operation: " + e.getOriginalMessage());
            return;
        }
        if (root == null || !root.isObject()) {
            sendError(session, "Malformed operation: expected a JSON object");
            return;
        }
        String messageType = root.path("type").asText();
        if ("HANDSHAKE".equals(messageType)) {
            VectorClock vector = parseVector(root.get("vector"));
            if (vector != null) {
                sendSync(session, docId, vector);
            } else {
                sendSync(session, docId, Math.max(0L, root.path("lastLamport").asLong(0L)));
            }
            return;
        }

        // HANDSHAKE and SYNC are read-only protocol messages.  Everything
        // else mutates the document and requires write access.
        if (!"SYNC".equals(messageType) && resolveRole(session) == DocRole.VIEWER) {
            sendError(session, "VIEWER cannot edit this document");
            return;
        }

        Operation operation;
        try {
            operation = objectMapper.treeToValue(root, Operation.class);
        } catch (JsonProcessingException e) {
            log.debug("Rejected malformed operation from {}: {}", session.getId(), e.getMessage());
            sendError(session, "Malformed operation: " + e.getOriginalMessage());
            return;
        }

        room.apply(operation);
        metrics.recordOperation();
        persist(docId, operation);
        room.broadcast(message.getPayload(), session);
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        String docId = resolveDocId(session);
        if (docId != null) {
            roomManager.leave(docId, session);
        }
    }

    @Override
    public void handleTransportError(WebSocketSession session, Throwable exception) throws Exception {
        log.warn("Transport error on session {}: {}", session.getId(), exception.getMessage());
        if (session.isOpen()) {
            session.close(CloseStatus.SERVER_ERROR);
        }
    }

    /**
     * Durably appends the operation.  Storage failures are logged but do not
     * tear down the live session; the in-memory room stays authoritative.
     */
    private void persist(String docId, Operation operation) {
        if (documentStore == null) {
            return;
        }
        try {
            documentStore.onOperation(docId, operation);
        } catch (RuntimeException e) {
            log.error("Failed to persist operation for document {}: {}", docId, e.getMessage(), e);
        }
    }

    /**
     * Sends every operation newer than {@code lastLamport} to the client as a
     * {@code SYNC} frame.  A storage failure leaves the connection usable.
     */
    private void sendSync(WebSocketSession session, String docId, long lastLamport)
            throws IOException {
        if (documentStore == null) {
            return;
        }
        List<Operation> missing;
        try {
            missing = documentStore.findAfter(docId, lastLamport);
        } catch (RuntimeException e) {
            log.warn("Could not load missed operations for document {}: {}", docId, e.getMessage());
            return;
        }
        for (Operation operation : missing) {
            session.sendMessage(new TextMessage(syncMessage(operation)));
        }
    }

    /**
     * Sends every operation the client's version vector has not observed.
     * Unlike {@link #sendSync(WebSocketSession, String, long)}, this recovers
     * operations from other sites that were created during a partition with
     * Lamport timestamps below the client's previous global high-water mark.
     */
    private void sendSync(WebSocketSession session, String docId, VectorClock seen)
            throws IOException {
        if (documentStore == null) {
            return;
        }
        List<Operation> missing;
        try {
            missing = documentStore.findAfterVector(docId, seen);
        } catch (RuntimeException e) {
            log.warn("Could not load missed operations for document {}: {}", docId, e.getMessage());
            return;
        }
        for (Operation operation : missing) {
            session.sendMessage(new TextMessage(syncMessage(operation)));
        }
    }

    private String syncMessage(Operation operation) throws JsonProcessingException {
        Map<String, Object> sync = new LinkedHashMap<>();
        sync.put("type", "SYNC");
        sync.put("operation", operation);
        return objectMapper.writeValueAsString(sync);
    }

    /**
     * Returns the client's announced version vector, or {@code null} when the
     * client only supplied the legacy {@code lastLamport} parameter.
     */
    private VectorClock resolveVector(WebSocketSession session) {
        Map<String, Object> attributes = session.getAttributes();
        Object attributed = (attributes == null)
                ? null
                : attributes.get(DocIdHandshakeInterceptor.VECTOR_ATTRIBUTE);
        if (attributed instanceof VectorClock vector) {
            return vector;
        }
        if (attributed instanceof String text) {
            try {
                return VectorClock.parse(text);
            } catch (IllegalArgumentException ignored) {
                // Fall through to the URI query.
            }
        }
        URI uri = session.getUri();
        if (uri != null) {
            return DocIdHandshakeInterceptor.parseVector(uri.getQuery());
        }
        return null;
    }

    /**
     * Accepts both wire shapes for a HANDSHAKE vector:
     * {@code "vector":"A:5,C:4"} and {@code "vector":{"A":5,"C":4}}.
     */
    private VectorClock parseVector(JsonNode node) {
        if (node == null || node.isNull()) {
            return null;
        }
        try {
            if (node.isTextual()) {
                return VectorClock.parse(node.asText());
            }
            if (node.isObject()) {
                VectorClock vector = new VectorClock();
                node.fields().forEachRemaining(entry -> {
                    JsonNode value = entry.getValue();
                    if (value != null && value.isNumber()) {
                        vector.observe(entry.getKey(), Math.max(0L, value.asLong()));
                    }
                });
                return vector;
            }
        } catch (IllegalArgumentException e) {
            log.debug("Ignoring malformed vector in HANDSHAKE: {}", e.getMessage());
        }
        return null;
    }

    private long resolveLastLamport(WebSocketSession session) {
        Map<String, Object> attributes = session.getAttributes();
        Object attributed = (attributes == null)
                ? null
                : attributes.get(DocIdHandshakeInterceptor.LAST_LAMPORT_ATTRIBUTE);
        if (attributed instanceof Number number) {
            return Math.max(0L, number.longValue());
        }
        if (attributed instanceof String text) {
            try {
                return Math.max(0L, Long.parseLong(text));
            } catch (NumberFormatException ignored) {
                // Fall through to the URI query.
            }
        }
        URI uri = session.getUri();
        if (uri != null) {
            Long parsed = DocIdHandshakeInterceptor.parseLastLamport(uri.getQuery());
            if (parsed != null) {
                return parsed;
            }
        }
        return 0L;
    }

    /**
     * Reads the role established during the handshake.  Sessions created
     * without the interceptor (embedded use, unit tests) have no role and are
     * not restricted here.
     */
    private DocRole resolveRole(WebSocketSession session) {
        Map<String, Object> attributes = session.getAttributes();
        Object attributed = (attributes == null)
                ? null
                : attributes.get(DocIdHandshakeInterceptor.ROLE_ATTRIBUTE);
        if (attributed instanceof DocRole role) {
            return role;
        }
        if (attributed instanceof String text) {
            try {
                return DocRole.valueOf(text);
            } catch (IllegalArgumentException ignored) {
                // Unknown value: treat as no role rather than granting writes.
            }
        }
        return null;
    }

    private String resolveDocId(WebSocketSession session) {
        Object attributed = session.getAttributes().get(DocIdHandshakeInterceptor.DOC_ID_ATTRIBUTE);
        if (attributed instanceof String docId && !docId.isBlank()) {
            return docId;
        }
        URI uri = session.getUri();
        return (uri == null) ? null : DocIdHandshakeInterceptor.extractDocId(uri.getPath());
    }

    private String welcomeMessage(String docId) throws JsonProcessingException {
        Map<String, Object> welcome = new LinkedHashMap<>();
        welcome.put("type", "WELCOME");
        welcome.put("docId", docId);
        welcome.put("siteId", "SERVER");
        return objectMapper.writeValueAsString(welcome);
    }

    private void sendError(WebSocketSession session, String reason) {
        Map<String, Object> error = new LinkedHashMap<>();
        error.put("type", "ERROR");
        error.put("message", reason);
        try {
            session.sendMessage(new TextMessage(objectMapper.writeValueAsString(error)));
        } catch (IOException e) {
            log.warn("Failed to send error to session {}: {}", session.getId(), e.getMessage());
        }
    }
}
