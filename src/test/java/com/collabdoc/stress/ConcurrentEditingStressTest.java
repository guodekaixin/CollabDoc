package com.collabdoc.stress;

import static org.assertj.core.api.Assertions.assertThat;

import com.collabdoc.crdt.CharId;
import com.collabdoc.crdt.Operation;
import com.collabdoc.crdt.RgaDocument;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Random;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

/**
 * Deterministic concurrency stress test for the RGA core.
 *
 * <p>Ten replicas type concurrently, each inserting {@value #INSERTS_PER_CLIENT}
 * characters and then deleting every tenth one. The complete operation set is
 * then cross-applied to ten replicas. The test asserts full convergence and
 * reports merge time, throughput and the tombstone-to-visible memory ratio.</p>
 *
 * <p>Determinism: each client's characters come from a fixed per-site seed and
 * every merge order is a fixed interleaving, so the final document and all
 * assertions are identical on every run. Only the printed timings vary; they
 * are reported as a median over {@value #MEASURED_ROUNDS} rounds after one
 * discarded warmup round, and are never asserted.</p>
 */
class ConcurrentEditingStressTest {

    private static final int CLIENT_COUNT = 10;
    private static final int INSERTS_PER_CLIENT = 100;
    private static final int DELETE_EVERY = 10;
    private static final int DELETES_PER_CLIENT = INSERTS_PER_CLIENT / DELETE_EVERY;
    private static final long BASE_SEED = 20261209L;
    private static final int MEASURED_ROUNDS = 5;

    @Test
    void tenConcurrentClientsConvergeUnderCrossApplication() throws Exception {
        List<List<Operation>> operationsByClient = generateConcurrently();
        List<List<Operation>> mergeOrders = buildMergeOrders(operationsByClient);

        int totalOperations = operationsByClient.stream().mapToInt(List::size).sum();
        assertThat(totalOperations).isEqualTo(
                CLIENT_COUNT * (INSERTS_PER_CLIENT + DELETES_PER_CLIENT));
        long appliedOperations = (long) totalOperations * CLIENT_COUNT;

        // One discarded warmup round so JIT compilation does not dominate the
        // first measured round.
        mergeAll(operationsByClient, mergeOrders);

        double[] roundMillis = new double[MEASURED_ROUNDS];
        List<RgaDocument> replicas = null;
        for (int round = 0; round < MEASURED_ROUNDS; round++) {
            MergeResult result = mergeAll(operationsByClient, mergeOrders);
            roundMillis[round] = result.millis();
            replicas = result.replicas();
        }

        double[] sorted = roundMillis.clone();
        Arrays.sort(sorted);
        double medianMillis = sorted[MEASURED_ROUNDS / 2];
        double operationsPerSecond = appliedOperations / (medianMillis / 1000.0);

        // ---- Convergence: every replica must be byte-for-byte identical ----
        String expected = replicas.get(0).content();
        int expectedVisible = CLIENT_COUNT * (INSERTS_PER_CLIENT - DELETES_PER_CLIENT);
        assertThat(expected).hasSize(expectedVisible);
        for (RgaDocument replica : replicas) {
            assertThat(replica.content()).isEqualTo(expected);
            assertThat(replica.visibleChars()).isEqualTo(expectedVisible);
            assertThat(replica.totalChars()).isEqualTo(CLIENT_COUNT * INSERTS_PER_CLIENT);
            assertThat(replica.pendingOperationCount()).isZero();
        }

        RgaDocument sample = replicas.get(0);
        int totalChars = sample.totalChars();
        int visibleChars = sample.visibleChars();
        int tombstones = totalChars - visibleChars;
        double memoryRatio = (double) totalChars / visibleChars;

        System.out.println();
        System.out.println("================ CollabDoc stress test ================");
        System.out.printf(Locale.ROOT,
                "Config        : %d concurrent clients x %d inserts + %d deletes/client%n",
                CLIENT_COUNT, INSERTS_PER_CLIENT, DELETES_PER_CLIENT);
        System.out.printf(Locale.ROOT,
                "Operations    : %d total (%d INSERT + %d DELETE)%n",
                totalOperations,
                CLIENT_COUNT * INSERTS_PER_CLIENT,
                CLIENT_COUNT * DELETES_PER_CLIENT);
        System.out.printf(Locale.ROOT,
                "Merge calls   : %d applyRemote (%d replicas x %d ops, own ops replayed idempotently)%n",
                appliedOperations, CLIENT_COUNT, totalOperations);
        System.out.printf(Locale.ROOT,
                "Merge time    : %.3f ms (median of %d rounds; min %.3f, max %.3f)%n",
                medianMillis, MEASURED_ROUNDS, sorted[0], sorted[MEASURED_ROUNDS - 1]);
        System.out.printf(Locale.ROOT,
                "Throughput    : %,.0f ops/s (median)%n", operationsPerSecond);
        System.out.printf(Locale.ROOT,
                "Convergence   : %d/%d replicas content() identical, length %d%n",
                CLIENT_COUNT, CLIENT_COUNT, expected.length());
        System.out.printf(Locale.ROOT,
                "Memory (RGA)  : totalChars=%d, visibleChars=%d, tombstones=%d, ratio=%.3f%n",
                totalChars, visibleChars, tombstones, memoryRatio);
        System.out.println("========================================================");
        System.out.println();
    }

