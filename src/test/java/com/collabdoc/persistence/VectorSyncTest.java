package com.collabdoc.persistence;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.collabdoc.crdt.CharId;
import com.collabdoc.crdt.Operation;
import com.collabdoc.crdt.VectorClock;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;

/**
 * Reproduces the partition gap that a single {@code lastLamport} cannot close,
 * and proves that a version vector recovers the missed operations.
 *
 * <p>Scenario: replica A has observed Lamport 5 and disconnects. While A is
 * away replica C -- which never received A's later operations and whose local
 * clock is only at 3 -- creates an operation with Lamport 4. On reconnect A
 * asks for everything after Lamport 5, so C's operation is silently omitted.
 * With a vector, A asks site by site: it knows A:5, has never heard of C, and
 * therefore receives C's Lamport 4.</p>
 */
@SpringBootTest
@ActiveProfiles("test")
class VectorSyncTest {

    @Autowired
    private OpLogRepository repository;

    @Autowired
    private DocumentStore documentStore;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @BeforeEach
    void cleanDatabase() {
        jdbcTemplate.update("DELETE FROM op_log");
        jdbcTemplate.update("DELETE FROM doc_snapshot");
    }

    @Test
    void partitionedSiteOperationIsRecoveredByVectorButLostBySingleLamport() {
        String docId = "doc-partition";
        saveAll(docId, insertsFor("A", 5));

        Operation partitionOperation = Operation.insert(new CharId(4L, "C"), null, 'c');
        repository.save(docId, partitionOperation);

        // A knows its own five operations and has never seen site C.
        VectorClock seenByA = new VectorClock();
        seenByA.observe("A", 5L);

        List<Operation> legacyCatchUp = repository.findAfter(docId, 5L);
        assertTrue(legacyCatchUp.isEmpty(),
                "legacy findAfter(5) drops C's lamport=4 operation: this is the bug");

        assertEquals(List.of(partitionOperation), repository.findAfterVector(docId, seenByA),
                "the vector must return the operation from the unseen site");
        assertEquals(List.of(partitionOperation), documentStore.findAfterVector(docId, seenByA),
                "DocumentStore must expose the same partition-safe catch-up");
    }

    @Test
    void mixedSiteVectorReturnsOnlyUnseenOperationsInReplayOrder() {
        String docId = "doc-mixed";
        saveAll(docId, insertsFor("A", 5));
        saveAll(docId, insertsFor("B", 3));
        saveAll(docId, List.of(
                Operation.insert(new CharId(4L, "C"), null, 'c'),
                Operation.insert(new CharId(7L, "D"), null, 'd')));

        VectorClock seen = new VectorClock();
        seen.observe("A", 5L);
        seen.observe("B", 2L);
        seen.observe("C", 4L);

        List<Operation> missing = repository.findAfterVector(docId, seen);

        // B:3 is above the per-site threshold; D is a site never seen before.
        assertEquals(List.of(new CharId(3L, "B"), new CharId(7L, "D")), targetIds(missing));
        // The same query through the legacy API also misses B:3 because 3 < 5.
        assertEquals(List.of(new CharId(7L, "D")), targetIds(repository.findAfter(docId, 5L)));
    }

    @Test
    void sameSiteOperationsAboveTheThresholdAreReturned() {
        String docId = "doc-same-site";
        saveAll(docId, insertsFor("A", 6));

        VectorClock seen = new VectorClock();
        seen.observe("A", 5L);

        assertEquals(List.of(new CharId(6L, "A")),
                targetIds(repository.findAfterVector(docId, seen)));
    }

    @Test
    void emptyVectorReturnsTheWholeHistory() {
        String docId = "doc-empty-vector";
        List<Operation> operations = insertsFor("A", 2);
        saveAll(docId, operations);
        saveAll(docId, insertsFor("B", 2));

        assertEquals(4, repository.findAfterVector(docId, new VectorClock()).size());
        assertEquals(4, repository.findAll(docId).size());
    }

