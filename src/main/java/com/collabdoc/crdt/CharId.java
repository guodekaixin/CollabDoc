package com.collabdoc.crdt;

/**
 * Globally unique identifier of a character in an RGA replica.
 *
 * <p>The total order is: Lamport timestamp first, then {@code siteId}
 * lexicographically. This order is identical on every replica and is what
 * makes concurrent insertions at the same position converge.</p>
 */
public record CharId(long lamport, String siteId) implements Comparable<CharId> {

    @Override
    public int compareTo(CharId other) {
        int byLamport = Long.compare(this.lamport, other.lamport);
        if (byLamport != 0) {
            return byLamport;
        }
        return this.siteId.compareTo(other.siteId);
    }
}
