package com.collabdoc.gateway;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.collabdoc.auth.DocRole;
import com.collabdoc.awareness.AwarenessService;
import com.collabdoc.awareness.AwarenessUser;
import com.collabdoc.metrics.CollabMetrics;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

/**
 * Wire-level tests for presence and cursor awareness: snapshot on join,
 * full-list broadcasts, throttling, malformed input and the VIEWER allowlist.
 */
class DocWebSocketHandlerAwarenessTest {

    private static final String DOC_1_URI = "ws://localhost:8080/ws/doc/doc-1";
    private static final String DOC_2_URI = "ws://localhost:8080/ws/doc/doc-2";
    private static final String INSERT_PAYLOAD =
            "{\"type\":\"INSERT\",\"targetId\":{\"lamport\":1,\"siteId\":\"alice\"},"
                    + "\"refId\":null,\"value\":\"H\"}";
    private static final ObjectMapper MAPPER = DocWebSocketHandler.createObjectMapper();

    private RoomManager roomManager;
    private AwarenessService awareness;
    private DocWebSocketHandler handler;
    private WebSocketSession alice;
    private WebSocketSession bob;

    @BeforeEach
    void setUp() {
        roomManager = new RoomManager(Duration.ofMinutes(5));
        // A large interval makes UPDATE-broadcast throttling deterministic.
        awareness = new AwarenessService(60_000L);
        handler = new DocWebSocketHandler(roomManager, null, CollabMetrics.noop(), awareness);
        alice = session("s-alice", DOC_1_URI, "alice", null);
        bob = session("s-bob", DOC_1_URI, "bob", null);
    }

    @AfterEach
    void tearDown() {
        roomManager.close();
    }

    @Test
    void newJoinerReceivesSnapshotRightAfterWelcome() throws Exception {
        handler.afterConnectionEstablished(alice);

        ArgumentCaptor<TextMessage> captor = ArgumentCaptor.forClass(TextMessage.class);
        verify(alice, times(2)).sendMessage(captor.capture());

        JsonNode welcome = MAPPER.readTree(captor.getAllValues().get(0).getPayload());
        JsonNode snapshot = MAPPER.readTree(captor.getAllValues().get(1).getPayload());

        assertEquals("WELCOME", welcome.path("type").asText());
        assertEquals("AWARENESS_SNAPSHOT", snapshot.path("type").asText());

        JsonNode users = snapshot.path("users");
        assertEquals(1, users.size());
        assertEquals("alice", users.get(0).path("username").asText());
        assertTrue(users.get(0).path("cursor").isNull());
        assertTrue(users.get(0).path("selectionEnd").isNull());
        assertTrue(users.get(0).path("lastActive").asLong() > 0L);
    }

    @Test
    void joiningBroadcastsTheFullListToOtherMembers() throws Exception {
        handler.afterConnectionEstablished(alice);
        clearInvocations(alice);

        handler.afterConnectionEstablished(bob);

        ArgumentCaptor<TextMessage> captor = ArgumentCaptor.forClass(TextMessage.class);
        verify(alice, times(1)).sendMessage(captor.capture());
        JsonNode frame = MAPPER.readTree(captor.getValue().getPayload());
        assertEquals("AWARENESS", frame.path("type").asText());
        assertEquals(2, frame.path("users").size());
        assertEquals("alice", frame.path("users").get(0).path("username").asText());
        assertEquals("bob", frame.path("users").get(1).path("username").asText());

        // The joiner still receives exactly WELCOME + snapshot.
        verify(bob, times(2)).sendMessage(any(TextMessage.class));
    }

    @Test
    void awarenessUpdateIsBroadcastToOthersAndUpdatesState() throws Exception {
        joinBoth();

        handler.handleMessage(alice, new TextMessage(updatePayload(7L, "alice",
                "{\"lamport\":9,\"siteId\":\"alice\"}")));

        ArgumentCaptor<TextMessage> captor = ArgumentCaptor.forClass(TextMessage.class);
        verify(bob, times(1)).sendMessage(captor.capture());
        JsonNode frame = MAPPER.readTree(captor.getValue().getPayload());
        assertEquals("AWARENESS", frame.path("type").asText());

        JsonNode user = frame.path("users").get(0);
        assertEquals("alice", user.path("username").asText());
        assertEquals(7, user.path("cursor").path("lamport").asLong());
        assertEquals("alice", user.path("cursor").path("siteId").asText());
        assertEquals(9, user.path("selectionEnd").path("lamport").asLong());

        verify(alice, never()).sendMessage(any(TextMessage.class));
        assertEquals(7L, awareness.snapshot("doc-1").get(0).cursor().lamport());
    }

    @Test
    void rapidUpdatesProduceOneBroadcastButLatestStateWins() throws Exception {
        joinBoth();

        handler.handleMessage(alice, new TextMessage(updatePayload(1L, "alice", null)));
        handler.handleMessage(alice, new TextMessage(updatePayload(2L, "alice", null)));

        verify(bob, times(1)).sendMessage(any(TextMessage.class));
        assertEquals(2L, awareness.snapshot("doc-1").get(0).cursor().lamport(),
                "throttled second update must still be reflected in state");
    }

