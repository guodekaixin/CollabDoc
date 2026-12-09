package com.collabdoc.version;

import java.sql.Timestamp;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

/**
 * JDBC storage for saved versions, in the same plain {@link JdbcTemplate}
 * style as {@code AclService} and {@code CommentRepository}.
 *
 * <p>Version rows are immutable snapshots.  They are independent of
 * {@code op_log}, so deleting one only removes it from the version list and
 * leaves the document content and operation history untouched.</p>
 */
@Repository
public class VersionRepository {

    private static final RowMapper<DocumentVersion> ROW_MAPPER = (rs, rowNum) -> {
        Timestamp created = rs.getTimestamp("created_at");
        return new DocumentVersion(
                rs.getLong("id"),
                rs.getString("doc_id"),
                rs.getInt("version_no"),
                rs.getString("content"),
                rs.getInt("op_count"),
                rs.getString("created_by"),
                rs.getString("label"),
                created == null ? null : created.toInstant());
    };

    private final JdbcTemplate jdbcTemplate;

    public VersionRepository(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = Objects.requireNonNull(jdbcTemplate, "jdbcTemplate");
    }

    /**
     * Inserts a version and returns it as stored, including the generated id
     * and database timestamp.
     */
    public DocumentVersion insert(String docId, int versionNo, String content,
                                  int opCount, String createdBy, String label) {
        jdbcTemplate.update(
                "INSERT INTO doc_version "
                        + "(doc_id, version_no, content, op_count, created_by, label) "
                        + "VALUES (?, ?, ?, ?, ?, ?)",
                docId, versionNo, content, opCount, createdBy, label);
        return find(docId, versionNo)
                .orElseThrow(() -> new IllegalStateException(
                        "Inserted version " + versionNo + " could not be read back"));
    }

    /**
     * Lists every version of {@code docId} newest-first.
     */
    public List<DocumentVersion> findAll(String docId) {
        return jdbcTemplate.query(
                "SELECT * FROM doc_version WHERE doc_id = ? ORDER BY version_no DESC",
                ROW_MAPPER, docId);
    }

    /**
     * Looks up one version, scoped to its document.
     */
    public Optional<DocumentVersion> find(String docId, int versionNo) {
        return jdbcTemplate.query(
                        "SELECT * FROM doc_version WHERE doc_id = ? AND version_no = ?",
                        ROW_MAPPER, docId, versionNo)
                .stream()
                .findFirst();
    }

    /**
     * @return the highest version number stored for {@code docId}, or 0 when
     *         the document has no saved versions yet
     */
    public int maxVersionNo(String docId) {
        Integer max = jdbcTemplate.queryForObject(
                "SELECT COALESCE(MAX(version_no), 0) FROM doc_version WHERE doc_id = ?",
                Integer.class, docId);
        return (max == null) ? 0 : max;
    }

    /**
     * Deletes one version, scoped to its document.
     *
     * @return the number of rows removed (0 or 1)
     */
    public int delete(String docId, int versionNo) {
        return jdbcTemplate.update(
                "DELETE FROM doc_version WHERE doc_id = ? AND version_no = ?",
                docId, versionNo);
    }

    /**
     * @return the number of saved versions for {@code docId}
     */
    public long count(String docId) {
        Long count = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM doc_version WHERE doc_id = ?", Long.class, docId);
        return (count == null) ? 0L : count;
    }
}
