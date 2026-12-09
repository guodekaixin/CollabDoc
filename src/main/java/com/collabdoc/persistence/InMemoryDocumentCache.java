package com.collabdoc.persistence;

import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.stereotype.Component;

/**
 * Default cache used when no external (for example Redis) cache bean is
 * configured.  It is process-local and only caches snapshots that actually
 * exist; a miss always falls through to the database.
 */
@Component
public class InMemoryDocumentCache implements DocumentCache {

    private final ConcurrentHashMap<String, Snapshot> snapshots = new ConcurrentHashMap<>();

    @Override
    public Optional<Snapshot> get(String docId) {
        return Optional.ofNullable(snapshots.get(docId));
    }

    @Override
    public void put(String docId, Snapshot snapshot) {
        snapshots.put(docId, snapshot);
    }

    @Override
    public void evict(String docId) {
        snapshots.remove(docId);
    }
}
