package com.collabdoc.persistence;

import java.util.Optional;

/**
 * Optional read-through cache for document snapshots.
 *
 * <p>The persistence layer never depends on a cache being available.  A
 * deployment may supply a Redis-backed implementation (or any other external
 * cache); when the cache is absent or a cache call fails, {@link DocumentStore}
 * transparently reads and writes the database instead, so the main
 * collaborative flow is never blocked by cache infrastructure.</p>
 */
public interface DocumentCache {

    /** A cache that never stores anything, used when no cache is configured. */
    DocumentCache NO_OP = new DocumentCache() {
        @Override
        public Optional<Snapshot> get(String docId) {
            return Optional.empty();
        }

        @Override
        public void put(String docId, Snapshot snapshot) {
            // Nothing to cache.
        }

        @Override
        public void evict(String docId) {
            // Nothing to evict.
        }
    };

    Optional<Snapshot> get(String docId);

    void put(String docId, Snapshot snapshot);

    void evict(String docId);
}
