package com.collabdoc.style;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.collabdoc.auth.DocRole;
import com.collabdoc.awareness.AwarenessService;
import com.collabdoc.gateway.DocWebSocketHandler;
import com.collabdoc.gateway.RoomManager;
import com.collabdoc.metrics.CollabMetrics;
import java.net.URI;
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
 * Wire-level tests for the {@code STYLE_SET} branch of the gateway, using mock
 * sessions as {@code DocWebSocketHandlerTest} does.  The handler's session
 * attribute names are the same contract the handshake interceptor writes
 * ({@code "docId"}, {@code "role"}); they are spelled out here because this
 * test lives outside the gateway package.
 */
class StyleWebSocketDispatchTest {

    private static final String DOC_1_URI = "ws://localhost:8080/ws/doc/doc-1";
    private static final String STYLE_PAYLOAD = "{\"type\":\"STYLE_SET\","
            + "\"targetLamport\":1,\"targetSiteId\":\"alice\","
            + "\"attr\":\"bold\",\"value\":\"true\",\"lamport\":5,\"siteId\":\"alice\"}";

    private RoomManager roomManager;
    private StyleService styleService;
    private DocWebSocketHandler handler;
    private WebSocketSession alice;
    private WebSocketSession bob;

    @BeforeEach
    void setUp() {
        roomManager = new RoomManager(CollabMetrics.noop());
        styleService = mock(StyleService.class);
        handler = new DocWebSocketHandler(roomManager, null, CollabMetrics.noop(),
                new AwarenessService(), styleService);
        alice = session("s-alice", "alice", DocRole.EDITOR);
        bob = session("s-bob", "bob", DocRole.EDITOR);
    }

    @AfterEach
    void tearDown() {
        roomManager.close();
    }

    @Test
    void styleSetIsAppliedAndBroadcastVerbatimToOtherMembers() throws Exception {
        joinBoth();

        handler.handleMessage(alice, new TextMessage(STYLE_PAYLOAD));

        ArgumentCaptor<StyleOp> applied = ArgumentCaptor.forClass(StyleOp.class);
        verify(styleService).apply(applied.capture());
        assertEquals("doc-1", applied.getValue().docId(),
                "the session's document id must be authoritative");
        assertEquals("bold", applied.getValue().attr());
        assertEquals("true", applied.getValue().value());

        ArgumentCaptor<TextMessage> broadcast = ArgumentCaptor.forClass(TextMessage.class);
        verify(bob).sendMessage(broadcast.capture());
        assertEquals(STYLE_PAYLOAD, broadcast.getValue().getPayload());

        verify(alice, never()).sendMessage(any(TextMessage.class));
    }

    @Test
    void viewerReceivesErrorAndNothingIsWritten() throws Exception {
        handler.afterConnectionEstablished(bob);
        WebSocketSession viewer = session("s-viewer", "viewer", DocRole.VIEWER);
        handler.afterConnectionEstablished(viewer);
        clearInvocations(bob, viewer);

        handler.handleMessage(viewer, new TextMessage(STYLE_PAYLOAD));

        ArgumentCaptor<TextMessage> error = ArgumentCaptor.forClass(TextMessage.class);
        verify(viewer).sendMessage(error.capture());
        assertTrue(error.getValue().getPayload().contains("\"type\":\"ERROR\""),
                error.getValue().getPayload());
        assertTrue(error.getValue().getPayload().contains("VIEWER cannot edit this document"),
                error.getValue().getPayload());

        verify(styleService, never()).apply(any(StyleOp.class));
        verify(bob, never()).sendMessage(any(TextMessage.class));
        verify(viewer, never()).close(any(CloseStatus.class));
    }

    @Test
    void invalidStyleValueIsRejectedWithoutWritingOrDisconnecting() throws Exception {
        joinBoth();

        String payload = "{\"type\":\"STYLE_SET\","
                + "\"targetLamport\":1,\"targetSiteId\":\"alice\","
                + "\"attr\":\"fontSize\",\"value\":\"200\",\"lamport\":5,\"siteId\":\"alice\"}";
        handler.handleMessage(alice, new TextMessage(payload));

        ArgumentCaptor<TextMessage> error = ArgumentCaptor.forClass(TextMessage.class);
        verify(alice).sendMessage(error.capture());
        assertTrue(error.getValue().getPayload().contains("\"type\":\"ERROR\""),
                error.getValue().getPayload());

        verify(styleService, never()).apply(any(StyleOp.class));
        verify(bob, never()).sendMessage(any(TextMessage.class));
        verify(alice, never()).close(any(CloseStatus.class));
    }

    @Test
    void missingStyleServiceIsReportedAsAnErrorFrame() throws Exception {
        DocWebSocketHandler withoutStyles = new DocWebSocketHandler(roomManager);
        withoutStyles.afterConnectionEstablished(alice);
        clearInvocations(alice);

        withoutStyles.handleMessage(alice, new TextMessage(STYLE_PAYLOAD));

        ArgumentCaptor<TextMessage> error = ArgumentCaptor.forClass(TextMessage.class);
        verify(alice).sendMessage(error.capture());
        String frame = error.getValue().getPayload();
        assertTrue(frame.contains("\"type\":\"ERROR\""), frame);
        assertTrue(frame.contains("style service unavailable"), frame);
    }

    private void joinBoth() throws Exception {
        handler.afterConnectionEstablished(alice);
        handler.afterConnectionEstablished(bob);
        clearInvocations(alice, bob);
    }

    private static WebSocketSession session(String id, String username, DocRole role) {
        WebSocketSession session = mock(WebSocketSession.class);
        when(session.getId()).thenReturn(id);
        when(session.getUri()).thenReturn(URI.create(DOC_1_URI));
        Map<String, Object> attributes = new ConcurrentHashMap<>();
        attributes.put("docId", "doc-1");
        attributes.put("username", username);
        attributes.put("role", role);
        when(session.getAttributes()).thenReturn(attributes);
        when(session.isOpen()).thenReturn(true);
        return session;
    }
}
