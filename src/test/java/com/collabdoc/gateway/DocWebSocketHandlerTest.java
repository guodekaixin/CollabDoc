package com.collabdoc.gateway;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.collabdoc.crdt.CharId;
import com.collabdoc.crdt.Operation;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.time.Duration;
import java.util.concurrent.ConcurrentHashMap;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

class DocWebSocketHandlerTest {

    private static final String DOC_1_URI = "ws://localhost:8080/ws/doc/doc-1";
    private static final String DOC_2_URI = "ws://localhost:8080/ws/doc/doc-2";
    private static final String INSERT_PAYLOAD =
            "{\"type\":\"INSERT\",\"targetId\":{\"lamport\":1,\"siteId\":\"alice\"},"
                    + "\"refId\":null,\"value\":\"H\"}";

    private RoomManager roomManager;
    private DocWebSocketHandler handler;
    private WebSocketSession alice;
    private WebSocketSession bob;

    @BeforeEach
    void setUp() {
        roomManager = new RoomManager(Duration.ofMinutes(5));
        handler = new DocWebSocketHandler(roomManager);
        alice = session("alice", DOC_1_URI);
        bob = session("bob", DOC_1_URI);
    }

    @AfterEach
    void tearDown() {
        roomManager.close();
    }

    @Test
    void connectionJoinsTheRoomAndReceivesAWelcomeMessage() throws Exception {
        handler.afterConnectionEstablished(alice);

        ArgumentCaptor<TextMessage> captor = ArgumentCaptor.forClass(TextMessage.class);
        verify(alice, atLeastOnce()).sendMessage(captor.capture());
        // WELCOME is followed by the awareness snapshot; pick the WELCOME frame.
        String welcome = captor.getAllValues().stream()
                .map(TextMessage::getPayload)
                .filter(payload -> payload.contains("\"type\":\"WELCOME\""))
                .findFirst()
                .orElseThrow();
        assertTrue(welcome.contains("\"docId\":\"doc-1\""), welcome);

        Room room = roomManager.room("doc-1");
        assertNotNull(room);
        assertEquals(1, room.sessionCount());
        assertEquals("SERVER", room.document().siteId());
    }

    @Test
    void operationIsAppliedAndBroadcastToOtherMembersOnly() throws Exception {
        joinBoth();

        handler.handleMessage(alice, new TextMessage(INSERT_PAYLOAD));

        ArgumentCaptor<TextMessage> captor = ArgumentCaptor.forClass(TextMessage.class);
        verify(bob).sendMessage(captor.capture());
        assertEquals(INSERT_PAYLOAD, captor.getValue().getPayload());
        verify(alice, never()).sendMessage(any(TextMessage.class));
        assertEquals("H", roomManager.room("doc-1").content());
    }

    @Test
    void deleteOperationIsAppliedToTheServerReplica() throws Exception {
        joinBoth();
        handler.handleMessage(alice, new TextMessage(INSERT_PAYLOAD));

        String deletePayload = "{\"type\":\"DELETE\",\"targetId\":{\"lamport\":1,\"siteId\":\"alice\"},"
                + "\"refId\":null}";
        handler.handleMessage(alice, new TextMessage(deletePayload));

        assertEquals("", roomManager.room("doc-1").content());
    }

    @Test
    void documentsAreIsolatedFromEachOther() throws Exception {
        WebSocketSession carol = session("carol", DOC_2_URI);
        handler.afterConnectionEstablished(alice);
        handler.afterConnectionEstablished(carol);
        clearInvocations(alice, carol);

        handler.handleMessage(alice, new TextMessage(INSERT_PAYLOAD));

        verify(carol, never()).sendMessage(any(TextMessage.class));
        assertEquals("H", roomManager.room("doc-1").content());
        assertEquals("", roomManager.room("doc-2").content());
    }

    @Test
    void malformedPayloadIsRejectedWithoutBroadcast() throws Exception {
        joinBoth();

        handler.handleMessage(alice, new TextMessage("this is not json"));

        ArgumentCaptor<TextMessage> captor = ArgumentCaptor.forClass(TextMessage.class);
        verify(alice).sendMessage(captor.capture());
        assertTrue(captor.getValue().getPayload().contains("\"type\":\"ERROR\""),
                captor.getValue().getPayload());
        verify(bob, never()).sendMessage(any(TextMessage.class));
        assertEquals("", roomManager.room("doc-1").content());
    }

    @Test
    void disconnectRemovesTheSessionFromTheRoom() throws Exception {
        joinBoth();

        handler.afterConnectionClosed(alice, CloseStatus.NORMAL);

        assertEquals(1, roomManager.room("doc-1").sessionCount());
    }

    @Test
    void operationJsonRoundTripsThroughJacksonRecords() throws Exception {
        ObjectMapper mapper = DocWebSocketHandler.createObjectMapper();

        Operation insert = mapper.readValue(INSERT_PAYLOAD, Operation.class);
        assertEquals(Operation.insert(new CharId(1, "alice"), null, 'H'), insert);

        Operation delete = mapper.readValue(
                "{\"type\":\"DELETE\",\"targetId\":{\"lamport\":1,\"siteId\":\"alice\"}}",
                Operation.class);
        assertEquals(Operation.delete(new CharId(1, "alice")), delete);
    }

    private void joinBoth() throws Exception {
        handler.afterConnectionEstablished(alice);
        handler.afterConnectionEstablished(bob);
        clearInvocations(alice, bob);
    }

    private static WebSocketSession session(String id, String uri) {
        WebSocketSession session = mock(WebSocketSession.class);
        when(session.getId()).thenReturn(id);
        when(session.getUri()).thenReturn(URI.create(uri));
        when(session.getAttributes()).thenReturn(new ConcurrentHashMap<>());
        when(session.isOpen()).thenReturn(true);
        return session;
    }
}
