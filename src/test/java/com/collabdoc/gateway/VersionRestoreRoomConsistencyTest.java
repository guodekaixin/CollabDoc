package com.collabdoc.gateway;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.collabdoc.crdt.CharId;
import com.collabdoc.crdt.Operation;
import com.collabdoc.persistence.OpLogRepository;
import com.collabdoc.version.RestoreResult;
import com.collabdoc.version.VersionService;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

/**
 * Verifies that a REST-style restore keeps a live editing room in sync.
 *
 * <p>Lives in the {@code gateway} package so it can read the room's replica
 * through the package-private {@link Room#content()}; the public
 * {@link RoomManager#applyOperations(String, List)} hook is what the version
 * service calls after appending to {@code op_log}.</p>
 */
@SpringBootTest
@ActiveProfiles("test")
class VersionRestoreRoomConsistencyTest {

    private static final String SITE = "alice";

    @Autowired
    private VersionService versionService;

    @Autowired
    private OpLogRepository opLogRepository;

    @Autowired
    private RoomManager roomManager;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    private String docId;
    private WebSocketSession session;

    @BeforeEach
    void setUp() {
        jdbcTemplate.update("DELETE FROM doc_version");
        jdbcTemplate.update("DELETE FROM op_log");
        jdbcTemplate.update("DELETE FROM doc_snapshot");

        // A fresh document id per test keeps room state isolated, because a
        // room stays reachable for the empty-room TTL after its last session.
        docId = "doc-live-" + UUID.randomUUID();
        seedHello(docId);
        versionService.create(docId, "owner", "v1");
        appendToHello(docId, " world");
        versionService.create(docId, "owner", "v2");

        session = mock(WebSocketSession.class);
        when(session.getId()).thenReturn("live-session");
        when(session.isOpen()).thenReturn(true);
        roomManager.join(docId, session);
    }

    @AfterEach
    void tearDown() {
        roomManager.leave(docId, session);
    }

    @Test
    void restoreUpdatesTheLiveRoomAndBroadcastsTheAppendedOperations() throws Exception {
        Room room = roomManager.room(docId);
        assertNotNull(room, "a live room must exist for this document");
        assertEquals("hello world", room.content());

        RestoreResult result = versionService.restore(docId, 1, "owner");

        assertTrue(result.appendedOperations() > 0);
        assertEquals("hello", room.content(),
                "the live replica must converge to the restored version");

        ArgumentCaptor<TextMessage> captor = ArgumentCaptor.forClass(TextMessage.class);
        verify(session, atLeastOnce()).sendMessage(captor.capture());
        List<String> payloads = captor.getAllValues().stream()
                .map(TextMessage::getPayload)
                .collect(Collectors.toList());
        assertTrue(payloads.stream().anyMatch(payload -> payload.contains("INSERT")
                        || payload.contains("DELETE")),
                "restore operations must be broadcast to live editors");
    }

    @Test
    void applyOperationsWithoutALiveRoomIsANoOp() {
        List<Operation> operations = List.of(Operation.delete(new CharId(1L, SITE)));

        assertEquals(0, roomManager.applyOperations("doc-without-room-" + UUID.randomUUID(),
                operations));
    }

    private void seedHello(String doc) {
        char[] values = {'h', 'e', 'l', 'l', 'o'};
        CharId refId = null;
        for (int i = 0; i < values.length; i++) {
            CharId id = new CharId(i + 1L, SITE);
            opLogRepository.save(doc, Operation.insert(id, refId, values[i]));
            refId = id;
        }
    }

    private void appendToHello(String doc, String text) {
        CharId refId = new CharId(5L, SITE);
        long lamport = 5L;
        for (char value : text.toCharArray()) {
            CharId id = new CharId(++lamport, SITE);
            opLogRepository.save(doc, Operation.insert(id, refId, value));
            refId = id;
        }
    }
}
