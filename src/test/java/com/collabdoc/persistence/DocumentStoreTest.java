package com.collabdoc.persistence;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.collabdoc.crdt.CharId;
import com.collabdoc.crdt.Operation;
import com.collabdoc.crdt.RgaDocument;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;

/**
 * Persistence, snapshot and restore tests on embedded H2.  The tests never
 * start MySQL, Redis or Docker.
 *
 * <p>The Redis-related requirement is exercised by
 * {@link #operationsAndRestoreWorkWhenTheCacheIsUnavailable()}: the cache
 * throws on every call, exactly as an unreachable Redis server would, and the
 * database path must still succeed.</p>
 */
@SpringBootTest
@ActiveProfiles("test")
class DocumentStoreTest {

    @Autowired
    private DocumentStore documentStore;

    @Autowired
    private OpLogRepository opLogRepository;

    @Autowired
    private SnapshotRepository snapshotRepository;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @BeforeEach
    void cleanDatabase() {
        jdbcTemplate.update("DELETE FROM op_log");
        jdbcTemplate.update("DELETE FROM doc_snapshot");
    }

    @Test
    void restoreAfterSnapshotReconstructsTheSameContent() {
        String docId = "doc-snapshot";
        List<Operation> operations = OpLogRepositoryTest.fiveOperations();
        operations.forEach(operation -> opLogRepository.save(docId, operation));

        RgaDocument before = replay(operations);
        assertEquals("hello", before.content());
        snapshotRepository.save(docId, before.content(), operations.size());

        RgaDocument restored = documentStore.restore(docId);

        assertEquals(before.content(), restored.content());
        assertEquals(before.visibleChars(), restored.visibleChars());
        assertEquals("SERVER", restored.siteId());

        // The restored replica retains character ids, so a future operation
        // anchored on an existing character still applies correctly.
        restored.applyRemote(Operation.insert(new CharId(6L, "bob"),
                new CharId(5L, "alice"), '!'));
        assertEquals("hello!", restored.content());
    }

    @Test
    void restoreOfANewDocumentIsEmpty() {
        RgaDocument restored = documentStore.restore("doc-brand-new");

        assertEquals("", restored.content());
        assertEquals(0, restored.visibleChars());
        assertEquals("SERVER", restored.siteId());
        assertTrue(opLogRepository.findAll("doc-brand-new").isEmpty());
        assertFalse(snapshotRepository.load("doc-brand-new").isPresent());
    }

    @Test
    void aSnapshotIsWrittenAfterEverySnapshotInterval() {
        String docId = "doc-interval";
        // The production interval is 100; a short interval is used here so the
        // behaviour can be verified with a handful of operations.
        DocumentStore store = new DocumentStore(
                opLogRepository, snapshotRepository, new InMemoryDocumentCache(), 5);

        List<Operation> operations = OpLogRepositoryTest.fiveOperations();
        for (Operation operation : operations) {
            store.onOperation(docId, operation);
        }

        Optional<Snapshot> snapshot = snapshotRepository.load(docId);
        assertTrue(snapshot.isPresent(), "a snapshot should exist after five operations");
        assertEquals(5, snapshot.get().opCount());
        assertEquals("hello", snapshot.get().content());

        // Overwrite semantics: the next checkpoint replaces doc_snapshot.
        store.onOperation(docId, Operation.insert(
                new CharId(6L, "bob"), new CharId(5L, "alice"), '!'));
        Optional<Snapshot> updated = snapshotRepository.load(docId);
        assertTrue(updated.isPresent());
        assertEquals(5, updated.get().opCount());
        assertEquals("hello", updated.get().content(),
                "snapshot waits for the next interval, so six operations do not replace it");
    }

    @Test
    void operationsAndRestoreWorkWhenTheCacheIsUnavailable() {
        String docId = "doc-no-redis";
        DocumentCache unavailableCache = new DocumentCache() {
            @Override
            public Optional<Snapshot> get(String id) {
                throw new IllegalStateException("Redis is unavailable");
            }

            @Override
            public void put(String id, Snapshot snapshot) {
                throw new IllegalStateException("Redis is unavailable");
            }

            @Override
            public void evict(String id) {
                throw new IllegalStateException("Redis is unavailable");
            }
        };
        DocumentStore store = new DocumentStore(
                opLogRepository, snapshotRepository, unavailableCache, 5);

        for (Operation operation : OpLogRepositoryTest.fiveOperations()) {
            store.onOperation(docId, operation);
        }

        // The snapshot was still written durably to the database.
        assertTrue(snapshotRepository.load(docId).isPresent());
        assertEquals("hello", store.restore(docId).content());
    }

    @Test
    void operationsArePersistedAndSurviveAStoreRecreation() {
        String docId = "doc-recreate";
        for (Operation operation : OpLogRepositoryTest.fiveOperations()) {
            documentStore.onOperation(docId, operation);
        }

        DocumentStore reopened = new DocumentStore(
                opLogRepository, snapshotRepository, new InMemoryDocumentCache(), 100);

        assertEquals("hello", reopened.restore(docId).content());
    }

    private static RgaDocument replay(List<Operation> operations) {
        RgaDocument document = new RgaDocument("SERVER");
        operations.forEach(document::applyRemote);
        return document;
    }
}
