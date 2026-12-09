package com.collabdoc.persistence;

import java.util.List;
import java.util.Objects;
import java.util.Optional;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/**
 * Stores one checkpoint per document in {@code doc_snapshot}.
 */
@Repository
public class SnapshotRepository {

    private final JdbcTemplate jdbcTemplate;

    public SnapshotRepository(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = Objects.requireNonNull(jdbcTemplate, "jdbcTemplate");
    }

    /**
     * Inserts or replaces the checkpoint for {@code docId}.
     *
     * <p>An update-then-insert sequence is used instead of vendor-specific
     * upsert syntax so the same code runs on both MySQL and H2.</p>
     */
    public void save(String docId, String content, int opCount) {
        Objects.requireNonNull(docId, "docId");
        int updated = jdbcTemplate.update(
                "UPDATE doc_snapshot SET content_json = ?, op_count = ?, "
                        + "updated_at = CURRENT_TIMESTAMP WHERE doc_id = ?",
                content, opCount, docId);
        if (updated > 0) {
            return;
        }
        try {
            jdbcTemplate.update(
                    "INSERT INTO doc_snapshot (doc_id, content_json, op_count) VALUES (?, ?, ?)",
                    docId, content, opCount);
        } catch (DuplicateKeyException race) {
            // Another writer inserted the row between our UPDATE and INSERT.
            jdbcTemplate.update(
                    "UPDATE doc_snapshot SET content_json = ?, op_count = ?, "
                            + "updated_at = CURRENT_TIMESTAMP WHERE doc_id = ?",
                    content, opCount, docId);
        }
    }

    /**
     * @return the checkpoint for {@code docId}, or empty when none exists
     */
    public Optional<Snapshot> load(String docId) {
        Objects.requireNonNull(docId, "docId");
        List<Snapshot> results = jdbcTemplate.query(
                "SELECT content_json, op_count FROM doc_snapshot WHERE doc_id = ?",
                (rs, rowNum) -> new Snapshot(rs.getString("content_json"), rs.getInt("op_count")),
                docId);
        return results.stream().findFirst();
    }
}