    @Test
    void malformedAwarenessUpdateSendsErrorAndKeepsSessionAlive() throws Exception {
        joinBoth();

        String malformed = "{\"type\":\"AWARENESS_UPDATE\","
                + "\"cursor\":{\"lamport\":\"not-a-number\",\"siteId\":\"alice\"}}";
        handler.handleMessage(alice, new TextMessage(malformed));

        ArgumentCaptor<TextMessage> captor = ArgumentCaptor.forClass(TextMessage.class);
        verify(alice, times(1)).sendMessage(captor.capture());
        assertTrue(captor.getValue().getPayload().contains("\"type\":\"ERROR\""),
                captor.getValue().getPayload());
        verify(bob, never()).sendMessage(any(TextMessage.class));
        verify(alice, never()).close(any(CloseStatus.class));

        // The session is still usable and state was not corrupted.
        handler.handleMessage(alice, new TextMessage(updatePayload(3L, "alice", null)));
        assertEquals(3L, awareness.snapshot("doc-1").get(0).cursor().lamport());
        verify(bob, times(1)).sendMessage(any(TextMessage.class));
    }

    @Test
    void viewerMaySendAwarenessButStillCannotEdit() throws Exception {
        handler.afterConnectionEstablished(bob);
        WebSocketSession viewer = session("s-viewer", DOC_1_URI, "viewer", DocRole.VIEWER);
        handler.afterConnectionEstablished(viewer);
        clearInvocations(bob, viewer);

        handler.handleMessage(viewer, new TextMessage(updatePayload(4L, "viewer", null)));

        ArgumentCaptor<TextMessage> awarenessFrame = ArgumentCaptor.forClass(TextMessage.class);
        verify(bob, times(1)).sendMessage(awarenessFrame.capture());
        JsonNode frame = MAPPER.readTree(awarenessFrame.getValue().getPayload());
        assertEquals("AWARENESS", frame.path("type").asText());
        verify(viewer, never()).sendMessage(any(TextMessage.class));

        // Awareness state recorded the VIEWER's cursor.
        AwarenessUser updated = awareness.snapshot("doc-1").stream()
                .filter(user -> "viewer".equals(user.username()))
                .findFirst()
                .orElseThrow();
        assertEquals(4L, updated.cursor().lamport());

        // The write gate is still enforced for actual mutations.
        handler.handleMessage(viewer, new TextMessage(INSERT_PAYLOAD));
        ArgumentCaptor<TextMessage> error = ArgumentCaptor.forClass(TextMessage.class);
        verify(viewer, times(1)).sendMessage(error.capture());
        assertTrue(error.getValue().getPayload().contains("VIEWER cannot edit this document"),
                error.getValue().getPayload());
    }

    @Test
    void leavingRemovesPresenceAndBroadcastsUpdatedList() throws Exception {
        joinBoth();
        clearInvocations(alice);

        handler.afterConnectionClosed(bob, CloseStatus.NORMAL);

        ArgumentCaptor<TextMessage> captor = ArgumentCaptor.forClass(TextMessage.class);
        verify(alice, times(1)).sendMessage(captor.capture());
        JsonNode frame = MAPPER.readTree(captor.getValue().getPayload());
        assertEquals("AWARENESS", frame.path("type").asText());
        assertEquals(1, frame.path("users").size());
        assertEquals("alice", frame.path("users").get(0).path("username").asText());
        assertEquals(1, roomManager.room("doc-1").sessionCount());
    }

    @Test
    void presenceDoesNotLeakAcrossDocuments() throws Exception {
        WebSocketSession carol = session("s-carol", DOC_2_URI, "carol", null);
        handler.afterConnectionEstablished(alice);
        handler.afterConnectionEstablished(carol);
        clearInvocations(alice, carol);

        handler.handleMessage(alice, new TextMessage(updatePayload(5L, "alice", null)));

        verify(carol, never()).sendMessage(any(TextMessage.class));
        assertEquals(1, awareness.snapshot("doc-1").size());
        assertEquals(1, awareness.snapshot("doc-2").size());
        AwarenessUser docTwoUser = awareness.snapshot("doc-2").get(0);
        assertEquals("carol", docTwoUser.username());
        assertNull(docTwoUser.cursor());
    }

    private void joinBoth() throws Exception {
        handler.afterConnectionEstablished(alice);
        handler.afterConnectionEstablished(bob);
        clearInvocations(alice, bob);
    }

    private static String updatePayload(long lamport, String siteId, String selectionEndJson) {
        String cursor = "{\"lamport\":" + lamport + ",\"siteId\":\"" + siteId + "\"}";
        return "{\"type\":\"AWARENESS_UPDATE\",\"cursor\":" + cursor
                + ",\"selectionEnd\":" + (selectionEndJson == null ? "null" : selectionEndJson)
                + "}";
    }

    private static WebSocketSession session(String id, String uri, String username,
                                            DocRole role) {
        WebSocketSession session = mock(WebSocketSession.class);
        when(session.getId()).thenReturn(id);
        when(session.getUri()).thenReturn(URI.create(uri));
        Map<String, Object> attributes = new ConcurrentHashMap<>();
        if (username != null) {
            attributes.put(DocIdHandshakeInterceptor.USERNAME_ATTRIBUTE, username);
        }
        if (role != null) {
            attributes.put(DocIdHandshakeInterceptor.ROLE_ATTRIBUTE, role);
        }
        when(session.getAttributes()).thenReturn(attributes);
        when(session.isOpen()).thenReturn(true);
        return session;
    }
}
