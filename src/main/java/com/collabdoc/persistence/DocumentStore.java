package com.collabdoc.persistence;

import com.collabdoc.crdt.Operation;
import com.collabdoc.crdt.RgaDocument;
import com.collabdoc.crdt.VectorClock;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * Durable storage facade for collaborative documents.
 *
 * <p>Every accepted operation is appended to {@code op_log}.  After each full
 * block of {@value #DEFAULT_SNAPSHOT_INTERVAL} operations a checkpoint of the
 * visible content is written to {@code doc_snapshot}.  {@link #restore(String)}
 * reconstructs a server-side replica from the log.</p>
 *
 * <p>The cache is strictly optional: failures from the cache are logged and
 * the database path is used instead.</p>
 */
@Component
public class DocumentStore {

    public static final int DEFAULT_SNAPSHOT_INTERVAL = 100;

    private static final Logger log = LoggerFactory.getLogger(DocumentStore.class);

    private final OpLogRepository opLogRepository;
    private final SnapshotRepository snapshotRepository;
    private final DocumentCache cache;
    private final int snapshotInterval;

    @Autowired
    public DocumentStore(OpLogRepository opLogRepository,
                         SnapshotRepository snapshotRepository,
                         DocumentCache cache) {
        this(opLogRepository, snapshotRepository, cache, DEFAULT_SNAPSHOT_INTERVAL);
    }

    DocumentStore(OpLogRepository opLogRepository,
                  SnapshotRepository snapshotRepository,
                  DocumentCache cache,
                  int snapshotInterval) {
        this.opLogRepository = Objects.requireNonNull(opLogRepository, "opLogRepository");
        this.snapshotRepository = Objects.requireNonNull(snapshotRepository, "snapshotRepository");
        this.cache = (cache == null) ? DocumentCache.NO_OP : cache;
        if (snapshotInterval <= 0) {
            throw new IllegalArgumentException("snapshotInterval must be positive");
        }
        this.snapshotInterval = snapshotInterval;
    }

    /**
     * Persists one operation.  Every {@code snapshotInterval} operations the
     * document is checkpointed, overwriting the previous snapshot.
     */
    public synchronized void onOperation(String docId, Operation operation) {
        Objects.requireNonNull(docId, "docId");
        Objects.requireNonNull(operation, "operation");
        opLogRepository.save(docId, operation);

        long opCount = opLogRepository.count(docId);
        if (opCount > 0 && opCount % snapshotInterval == 0) {
            String content = replay(docId).content();
            saveSnapshot(docId, content, (int) opCount);
        }
    }

    /**
     * Returns the operations a client with {@code lastLamport} has not seen.
     */
    public List<Operation> findAfter(String docId, long lastLamport) {
        return opLogRepository.findAfter(docId, lastLamport);
    }

    /**
     * Returns the operations a client represented by {@code seen} is missing.
     *
     * <p>This is the partition-safe counterpart of
     * {@link #findAfter(String, long)}: progress is tracked per site, so an
     * operation from a site the client has not heard of is returned even when
     * its Lamport timestamp is below the client's global high-water mark.</p>
     */
    public List<Operation> findAfterVector(String docId, VectorClock seen) {
        return opLogRepository.findAfterVector(docId, seen);
    }

    /**
     * Rebuilds the authoritative replica for {@code docId}.
     *
     * <p>The snapshot is loaded first.  However, a snapshot stores only the
     * visible text ({@code RgaDocument.content()}), not the character ids and
     * tombstones that a live RGA needs in order to place future operations, so
     * the replica is rebuilt by replaying the complete operation log through
     * {@link RgaDocument#applyRemote(Operation)}.  The snapshot is compared
     * against the replayed content and a warning is logged if they diverge.</p>
     *
     * @return a replica owned by the server, or an empty document when the
     *         document has no stored history
     */
    public RgaDocument restore(String docId) {
        Objects.requireNonNull(docId, "docId");
        Optional<Snapshot> snapshot = loadSnapshot(docId);
        RgaDocument document = replay(docId);
        snapshot.ifPresent(stored -> {
            if (!Objects.equals(stored.content(), document.content())) {
                log.warn("Snapshot for {} is inconsistent with its operation log "
                        + "(snapshot opCount={}, replayed content length={})",
                        docId, stored.opCount(), document.visibleChars());
            }
        });
        return document;
    }

    /**
     * Replays the full log into a fresh server replica.
     */
    private RgaDocument replay(String docId) {
        RgaDocument document = new RgaDocument("SERVER");
        for (Operation operation : opLogRepository.findAll(docId)) {
            document.applyRemote(operation);
        }
        return document;
    }

    private Optional<Snapshot> loadSnapshot(String docId) {
        try {
            Optional<Snapshot> cached = cache.get(docId);
            if (cached.isPresent()) {
                return cached;
            }
        } catch (RuntimeException e) {
            log.warn("Document cache read failed for {}; falling back to database: {}",
                    docId, e.getMessage());
        }

        Optional<Snapshot> stored = snapshotRepository.load(docId);
        stored.ifPresent(snapshot -> {
            try {
                cache.put(docId, snapshot);
            } catch (RuntimeException e) {
                log.warn("Document cache write failed for {}; continuing without cache: {}",
                        docId, e.getMessage());
            }
        });
        return stored;
    }

    private void saveSnapshot(String docId, String content, int opCount) {
        snapshotRepository.save(docId, content, opCount);
        try {
            cache.put(docId, new Snapshot(content, opCount));
        } catch (RuntimeException e) {
            log.warn("Document cache write failed for {}; snapshot is still durable: {}",
                    docId, e.getMessage());
        }
    }
}
