package com.collabdoc.persistence;

/**
 * A stored checkpoint of a document.
 *
 * @param content the value returned by {@code RgaDocument.content()} when the
 *                snapshot was taken
 * @param opCount the number of entries in {@code op_log} at that moment
 */
public record Snapshot(String content, int opCount) {
}
