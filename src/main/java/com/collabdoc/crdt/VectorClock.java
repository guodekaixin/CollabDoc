package com.collabdoc.crdt;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.StringJoiner;
import java.util.TreeMap;

/**
 * Per-site logical clocks describing which operations a replica has seen.
 *
 * <p>A single Lamport timestamp is not enough to resume an interrupted sync:
 * if replica A has seen Lamport 5 from itself and replica C, while partitioned,
 * produced an operation with Lamport 4, then {@code findAfter(docId, 5)} would
 * never return C's operation. A version vector records the highest Lamport
 * timestamp <em>per site</em>, so catch-up can compare every site's progress
 * independently and recover operations that are numerically "old" but were
 * never delivered.</p>
 *
 * <p>The query-string form is {@code site:lamport,site:lamport}, sorted by
 * site id so that equal clocks always serialize identically. Site ids must not
 * contain {@code ':'} or {@code ','}.</p>
 *
 * <p>All access is synchronized, so an instance may be shared between the
 * handshake thread and the WebSocket/room threads. Methods that merge another
 * clock take a snapshot of it first and never hold two clock locks at once.</p>
 */
public final class VectorClock {

    /** Sorted so that {@link #toQueryString()} is deterministic. */
    private final Map<String, Long> sites = new TreeMap<>();

    public VectorClock() {
    }

    /**
     * Copy constructor.
     */
    public VectorClock(VectorClock other) {
        Objects.requireNonNull(other, "other");
        merge(other);
    }

    /**
     * Creates a clock from explicit per-site Lamport values.
     */
    public VectorClock(Map<String, Long> initialSites) {
        Objects.requireNonNull(initialSites, "initialSites");
        initialSites.forEach(this::observe);
    }

    /**
     * Advances {@code siteId}'s local clock by one and returns the new value.
     */
    public synchronized long increment(String siteId) {
        requireSiteId(siteId);
        long next = sites.getOrDefault(siteId, 0L) + 1L;
        sites.put(siteId, next);
        return next;
    }

    /**
     * Records that an operation identified by {@code id} has been observed.
     */
    public synchronized void observe(CharId id) {
        Objects.requireNonNull(id, "id");
        observe(id.siteId(), id.lamport());
    }

    /**
     * Records that {@code lamport} from {@code siteId} has been observed.
     * Observing an older value never moves the clock backwards.
     */
    public synchronized void observe(String siteId, long lamport) {
        requireSiteId(siteId);
        if (lamport < 0L) {
            throw new IllegalArgumentException("lamport must not be negative: " + lamport);
        }
        sites.merge(siteId, lamport, Math::max);
    }

    /**
     * @return the highest observed Lamport timestamp for {@code siteId}, or
     *         {@code 0} when that site has never been observed
     */
    public synchronized long get(String siteId) {
        requireSiteId(siteId);
        return sites.getOrDefault(siteId, 0L);
    }

    /**
     * Merges {@code other} into this clock, taking the maximum per site.
     * {@code other} is not modified.
     *
     * @return {@code this}, for chaining
     */
    public VectorClock merge(VectorClock other) {
        Objects.requireNonNull(other, "other");
        // Snapshot outside this clock's monitor: concurrently calling
        // a.merge(b) and b.merge(a) must not deadlock.
        Map<String, Long> incoming = other.asMap();
        applyMaximum(incoming);
        return this;
    }

    private synchronized void applyMaximum(Map<String, Long> incoming) {
        incoming.forEach((siteId, lamport) -> sites.merge(siteId, lamport, Math::max));
    }

    /**
     * @return an immutable snapshot of the per-site clocks
     */
    public synchronized Map<String, Long> asMap() {
        return Collections.unmodifiableMap(new LinkedHashMap<>(sites));
    }

    public synchronized boolean isEmpty() {
        return sites.isEmpty();
    }

    public synchronized int size() {
        return sites.size();
    }

    /**
     * Serializes this clock for a URL query parameter as
     * {@code site:lamport,site:lamport}, ordered by site id.
     */
    public synchronized String toQueryString() {
        StringJoiner joiner = new StringJoiner(",");
        sites.forEach((siteId, lamport) -> joiner.add(siteId + ":" + lamport));
        return joiner.toString();
    }

    /**
     * Parses the {@link #toQueryString()} representation. An empty or blank
     * string yields an empty clock. Entries are {@code site:lamport}; blank
     * entries produced by a trailing comma are ignored.
     *
     * @throws IllegalArgumentException when an entry has no site, no Lamport
     *         value, or a non-numeric/negative Lamport value
     */
    public static VectorClock parse(String value) {
        VectorClock clock = new VectorClock();
        if (value == null || value.isBlank()) {
            return clock;
        }
        for (String rawEntry : value.split(",")) {
            String entry = rawEntry.trim();
            if (entry.isEmpty()) {
                continue;
            }
            int separator = entry.lastIndexOf(':');
            if (separator <= 0 || separator == entry.length() - 1) {
                throw new IllegalArgumentException("Malformed vector clock entry: " + entry);
            }
            String siteId = entry.substring(0, separator);
            long lamport;
            try {
                lamport = Long.parseLong(entry.substring(separator + 1).trim());
            } catch (NumberFormatException e) {
                throw new IllegalArgumentException(
                        "Malformed vector clock entry: " + entry, e);
            }
            if (lamport < 0L) {
                throw new IllegalArgumentException("Negative Lamport timestamp: " + entry);
            }
            clock.observe(siteId, lamport);
        }
        return clock;
    }

    private static void requireSiteId(String siteId) {
        if (siteId == null || siteId.isBlank()) {
            throw new IllegalArgumentException("siteId must not be blank");
        }
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof VectorClock that)) {
            return false;
        }
        // Take both snapshots one at a time; never hold two clock monitors.
        Map<String, Long> mine = this.asMap();
        Map<String, Long> theirs = that.asMap();
        return mine.equals(theirs);
    }

    @Override
    public synchronized int hashCode() {
        return sites.hashCode();
    }

    @Override
    public synchronized String toString() {
        return toQueryString();
    }
}
