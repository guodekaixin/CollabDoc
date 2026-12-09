package com.collabdoc.gateway;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotSame;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;

import java.time.Duration;
import java.util.function.BooleanSupplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.socket.WebSocketSession;

class RoomManagerTest {

    private RoomManager manager;

    @AfterEach
    void tearDown() {
        if (manager != null) {
            manager.close();
        }
    }

    @Test
    void sameDocumentSharesOneRoomWhileDocumentsStayIsolated() {
        manager = new RoomManager(Duration.ofMinutes(5));

        Room first = manager.join("doc-1", session());
        Room sameRoom = manager.join("doc-1", session());
        Room other = manager.join("doc-2", session());

        assertSame(first, sameRoom);
        assertEquals(2, first.sessionCount());
        assertNotSame(first, other);
        assertEquals(2, manager.roomCount());
    }

    @Test
    void emptyRoomIsRemovedAfterTheTtl() {
        manager = new RoomManager(Duration.ofMillis(100));
        WebSocketSession alice = session();

        manager.join("doc-1", alice);
        manager.leave("doc-1", alice);

        assertTrue(waitUntil(() -> manager.roomCount() == 0, Duration.ofSeconds(2)),
                "room should expire after the TTL");
    }

    @Test
    void roomIsKeptWhenSomebodyRejoinsBeforeExpiry() throws InterruptedException {
        manager = new RoomManager(Duration.ofMillis(200));
        WebSocketSession alice = session();
        WebSocketSession bob = session();

        Room original = manager.join("doc-1", alice);
        manager.leave("doc-1", alice);
        Room rejoined = manager.join("doc-1", bob);

        assertSame(original, rejoined);
        Thread.sleep(500);
        assertEquals(1, manager.roomCount());
        assertEquals(1, rejoined.sessionCount());
    }

    @Test
    void roomWithRemainingMembersDoesNotExpire() throws InterruptedException {
        manager = new RoomManager(Duration.ofMillis(100));
        WebSocketSession alice = session();

        manager.join("doc-1", alice);
        manager.join("doc-1", session());
        manager.leave("doc-1", alice);

        Thread.sleep(300);
        assertEquals(1, manager.roomCount());
        assertEquals(1, manager.room("doc-1").sessionCount());
    }

    private static WebSocketSession session() {
        return mock(WebSocketSession.class);
    }

    private static boolean waitUntil(BooleanSupplier condition, Duration timeout)
            throws AssertionError {
        long deadline = System.nanoTime() + timeout.toNanos();
        while (System.nanoTime() < deadline) {
            if (condition.getAsBoolean()) {
                return true;
            }
            try {
                Thread.sleep(20);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return false;
            }
        }
        return condition.getAsBoolean();
    }
}