    /**
     * Runs the ten clients on real threads behind a start gate so their local
     * edit phases overlap, while keeping every client's operation sequence
     * deterministic through a fixed per-site seed.
     */
    private static List<List<Operation>> generateConcurrently() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(CLIENT_COUNT);
        CountDownLatch ready = new CountDownLatch(CLIENT_COUNT);
        CountDownLatch start = new CountDownLatch(1);
        List<Future<List<Operation>>> futures = new ArrayList<>(CLIENT_COUNT);

        try {
            for (int clientIndex = 0; clientIndex < CLIENT_COUNT; clientIndex++) {
                int index = clientIndex;
                futures.add(pool.submit(() -> {
                    ready.countDown();
                    start.await();
                    return editLocally(index);
                }));
            }
            ready.await(10, TimeUnit.SECONDS);
            start.countDown();

            List<List<Operation>> operationsByClient = new ArrayList<>(CLIENT_COUNT);
            for (Future<List<Operation>> future : futures) {
                operationsByClient.add(future.get(30, TimeUnit.SECONDS));
            }
            return operationsByClient;
        } finally {
            pool.shutdownNow();
        }
    }

    /**
     * One client's local edit phase: a chain of inserts followed by deletes of
     * every tenth character. Characters are chosen from a fixed seed, so this
     * history is identical on every run.
     */
    private static List<Operation> editLocally(int clientIndex) {
        String siteId = String.format(Locale.ROOT, "client-%02d", clientIndex);
        RgaDocument document = new RgaDocument(siteId);
        Random random = new Random(BASE_SEED + clientIndex);

        List<Operation> operations =
                new ArrayList<>(INSERTS_PER_CLIENT + DELETES_PER_CLIENT);
        List<CharId> insertedIds = new ArrayList<>(INSERTS_PER_CLIENT);

        CharId reference = null;
        for (int i = 0; i < INSERTS_PER_CLIENT; i++) {
            char value = (char) ('a' + random.nextInt(26));
            CharId id = document.localInsert(value, reference);
            operations.add(Operation.insert(id, reference, value));
            insertedIds.add(id);
            reference = id;
        }

        for (int i = DELETE_EVERY - 1; i < INSERTS_PER_CLIENT; i += DELETE_EVERY) {
            CharId targetId = insertedIds.get(i);
            document.localDelete(targetId);
            operations.add(Operation.delete(targetId));
        }

        return List.copyOf(operations);
    }

    /**
     * Builds ten fresh replicas (each seeded with its own client history) and
     * cross-applies the full operation set. Only the cross-application loop is
     * measured.
     */
    private static MergeResult mergeAll(List<List<Operation>> operationsByClient,
                                        List<List<Operation>> mergeOrders) {
        List<RgaDocument> replicas = new ArrayList<>(CLIENT_COUNT);
        for (int replicaIndex = 0; replicaIndex < CLIENT_COUNT; replicaIndex++) {
            RgaDocument replica =
                    new RgaDocument(String.format(Locale.ROOT, "replica-%02d", replicaIndex));
            for (Operation ownOperation : operationsByClient.get(replicaIndex)) {
                replica.applyRemote(ownOperation);
            }
            replicas.add(replica);
        }

        long start = System.nanoTime();
        for (int replicaIndex = 0; replicaIndex < CLIENT_COUNT; replicaIndex++) {
            RgaDocument replica = replicas.get(replicaIndex);
            for (Operation operation : mergeOrders.get(replicaIndex)) {
                replica.applyRemote(operation);
            }
        }
        long elapsedNanos = System.nanoTime() - start;
        return new MergeResult(replicas, elapsedNanos / 1_000_000.0);
    }

    /**
     * Builds one deterministic cross-application order per replica. Operations
     * are interleaved round-robin across clients with a per-replica starting
     * offset, and each client's own order is preserved, so references are
     * always available when an operation is applied.
     */
    private static List<List<Operation>> buildMergeOrders(
            List<List<Operation>> operationsByClient) {
        int longest = operationsByClient.stream().mapToInt(List::size).max().orElse(0);
        List<List<Operation>> orders = new ArrayList<>(CLIENT_COUNT);

        for (int replicaIndex = 0; replicaIndex < CLIENT_COUNT; replicaIndex++) {
            List<Operation> order =
                    new ArrayList<>(CLIENT_COUNT * operationsByClient.get(0).size());
            for (int position = 0; position < longest; position++) {
                for (int step = 0; step < CLIENT_COUNT; step++) {
                    int clientIndex = (step + replicaIndex) % CLIENT_COUNT;
                    List<Operation> clientOperations = operationsByClient.get(clientIndex);
                    if (position < clientOperations.size()) {
                        order.add(clientOperations.get(position));
                    }
                }
            }
            orders.add(order);
        }
        return orders;
    }

    private record MergeResult(List<RgaDocument> replicas, double millis) {
    }
}
