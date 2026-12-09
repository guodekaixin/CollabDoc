package com.collabdoc.awareness;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Unit tests for the ephemeral presence state machine.  The zero-throttle
 * constructor is used except in the throttling test.
 */
class AwarenessServiceTest {

    private static final String DOC = "doc-1";

    private AwarenessService service;

    @BeforeEach
    void setUp() {
        service = new AwarenessService(0L);
    }

    @Test
    void joinRegistersPresenceWithEmptyCursor() {
        Presence presence = service.join(DOC, "s1", "alice");

        assertEquals("alice", presence.username());
        assertEquals("s1", presence.sessionId());
        assertNull(presence.cursor());
        assertNull(presence.selectionEnd());
        assertTrue(presence.lastActive() > 0L);

        List<AwarenessUser> snapshot = service.snapshot(DOC);
        assertEquals(1, snapshot.size());
        assertEquals("alice", snapshot.get(0).username());
        assertNull(snapshot.get(0).cursor());
        assertNull(snapshot.get(0).selectionEnd());
        assertEquals(presence.lastActive(), snapshot.get(0).lastActive());
    }

    @Test
    void updateRefreshesCursorAndSelection() {
        service.join(DOC, "s1", "alice");

        Cursor cursor = new Cursor(5L, "alice");
        Cursor selectionEnd = new Cursor(9L, "alice");
        assertTrue(service.update(DOC, "s1", cursor, selectionEnd),
                "first update within an open window should broadcast");

        AwarenessUser user = service.snapshot(DOC).get(0);
        assertEquals(cursor, user.cursor());
        assertEquals(selectionEnd, user.selectionEnd());
    }

    @Test
    void heartbeatRefreshesActivityWithoutBroadcasting() {
        Presence joined = service.join(DOC, "s1", "alice");

        assertFalse(service.update(DOC, "s1", null, null),
                "a heartbeat only refreshes lastActive");

        AwarenessUser user = service.snapshot(DOC).get(0);
        assertNull(user.cursor());
        assertNull(user.selectionEnd());
        assertTrue(user.lastActive() >= joined.lastActive());
    }

    @Test
    void leaveRemovesOnlyThatSession() {
        service.join(DOC, "s1", "alice");
        service.join(DOC, "s2", "bob");

        service.leave(DOC, "s1");

        List<AwarenessUser> snapshot = service.snapshot(DOC);
        assertEquals(1, snapshot.size());
        assertEquals("bob", snapshot.get(0).username());
    }

    @Test
    void snapshotIsOrderedByUsernameThenSessionId() {
        // Same username, so the session id tiebreak decides the order.
        service.join(DOC, "s2", "alice");
        service.update(DOC, "s2", new Cursor(2L, "x"), null);
        service.join(DOC, "s1", "alice");
        service.update(DOC, "s1", new Cursor(1L, "x"), null);

        service.join(DOC, "s3", "bob");

        List<AwarenessUser> snapshot = service.snapshot(DOC);
        assertEquals(3, snapshot.size());
        assertEquals("alice", snapshot.get(0).username());
        assertEquals(1L, snapshot.get(0).cursor().lamport());
        assertEquals("alice", snapshot.get(1).username());
        assertEquals(2L, snapshot.get(1).cursor().lamport());
        assertEquals("bob", snapshot.get(2).username());

        // Repeated snapshots are stable.
        assertEquals(snapshot, service.snapshot(DOC));
    }

    @Test
    void documentsAreIsolatedFromEachOther() {
        service.join("doc-1", "s1", "alice");
        service.join("doc-2", "s2", "bob");
        service.update("doc-2", "s2", new Cursor(4L, "bob"), null);

        List<AwarenessUser> docOne = service.snapshot("doc-1");
        List<AwarenessUser> docTwo = service.snapshot("doc-2");

        assertEquals(1, docOne.size());
        assertEquals("alice", docOne.get(0).username());
        assertNull(docOne.get(0).cursor());

        assertEquals(1, docTwo.size());
        assertEquals("bob", docTwo.get(0).username());
        assertEquals(new Cursor(4L, "bob"), docTwo.get(0).cursor());
    }

    @Test
    void rapidUpdatesAreThrottledButStateKeepsTheLatestCursor() {
        AwarenessService throttled = new AwarenessService(60_000L);
        throttled.join(DOC, "s1", "alice");

        assertTrue(throttled.update(DOC, "s1", new Cursor(1L, "alice"), null));
        assertFalse(throttled.update(DOC, "s1", new Cursor(2L, "alice"), null),
                "second update inside the interval must not broadcast");

        assertEquals(new Cursor(2L, "alice"), throttled.snapshot(DOC).get(0).cursor(),
                "state must reflect the latest cursor even when the broadcast is throttled");
    }

    @Test
    void updateForAnUnregisteredSessionIsIgnored() {
        assertFalse(service.update(DOC, "ghost", new Cursor(1L, "ghost"), null));
        assertTrue(service.snapshot(DOC).isEmpty());
    }

    @Test
    void joinRequiresDocumentAndSession() {
        org.junit.jupiter.api.Assertions.assertThrows(NullPointerException.class,
                () -> service.join(null, "s1", "alice"));
        org.junit.jupiter.api.Assertions.assertThrows(NullPointerException.class,
                () -> service.join(DOC, null, "alice"));
        org.junit.jupiter.api.Assertions.assertThrows(NullPointerException.class,
                () -> service.join(DOC, "s1", null));
    }
}
