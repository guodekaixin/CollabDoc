package com.collabdoc.gateway;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.collabdoc.auth.AclService;
import com.collabdoc.auth.DocRole;
import com.collabdoc.auth.JwtTokenProvider;
import java.net.URI;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpStatus;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketHandler;
import org.springframework.web.socket.WebSocketSession;

/**
 * End-to-end checks for handshake authentication/authorization and the
 * viewer write gate, using the real Spring beans and the H2 test profile.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.MOCK)
@ActiveProfiles("test")
class DocAclHandshakeTest {

    private static final String INSERT_H =
            "{\"type\":\"INSERT\",\"targetId\":{\"lamport\":1,\"siteId\":\"alice\"},"
                    + "\"refId\":null,\"value\":\"H\"}";
    private static final String INSERT_E =
            "{\"type\":\"INSERT\",\"targetId\":{\"lamport\":1,\"siteId\":\"bob\"},"
                    + "\"refId\":null,\"value\":\"E\"}";

    @Autowired
    private DocIdHandshakeInterceptor interceptor;

    @Autowired
    private JwtTokenProvider jwtTokenProvider;

    @Autowired
    private AclService aclService;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private DocWebSocketHandler handler;

    @Autowired
    private RoomManager roomManager;

    @BeforeEach
    void cleanAcl() {
        jdbcTemplate.update("DELETE FROM doc_acl");
    }

    @Test
    void handshakeWithoutTokenIsRejected() {
        HandshakeResult result = handshake("acl-no-token", null);

        assertFalse(result.accepted());
        assertTrue(result.attributes().isEmpty());
        verify(result.response()).setStatusCode(HttpStatus.UNAUTHORIZED);
    }

    @Test
    void handshakeWithInvalidTokenIsRejected() {
        HandshakeResult result = handshake("acl-invalid-token", "this-is-not-a-jwt");

        assertFalse(result.accepted());
        verify(result.response()).setStatusCode(HttpStatus.UNAUTHORIZED);
    }

    @Test
    void firstVisitorBecomesOwnerAndCanWrite() throws Exception {
        HandshakeResult result = handshake("acl-owner-doc", tokenFor("alice"));

        assertTrue(result.accepted());
        assertEquals("alice", result.attributes().get(DocIdHandshakeInterceptor.USERNAME_ATTRIBUTE));
        assertEquals(DocRole.OWNER, result.attributes().get(DocIdHandshakeInterceptor.ROLE_ATTRIBUTE));
        assertEquals(DocRole.OWNER, aclService.roleFor("acl-owner-doc", "alice"));

        WebSocketSession alice = session("alice", "acl-owner-doc", result.attributes());
        handler.afterConnectionEstablished(alice);
        clearInvocations(alice);

        handler.handleMessage(alice, new TextMessage(INSERT_H));

        assertEquals("H", roomManager.room("acl-owner-doc").content());
        verify(alice, never()).sendMessage(any(TextMessage.class));
    }

    @Test
    void viewerReceivesWelcomeButCannotWrite() throws Exception {
        aclService.ensureOwner("acl-viewer-doc", "owner");
        aclService.grant("acl-viewer-doc", "owner", "viewer", DocRole.VIEWER);

        HandshakeResult result = handshake("acl-viewer-doc", tokenFor("viewer"));
        assertTrue(result.accepted());
        assertEquals(DocRole.VIEWER,
                result.attributes().get(DocIdHandshakeInterceptor.ROLE_ATTRIBUTE));

        WebSocketSession viewer = session("viewer", "acl-viewer-doc", result.attributes());
        handler.afterConnectionEstablished(viewer);

        ArgumentCaptor<TextMessage> welcome = ArgumentCaptor.forClass(TextMessage.class);
        verify(viewer, atLeastOnce()).sendMessage(welcome.capture());
        // WELCOME is immediately followed by the awareness snapshot.
        String welcomePayload = welcome.getAllValues().stream()
                .map(TextMessage::getPayload)
                .filter(payload -> payload.contains("\"type\":\"WELCOME\""))
                .findFirst()
                .orElseThrow();
        assertTrue(welcomePayload.contains("\"type\":\"WELCOME\""), welcomePayload);
        assertNotNull(roomManager.room("acl-viewer-doc"));
        clearInvocations(viewer);

        handler.handleMessage(viewer, new TextMessage(INSERT_H));

        ArgumentCaptor<TextMessage> error = ArgumentCaptor.forClass(TextMessage.class);
        verify(viewer).sendMessage(error.capture());
        assertTrue(error.getValue().getPayload().contains("VIEWER cannot edit this document"),
                error.getValue().getPayload());
        assertEquals("", roomManager.room("acl-viewer-doc").content());
    }

    @Test
    void editorCanWrite() throws Exception {
        aclService.ensureOwner("acl-editor-doc", "owner");
        aclService.grant("acl-editor-doc", "owner", "editor", DocRole.EDITOR);

        HandshakeResult result = handshake("acl-editor-doc", tokenFor("editor"));
        assertTrue(result.accepted());
        assertEquals(DocRole.EDITOR,
                result.attributes().get(DocIdHandshakeInterceptor.ROLE_ATTRIBUTE));

        WebSocketSession editor = session("editor", "acl-editor-doc", result.attributes());
        handler.afterConnectionEstablished(editor);
        clearInvocations(editor);

        handler.handleMessage(editor, new TextMessage(INSERT_E));

        assertEquals("E", roomManager.room("acl-editor-doc").content());
        verify(editor, never()).sendMessage(any(TextMessage.class));
    }

    @Test
    void userWithoutAccessToAClaimedDocumentIsRejected() {
        aclService.ensureOwner("acl-private-doc", "owner");

        HandshakeResult result = handshake("acl-private-doc", tokenFor("intruder"));

        assertFalse(result.accepted());
        verify(result.response()).setStatusCode(HttpStatus.FORBIDDEN);
        assertNull(aclService.roleFor("acl-private-doc", "intruder"));
    }

    private HandshakeResult handshake(String docId, String token) {
        String query = (token == null) ? "" : "?token=" + token;
        ServerHttpRequest request = mock(ServerHttpRequest.class);
        when(request.getURI()).thenReturn(
                URI.create("ws://localhost:8080/ws/doc/" + docId + query));
        ServerHttpResponse response = mock(ServerHttpResponse.class);
        Map<String, Object> attributes = new HashMap<>();

        boolean accepted = interceptor.beforeHandshake(
                request, response, mock(WebSocketHandler.class), attributes);

        return new HandshakeResult(accepted, attributes, response);
    }

    private String tokenFor(String username) {
        return jwtTokenProvider.generateToken(username);
    }

    private static WebSocketSession session(String id, String docId,
                                            Map<String, Object> attributes) {
        WebSocketSession session = mock(WebSocketSession.class);
        when(session.getId()).thenReturn(id);
        when(session.getUri()).thenReturn(
                URI.create("ws://localhost:8080/ws/doc/" + docId));
        when(session.getAttributes()).thenReturn(new ConcurrentHashMap<>(attributes));
        when(session.isOpen()).thenReturn(true);
        return session;
    }

    private record HandshakeResult(boolean accepted,
                                   Map<String, Object> attributes,
                                   ServerHttpResponse response) {
    }
}
