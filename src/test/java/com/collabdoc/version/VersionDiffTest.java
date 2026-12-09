package com.collabdoc.version;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Pure unit tests for the line-level LCS diff behind
 * {@code GET /api/docs/{docId}/versions/diff}.
 */
class VersionDiffTest {

    @Test
    void identicalContentIsAllEqual() {
        List<DiffLine> lines = VersionService.diffLines("a\nb\nc", "a\nb\nc");

        assertEquals(3, lines.size());
        assertTrue(lines.stream().allMatch(line -> DiffLine.EQUAL.equals(line.type())));
        assertEquals("a", lines.get(0).text());
        assertEquals("c", lines.get(2).text());
    }

    @Test
    void changedMiddleLineIsRemovedThenAdded() {
        List<DiffLine> lines = VersionService.diffLines("a\nb\nc", "a\nx\nc");

        assertEquals(List.of(
                DiffLine.equal("a"),
                DiffLine.remove("b"),
                DiffLine.add("x"),
                DiffLine.equal("c")), lines);
    }

    @Test
    void appendedLineIsReportedAsAdd() {
        List<DiffLine> lines = VersionService.diffLines("a", "a\nb");

        assertEquals(List.of(DiffLine.equal("a"), DiffLine.add("b")), lines);
    }

    @Test
    void deletingEverythingIsReportedAsRemoves() {
        List<DiffLine> lines = VersionService.diffLines("a\nb", "");

        assertEquals(List.of(DiffLine.remove("a"), DiffLine.remove("b")), lines);
    }

    @Test
    void singleLineChangeCountsOneAdditionAndOneDeletion() {
        List<DiffLine> lines = VersionService.diffLines("hello", "hello world");

        long additions = lines.stream().filter(l -> DiffLine.ADD.equals(l.type())).count();
        long deletions = lines.stream().filter(l -> DiffLine.REMOVE.equals(l.type())).count();
        assertEquals(1, additions);
        assertEquals(1, deletions);
    }
}
