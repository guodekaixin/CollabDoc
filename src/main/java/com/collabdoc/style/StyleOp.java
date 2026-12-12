package com.collabdoc.style;

import java.math.BigDecimal;
import java.util.Set;

/**
 * One character-style assignment.
 *
 * <p>{@code targetLamport}/{@code targetSiteId} address the CRDT character the
 * style applies to, exactly like a comment anchor.  {@code lamport}/{@code
 * siteId} are the writing replica's clock and identify the write itself: when
 * two replicas disagree about the same (character, attribute) the higher
 * Lamport wins, and an equal Lamport is broken by the lexicographically larger
 * site id.</p>
 *
 * <p>A record is constructed for every inbound frame and HTTP body, so the
 * compact constructor enforces the attribute/value contract.  Invalid input
 * therefore fails before it can reach the database, whichever transport it
 * arrived on.</p>
 */
public record StyleOp(
        String docId,
        long targetLamport,
        String targetSiteId,
        String attr,
        String value,
        long lamport,
        String siteId) {

    /** Upper bound for a stored/transported style value. */
    public static final int MAX_VALUE_LENGTH = 64;

    /** Every attribute a client may set. */
    public static final Set<String> ATTRS = Set.of(
            "bold",
            "italic",
            "underline",
            "fontSize",
            "color",
            "paragraph.align",
            "paragraph.indent",
            "paragraph.spaceBefore",
            "paragraph.spaceAfter",
            "paragraph.lineHeight");

    private static final Set<String> BOOLEAN_ATTRS = Set.of("bold", "italic", "underline");
    private static final Set<String> ALIGN_VALUES = Set.of("left", "center", "right", "justify");

    public StyleOp {
        if (attr == null || !ATTRS.contains(attr)) {
            throw new StyleValidationException("unsupported style attribute: " + attr);
        }
        if (value == null || value.isBlank()) {
            throw new StyleValidationException("style value is required");
        }
        value = value.trim();
        if (value.length() > MAX_VALUE_LENGTH) {
            throw new StyleValidationException(
                    "style value must be at most " + MAX_VALUE_LENGTH + " characters");
        }
        validateValue(attr, value);
    }

    private static void validateValue(String attr, String value) {
        if (BOOLEAN_ATTRS.contains(attr)) {
            if (!"true".equals(value) && !"false".equals(value)) {
                throw new StyleValidationException(
                        attr + " must be \"true\" or \"false\"");
            }
            return;
        }
        switch (attr) {
            case "fontSize" -> requireNumber(attr, value, 8, 72);
            case "color" -> {
                if (!value.matches("#[0-9a-fA-F]{6}")) {
                    throw new StyleValidationException(
                            "color must match #RRGGBB");
                }
            }
            case "paragraph.align" -> {
                if (!ALIGN_VALUES.contains(value)) {
                    throw new StyleValidationException(
                            "paragraph.align must be one of left, center, right, justify");
                }
            }
            case "paragraph.indent" -> requireInteger(attr, value, 0, 10);
            case "paragraph.spaceBefore", "paragraph.spaceAfter" ->
                    requireInteger(attr, value, 0, 100);
            case "paragraph.lineHeight" -> requireNumber(attr, value, 1, 3);
            default -> throw new StyleValidationException("unsupported style attribute: " + attr);
        }
    }

    private static void requireNumber(String attr, String value, double min, double max) {
        BigDecimal number;
        try {
            number = new BigDecimal(value);
        } catch (NumberFormatException e) {
            throw new StyleValidationException(
                    attr + " must be a number between " + format(min) + " and " + format(max));
        }
        double parsed = number.doubleValue();
        if (parsed < min || parsed > max) {
            throw new StyleValidationException(
                    attr + " must be between " + format(min) + " and " + format(max));
        }
    }

    private static void requireInteger(String attr, String value, int min, int max) {
        int parsed;
        try {
            parsed = Integer.parseInt(value);
        } catch (NumberFormatException e) {
            throw new StyleValidationException(
                    attr + " must be an integer between " + min + " and " + max);
        }
        if (parsed < min || parsed > max) {
            throw new StyleValidationException(
                    attr + " must be between " + min + " and " + max);
        }
    }

    private static String format(double value) {
        return (value == Math.rint(value)) ? String.valueOf((long) value) : String.valueOf(value);
    }
}
