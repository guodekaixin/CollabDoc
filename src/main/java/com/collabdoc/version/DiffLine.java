package com.collabdoc.version;

/**
 * One line of a line-level version diff.
 *
 * @param type {@code "equal"}, {@code "add"} or {@code "remove"}
 * @param text the line's text, without its trailing newline
 */
public record DiffLine(String type, String text) {

    public static final String EQUAL = "equal";
    public static final String ADD = "add";
    public static final String REMOVE = "remove";

    public static DiffLine equal(String text) {
        return new DiffLine(EQUAL, text);
    }

    public static DiffLine add(String text) {
        return new DiffLine(ADD, text);
    }

    public static DiffLine remove(String text) {
        return new DiffLine(REMOVE, text);
    }
}
