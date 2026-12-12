package com.collabdoc.style;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * Reads and writes the per-character style table.
 *
 * <p>Styles are a last-writer-wins register per (character, attribute).  The
 * stored row also carries the winning write's clock ({@code op_lamport},
 * {@code op_site_id}); an incoming operation replaces it only when its
 * {@code (lamport, siteId)} pair is strictly greater, with the site id compared
 * lexicographically for equal Lamports.  A stale write is a no-op rather than
 * an error, which is what makes replayed and out-of-order deliveries safe.</p>
 *
 * <p>{@link #apply(StyleOp)} is {@code synchronized}: the check-then-write pair
 * must not interleave on this instance, otherwise two concurrent writers could
 * both see the old row and the loser could overwrite the winner.</p>
 */
@Service
public class StyleService {

    private final JdbcTemplate jdbcTemplate;

    public StyleService(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    /**
     * Applies one style operation, keeping it only when it is newer than the
     * row already stored for the same (document, character, attribute).
     *
     * @throws StyleValidationException when the operation lacks an address or
     *         carries an invalid attribute/value
     */
    public synchronized void apply(StyleOp op) {
        requireAddress(op);

        List<Winner> existing = jdbcTemplate.query(
                "SELECT op_lamport, op_site_id FROM char_style"
                        + " WHERE doc_id = ? AND target_lamport = ? AND target_site_id = ?"
                        + " AND attr = ?",
                (rs, rowNum) -> new Winner(rs.getLong("op_lamport"), rs.getString("op_site_id")),
                op.docId(), op.targetLamport(), op.targetSiteId(), op.attr());

        if (existing.isEmpty()) {
            jdbcTemplate.update(
                    "INSERT INTO char_style"
                            + " (doc_id, target_lamport, target_site_id, attr, `value`,"
                            + " op_lamport, op_site_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    op.docId(), op.targetLamport(), op.targetSiteId(), op.attr(),
                    op.value(), op.lamport(), op.siteId());
            return;
        }

        if (!isNewer(op, existing.get(0))) {
            return;
        }
        jdbcTemplate.update(
                "UPDATE char_style SET `value` = ?, op_lamport = ?, op_site_id = ?"
                        + " WHERE doc_id = ? AND target_lamport = ? AND target_site_id = ?"
                        + " AND attr = ?",
                op.value(), op.lamport(), op.siteId(), op.docId(), op.targetLamport(),
                op.targetSiteId(), op.attr());
    }

    /**
     * Returns every winning style row of the document, ordered by character
     * position and then attribute.
     */
    public List<StyleOp> styles(String docId) {
        return jdbcTemplate.query(
                "SELECT doc_id, target_lamport, target_site_id, attr, `value`,"
                        + " op_lamport, op_site_id FROM char_style"
                        + " WHERE doc_id = ?"
                        + " ORDER BY target_lamport, target_site_id, attr",
                (rs, rowNum) -> new StyleOp(
                        rs.getString("doc_id"),
                        rs.getLong("target_lamport"),
                        rs.getString("target_site_id"),
                        rs.getString("attr"),
                        rs.getString("value"),
                        rs.getLong("op_lamport"),
                        rs.getString("op_site_id")),
                docId);
    }

    /**
     * Returns the effective style of one character as an attribute-to-value
     * map.  Only winning values are stored, so the map contains one entry per
     * attribute that was ever set on the character.
     */
    public Map<String, String> effectiveFor(String docId, long targetLamport, String targetSiteId) {
        List<AttributeValue> rows = jdbcTemplate.query(
                "SELECT attr, `value` FROM char_style"
                        + " WHERE doc_id = ? AND target_lamport = ? AND target_site_id = ?"
                        + " ORDER BY attr",
                (rs, rowNum) -> new AttributeValue(
                        rs.getString("attr"), rs.getString("value")),
                docId, targetLamport, targetSiteId);
        Map<String, String> effective = new LinkedHashMap<>();
        for (AttributeValue row : rows) {
            effective.put(row.attr(), row.value());
        }
        return effective;
    }

    private static boolean isNewer(StyleOp op, Winner current) {
        if (op.lamport() != current.lamport()) {
            return op.lamport() > current.lamport();
        }
        return siteIdOf(op.siteId()).compareTo(siteIdOf(current.siteId())) > 0;
    }

    private static String siteIdOf(String siteId) {
        return (siteId == null) ? "" : siteId;
    }

    private static void requireAddress(StyleOp op) {
        if (op == null) {
            throw new StyleValidationException("style operation is required");
        }
        if (op.docId() == null || op.docId().isBlank()) {
            throw new StyleValidationException("docId is required");
        }
        if (op.targetSiteId() == null || op.targetSiteId().isBlank()) {
            throw new StyleValidationException("targetSiteId is required");
        }
        if (op.siteId() == null || op.siteId().isBlank()) {
            throw new StyleValidationException("siteId is required");
        }
    }

    /** The winning clock already stored for one (character, attribute). */
    private record Winner(long lamport, String siteId) {
    }

    /** One stored attribute/value pair. */
    private record AttributeValue(String attr, String value) {
    }
}
