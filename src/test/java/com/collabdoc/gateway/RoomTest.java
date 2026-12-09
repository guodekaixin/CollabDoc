package com.collabdoc.gateway;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.collabdoc.crdt.CharId;
import com.collabdoc.crdt.Operation;
import java.io.IOException;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

class RoomTest {

    private final Room room = new Room("doc-1");

    @Test
    void sessionJoinAndLeaveAreTracked() {
        WebSocketSession alice = session("alice");
        WebSocketSession bob = session("bob");

        room.addSession(alice);
        room.addSession(bob);
        assertEquals(2, room.sessionCount());
        assertFalse(room.isEmpty());

        room.removeSession(alice);
        assertEquals(1, room.sessionCount());
        assertFalse(room.isEmpty());

        room.removeSession(bob);
        assertTrue(room.isEmpty());
    }

    @Test
    void broadcastReachesOtherMembersButNotTheSender() throws Exception {
        WebSocketSession sender = session("sender");
        WebSocketSession reader = session("reader");
        room.addSession(sender);
        room.addSession(reader);

        String payload = "{\"type\":\"INSERT\"}";
        room.broadcast(payload, sender);

        ArgumentCaptor<TextMessage> captor = ArgumentCaptor.forClass(TextMessage.class);
        verify(reader).sendMessage(captor.capture());
        assertEquals(payload, captor.getValue().getPayload());
        verify(sender, never()).sendMessage(any(TextMessage.class));
    }

    @Test
    void closedSessionsAreSkippedDuringBroadcast() throws Exception {
        WebSocketSession closed = session("closed");
        WebSocketSession open = session("open");
        when(closed.isOpen()).thenReturn(false);
        room.addSession(closed);
        room.addSession(open);

        room.broadcast("payload", null);

        verify(closed, never()).sendMessage(any(TextMessage.class));
        verify(open).sendMessage(any(TextMessage.class));
    }

    @Test
    void aFailingSessionDoesNotBlockTheOthers() throws Exception {
        WebSocketSession broken = session("broken");
        WebSocketSession healthy = session("healthy");
        room.addSession(broken);
        room.addSession(healthy);
        doThrow(new IOException("boom")).when(broken).sendMessage(any(TextMessage.class));

        room.broadcast("payload", null);

        verify(healthy).sendMessage(any(TextMessage.class));
    }

    @Test
    void operationsAreMergedIntoTheServerReplica() {
        CharId h = new CharId(1, "alice");
        room.apply(Operation.insert(h, null, 'h'));
        room.apply(Operation.insert(new CharId(2, "alice"), h, 'i'));

        assertEquals("hi", room.content());
        assertEquals(2, room.lamportClock());

        room.apply(Operation.delete(h));

        assertEquals("i", room.content());
        assertTrue(room.lamportClock() >= 2);
    }

    private static WebSocketSession session(String id) {
        WebSocketSession session = mock(WebSocketSession.class);
        when(session.getId()).thenReturn(id);
        when(session.isOpen()).thenReturn(true);
        return session;
    }
}
