package com.collabdoc.gateway;

import com.collabdoc.auth.DocRole;
import com.collabdoc.awareness.AwarenessService;
import com.collabdoc.awareness.Cursor;
import com.collabdoc.crdt.Operation;
import com.collabdoc.crdt.VectorClock;
import com.collabdoc.metrics.CollabMetrics;
import com.collabdoc.persistence.DocumentStore;
import com.collabdoc.style.StyleOp;
import com.collabdoc.style.StyleService;
import com.collabdoc.style.StyleValidationException;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.URI;
import java.util.ArrayList;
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

    /** Mirrors StyleController.MAX_OPS_PER_REQUEST for the WS batch path. */
    private static final int MAX_STYLE_OPS_PER_FRAME = 500;

    private final RoomManager roomManager;
    private final DocumentStore documentStore;
    private final CollabMetrics metrics;
    private final AwarenessService awarenessService;
    private final StyleService styleService;
    private final ObjectMapper objectMapper;

    /**
     * Production wiring.  {@code styleService} is optional so that embedded and
     * unit-test callers keep using the shorter constructors; when it is absent
     * a {@code STYLE_SET} frame is answered with an ERROR instead of being
     * silently dropped.
     */
    @Autowired
    public DocWebSocketHandler(RoomManager roomManager,
                               DocumentStore documentStore,
                               CollabMetrics metrics,
                               AwarenessService awarenessService,
                               StyleService styleService) {
        this.roomManager = roomManager;
        this.documentStore = documentStore;
        this.metrics = metrics;
        this.awarenessService = awarenessService;
        this.styleService = styleService;
        this.objectMapper = createObjectMapper();
    }

    public DocWebSocketHandler(RoomManager roomManager,
                               DocumentStore documentStore,
                               CollabMetrics metrics,
                               AwarenessService awarenessService) {
        this(roomManager, documentStore, metrics, awarenessService, null);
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
     * Test/embedded constructor: each handler gets its own awareness state.
     * Production wiring uses the four-argument constructor so every handler
     * shares the singleton {@link AwarenessService}.
     */
    public DocWebSocketHandler(RoomManager roomManager,
                               DocumentStore documentStore,
                               CollabMetrics metrics) {
        this(roomManager, documentStore, metrics, new AwarenessService());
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

        // Presence: register the joiner before building the snapshot so it
        // includes itself, send it the snapshot right after WELCOME, then tell
        // everyone else about the new full member list.  JOINS are never
        // throttled.
        awarenessService.join(docId, session);
        session.sendMessage(new TextMessage(awarenessSnapshotMessage(docId)));
        room.broadcast(awarenessMessage(docId), session);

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

        // Dispatch awareness BEFORE the Operation path: it is an ephemeral
        // presence message, not a document mutation.
        if ("AWARENESS_UPDATE".equals(messageType)) {
            handleAwarenessUpdate(session, room, docId, root);
            return;
        }

        // Style writes go through the dedicated LWW table, not the RGA, so
        // they are dispatched before the Operation path.  The original frame
        // is forwarded verbatim on success; clients pull the authoritative
        // table with GET /api/docs/{docId}/styles.
        if ("STYLE_SET".equals(messageType)) {
            handleStyleSet(session, room, docId, root, message.getPayload());
            return;
        }

        // Batch form of STYLE_SET used by the toolbar.  One frame carries a
        // selection's worth of writes so a 500-character selection does not
        // become 500 frames.  Like STYLE_SET it bypasses the RGA path.
        if ("STYLE_BATCH".equals(messageType)) {
            handleStyleBatch(session, room, docId, root, message.getPayload());
            return;
        }

        // HANDSHAKE, SYNC and AWARENESS_UPDATE are read-only protocol
        // messages; a VIEWER (or anyone else) may send them.  Everything else
        // mutates the document and requires write access.
        if (!"SYNC".equals(messageType)
                && !"AWARENESS_UPDATE".equals(messageType)
                && resolveRole(session) == DocRole.VIEWER) {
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
        if (docId == null) {
            return;
        }
        // Capture the room before dropping the session so the remaining
        // members can be told about the departure.  LEAVES are never
        // throttled.
        Room room = roomManager.room(docId);
        awarenessService.leave(docId, session);
        roomManager.leave(docId, session);
        if (room != null) {
            try {
                room.broadcast(awarenessMessage(docId), session);
            } catch (JsonProcessingException e) {
                log.warn("Could not encode awareness update for document {}: {}",
                        docId, e.getMessage());
            }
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

    /**
     * Applies one {@code AWARENESS_UPDATE} frame.
     *
     * <p>Parsing completes before any state is written, so a malformed frame
     * results in an {@code ERROR} response while the connection and the stored
     * presence stay intact.  The service decides whether the update should be
     * broadcast (per-document throttle); heartbeats never broadcast.</p>
     */
    private void handleAwarenessUpdate(WebSocketSession session, Room room,
                                       String docId, JsonNode root) {
        Cursor cursor;
        Cursor selectionEnd;
        try {
            cursor = parseCursor(root.get("cursor"), "cursor");
            selectionEnd = parseCursor(root.get("selectionEnd"), "selectionEnd");
        } catch (IllegalArgumentException e) {
            sendError(session, "Malformed AWARENESS_UPDATE: " + e.getMessage());
            return;
        }

        if (!awarenessService.update(docId, session, cursor, selectionEnd)) {
            return;
        }
        try {
            room.broadcast(awarenessMessage(docId), session);
        } catch (JsonProcessingException e) {
            log.warn("Could not encode awareness update for document {}: {}",
                    docId, e.getMessage());
        }
    }

    /**
     * Applies one {@code STYLE_SET} frame.
     *
     * <p>The frame is the JSON form of a {@link StyleOp} plus its {@code type}
     * discriminator.  The document id always comes from the session, never
     * from the frame, so a client cannot write styles into another document.
     * A VIEWER, a missing style service, malformed JSON or a rejected value is
     * answered with an {@code ERROR} frame; the session stays open.  On success
     * the original frame is broadcast verbatim to the other room members.</p>
     */
    private void handleStyleSet(WebSocketSession session, Room room, String docId,
                                JsonNode root, String payload) {
        if (styleService == null) {
            sendError(session, "style service unavailable");
            return;
        }
        // The generic write gate below is never reached for STYLE_SET because
        // this branch returns, so the VIEWER check is repeated here.
        if (resolveRole(session) == DocRole.VIEWER) {
            sendError(session, "VIEWER cannot edit this document");
            return;
        }

        StyleOp parsed;
        try {
            parsed = objectMapper.treeToValue(root, StyleOp.class);
        } catch (JsonProcessingException e) {
            log.debug("Rejected malformed STYLE_SET from {}: {}", session.getId(), e.getMessage());
            sendError(session, "Malformed STYLE_SET: " + e.getMessage());
            return;
        }

        StyleOp op = new StyleOp(docId, parsed.targetLamport(), parsed.targetSiteId(),
                parsed.attr(), parsed.value(), parsed.lamport(), parsed.siteId());
        try {
            styleService.apply(op);
        } catch (StyleValidationException e) {
            sendError(session, "Malformed STYLE_SET: " + e.getMessage());
            return;
        } catch (RuntimeException e) {
            log.error("Failed to apply style for document {}: {}", docId, e.getMessage(), e);
            sendError(session, "Could not apply style: " + e.getMessage());
            return;
        }
        room.broadcast(payload, session);
    }

    /**
     * Applies one {@code STYLE_BATCH} frame: {@code {"type":"STYLE_BATCH",
     * "ops":[StyleOp, ...]}}.
     *
     * <p>The whole frame is validated before anything is written: 1 to
     * {@value #MAX_STYLE_OPS_PER_FRAME} objects, each parsable as a
     * {@link StyleOp} with its address fields present.  The document id is
     * always replaced with the session's, so a frame can never write into a
     * different document.  A VIEWER, a missing service, malformed JSON, an
     * out-of-range batch or an invalid value is answered with an
     * {@code ERROR} frame and the connection stays open.  On success the
     * original frame is broadcast verbatim to the other room members; the
     * sender already applied it locally.</p>
     */
    private void handleStyleBatch(WebSocketSession session, Room room, String docId,
                                  JsonNode root, String payload) {
        if (styleService == null) {
            sendError(session, "style service unavailable");
            return;
        }
        if (resolveRole(session) == DocRole.VIEWER) {
            sendError(session, "VIEWER cannot edit this document");
            return;
        }

        JsonNode opsNode = root.get("ops");
        if (opsNode == null || !opsNode.isArray()) {
            sendError(session, "Malformed STYLE_BATCH: ops must be an array");
            return;
        }
        int size = opsNode.size();
        if (size < 1 || size > MAX_STYLE_OPS_PER_FRAME) {
            sendError(session, "Malformed STYLE_BATCH: ops must contain between 1 and "
                    + MAX_STYLE_OPS_PER_FRAME + " operations");
            return;
        }

        List<StyleOp> ops = new ArrayList<>(size);
        for (JsonNode node : opsNode) {
            if (node == null || !node.isObject()) {
                sendError(session, "Malformed STYLE_BATCH: every op must be an object");
                return;
            }
            StyleOp parsed;
            try {
                parsed = objectMapper.treeToValue(node, StyleOp.class);
            } catch (JsonProcessingException | StyleValidationException e) {
                log.debug("Rejected malformed STYLE_BATCH from {}: {}",
                        session.getId(), e.getMessage());
                sendError(session, "Malformed STYLE_BATCH: " + e.getMessage());
                return;
            }
            // The service checks these too; doing it here keeps the
            // "validate everything, then write" promise for the batch.
            if (parsed.targetSiteId() == null || parsed.targetSiteId().isBlank()
                    || parsed.siteId() == null || parsed.siteId().isBlank()) {
                sendError(session, "Malformed STYLE_BATCH: targetSiteId and siteId are required");
                return;
            }
            ops.add(new StyleOp(docId, parsed.targetLamport(), parsed.targetSiteId(),
                    parsed.attr(), parsed.value(), parsed.lamport(), parsed.siteId()));
        }

        for (StyleOp op : ops) {
            try {
                styleService.apply(op);
            } catch (StyleValidationException e) {
                sendError(session, "Malformed STYLE_BATCH: " + e.getMessage());
                return;
            } catch (RuntimeException e) {
                log.error("Failed to apply style batch for document {}: {}",
                        docId, e.getMessage(), e);
                sendError(session, "Could not apply style: " + e.getMessage());
                return;
            }
        }
        room.broadcast(payload, session);
    }

    /**
     * Parses a cursor-shaped node ({@code {"lamport":N,"siteId":"S"}}).
     * An absent or explicitly null field is allowed (heartbeat / no cursor).
     *
     * @throws IllegalArgumentException for any other shape or type
     */
    private Cursor parseCursor(JsonNode node, String field) {
        if (node == null || node.isNull()) {
            return null;
        }
        if (!node.isObject()) {
            throw new IllegalArgumentException(field + " must be an object");
        }
        JsonNode lamport = node.get("lamport");
        JsonNode siteId = node.get("siteId");
        if (lamport == null || !lamport.isIntegralNumber()) {
            throw new IllegalArgumentException(field + ".lamport must be an integer");
        }
        if (siteId == null || !siteId.isTextual() || siteId.asText().isBlank()) {
            throw new IllegalArgumentException(field + ".siteId must be a non-blank string");
        }
        return new Cursor(lamport.asLong(), siteId.asText());
    }

    private String awarenessSnapshotMessage(String docId) throws JsonProcessingException {
        Map<String, Object> frame = new LinkedHashMap<>();
        frame.put("type", "AWARENESS_SNAPSHOT");
        frame.put("users", awarenessService.snapshot(docId));
        return objectMapper.writeValueAsString(frame);
    }

    private String awarenessMessage(String docId) throws JsonProcessingException {
        Map<String, Object> frame = new LinkedHashMap<>();
        frame.put("type", "AWARENESS");
        frame.put("users", awarenessService.snapshot(docId));
        return objectMapper.writeValueAsString(frame);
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