    @Test
    void mergingTheCatchUpMakesTheNextSyncEmpty() {
        String docId = "doc-merge";
        saveAll(docId, insertsFor("A", 5));
        saveAll(docId, insertsFor("B", 3));
        repository.save(docId, Operation.insert(new CharId(4L, "C"), null, 'c'));

        VectorClock seen = new VectorClock();
        seen.observe("A", 5L);

        List<Operation> firstCatchUp = repository.findAfterVector(docId, seen);
        assertEquals(4, firstCatchUp.size(), "B:1..3 and C:4 must all be delivered");

        // Applying the delivered operations advances the vector exactly like a
        // real replica's applyRemote path does.
        for (Operation operation : firstCatchUp) {
            seen.observe(operation.targetId());
        }

        assertTrue(repository.findAfterVector(docId, seen).isEmpty(),
                "after merging the catch-up the replica is fully up to date");

        // merge() must also be able to advance from another replica's vector.
        VectorClock another = new VectorClock();
        another.observe("D", 9L);
        seen.merge(another);
        assertEquals(9L, seen.get("D"));
        assertTrue(repository.findAfterVector(docId, seen).isEmpty());
    }

    /**
     * Exhaustive property over a small domain: for every possible per-site
     * threshold, the vector query must deliver exactly the operations whose
     * site-local Lamport timestamp is above that site's threshold, and merging
     * that result must leave nothing behind. This generalizes the partition
     * scenario above instead of hard-coding one vector.
     */
    @Test
    void everyPerSiteThresholdVectorDeliversExactlyTheUnseenOperations() {
        String docId = "doc-exhaustive";
        List<Operation> all = new ArrayList<>();
        List<Operation> groupA = insertsFor("A", 3);
        List<Operation> groupB = insertsFor("B", 2);
        List<Operation> groupC = insertsFor("C", 4);
        List<Operation> groupD = insertsFor("D", 1);
        all.addAll(groupA);
        all.addAll(groupB);
        all.addAll(groupC);
        all.addAll(groupD);
        saveAll(docId, all);

        // op_log.id is AUTO_INCREMENT, so insertion order is the query's
        // (lamport ASC, id ASC) tie-breaker.
        Map<CharId, Integer> saveOrder = new HashMap<>();
        for (int i = 0; i < all.size(); i++) {
            saveOrder.put(all.get(i).targetId(), i);
        }

        // Insertion order is (lamport ASC, id ASC) for these groups, which is
        // the order the SQL query promises.
        for (int a = 0; a <= 3; a++) {
            for (int b = 0; b <= 2; b++) {
                for (int c = 0; c <= 4; c++) {
                    for (int d = 0; d <= 1; d++) {
                        VectorClock seen = new VectorClock();
                        seen.observe("A", a);
                        seen.observe("B", b);
                        seen.observe("C", c);
                        seen.observe("D", d);

                        List<Operation> expected = all.stream()
                                .filter(op -> op.targetId().lamport() > seen.get(op.targetId().siteId()))
                                .sorted(Comparator
                                        .comparingLong((Operation op) -> op.targetId().lamport())
                                        .thenComparingInt(op -> saveOrder.get(op.targetId())))
                                .collect(Collectors.toList());
                        List<Operation> missing = repository.findAfterVector(docId, seen);
                        assertEquals(targetIds(expected), targetIds(missing),
                                "wrong catch-up for vector " + seen);

                        missing.forEach(op -> seen.observe(op.targetId()));
                        assertTrue(repository.findAfterVector(docId, seen).isEmpty(),
                                "operations left behind after merging " + seen);
                    }
                }
            }
        }
    }

    private void saveAll(String docId, List<Operation> operations) {
        operations.forEach(operation -> repository.save(docId, operation));
    }

    /** Builds a causally chained run of inserts for one site. */
    private static List<Operation> insertsFor(String siteId, int count) {
        List<Operation> operations = new ArrayList<>();
        CharId refId = null;
        for (int i = 1; i <= count; i++) {
            CharId id = new CharId(i, siteId);
            operations.add(Operation.insert(id, refId, (char) ('a' + i - 1)));
            refId = id;
        }
        return operations;
    }

    private static List<CharId> targetIds(List<Operation> operations) {
        return operations.stream()
                .map(Operation::targetId)
                .collect(Collectors.toList());
    }
}
