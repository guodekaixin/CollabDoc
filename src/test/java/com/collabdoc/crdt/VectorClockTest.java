package com.collabdoc.crdt;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Map;
import org.junit.jupiter.api.Test;

class VectorClockTest {

    @Test
    void incrementCountsIndependentlyPerSite() {
        VectorClock clock = new VectorClock();

        assertEquals(1L, clock.increment("A"));
        assertEquals(2L, clock.increment("A"));
        assertEquals(1L, clock.increment("B"));

        assertEquals(2L, clock.get("A"));
        assertEquals(1L, clock.get("B"));
        assertEquals(0L, clock.get("C"), "an unseen site is at Lamport 0");
        assertEquals(2, clock.size());
    }

    @Test
    void observeKeepsTheHighestLamportAndNeverMovesBackwards() {
        VectorClock clock = new VectorClock();

        clock.observe(new CharId(4L, "C"));
        clock.observe("C", 2L);
        assertEquals(4L, clock.get("C"));

        clock.observe(new CharId(7L, "C"));
        assertEquals(7L, clock.get("C"));
        assertEquals(0L, clock.get("A"));
    }

    @Test
    void mergeTakesTheMaximumForEverySiteWithoutMutatingTheOtherClock() {
        VectorClock left = new VectorClock(Map.of("A", 5L, "B", 2L));
        VectorClock right = new VectorClock(Map.of("A", 3L, "B", 9L, "C", 4L));

        assertSame(left, left.merge(right), "merge returns this for chaining");

        assertEquals(5L, left.get("A"));
        assertEquals(9L, left.get("B"));
        assertEquals(4L, left.get("C"));
        assertEquals(3L, right.get("A"), "the merged clock must stay untouched");
    }

    @Test
    void queryStringIsSortedAndRoundTrips() {
        VectorClock clock = new VectorClock();
        clock.observe("B", 3L);
        clock.observe("A", 5L);

        assertEquals("A:5,B:3", clock.toQueryString());
        assertEquals(clock, VectorClock.parse(clock.toQueryString()));
        assertEquals("A:5,B:3", VectorClock.parse("A:5,B:3").toQueryString());
    }

    @Test
    void parseToleratesBlankInputAndWhitespace() {
        assertTrue(VectorClock.parse(null).isEmpty());
        assertTrue(VectorClock.parse("").isEmpty());
        assertTrue(VectorClock.parse("   ").isEmpty());

        VectorClock parsed = VectorClock.parse(" A:5 , B:3 ,");
        assertEquals(5L, parsed.get("A"));
        assertEquals(3L, parsed.get("B"));
        assertEquals("A:5,B:3", parsed.toQueryString());
    }

    @Test
    void parseRejectsMalformedEntries() {
        assertThrows(IllegalArgumentException.class, () -> VectorClock.parse("A"));
        assertThrows(IllegalArgumentException.class, () -> VectorClock.parse(":5"));
        assertThrows(IllegalArgumentException.class, () -> VectorClock.parse("A:"));
        assertThrows(IllegalArgumentException.class, () -> VectorClock.parse("A:x"));
        assertThrows(IllegalArgumentException.class, () -> VectorClock.parse("A:-1"));
    }

    @Test
    void copyIsIndependentFromTheOriginal() {
        VectorClock original = new VectorClock();
        original.observe("A", 5L);

        VectorClock copy = new VectorClock(original);
        copy.increment("A");
        copy.observe("C", 4L);

        assertEquals(5L, original.get("A"));
        assertEquals(0L, original.get("C"));
        assertEquals(6L, copy.get("A"));
    }

    @Test
    void equalityIsBasedOnThePerSiteValues() {
        VectorClock first = VectorClock.parse("A:5,B:3");
        VectorClock second = new VectorClock();
        second.observe("B", 3L);
        second.observe("A", 5L);

        assertEquals(first, second);
        assertEquals(first.hashCode(), second.hashCode());

        second.increment("B");
        assertNotEquals(first, second);
    }
}
