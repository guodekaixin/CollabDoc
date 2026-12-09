package com.collabdoc.comment;

import java.sql.PreparedStatement;
import java.sql.Statement;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.stereotype.Repository;

/**
 * JDBC storage for comments, in the same plain {@link JdbcTemplate} style as
 * {@code AclService}.
 *
 * <p>The table is named {@code comment}, which is a keyword, so every
 * statement quotes it with backticks (accepted by both H2 in MySQL mode and
 * MySQL 8).</p>
 */
@Repository
public class CommentRepository {

    private static final RowMapper<Comment> ROW_MAPPER = (rs, rowNum) -> {
        long parent = rs.getLong("parent_id");
        Long parentId = rs.wasNull() ? null : parent;
        Timestamp created = rs.getTimestamp("created_at");
        return new Comment(
                rs.getLong("id"),
                rs.getString("doc_id"),
                rs.getString("author"),
                rs.getString("content"),
                rs.getLong("anchor_lamport"),
                rs.getString("anchor_site_id"),
                parentId,
                rs.getBoolean("resolved"),
                created == null ? null : created.toInstant(),
                // Derived by the service from the document replica.
                false);
    };

    private final JdbcTemplate jdbcTemplate;

    public CommentRepository(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    /**
     * Inserts a comment and returns it as stored, including the generated id
     * and database timestamp.
     */
    public Comment insert(String docId, String author, String content,
                          long anchorLamport, String anchorSiteId, Long parentId) {
        KeyHolder keyHolder = new GeneratedKeyHolder();
        jdbcTemplate.update(connection -> {
            PreparedStatement statement = connection.prepareStatement(
                    "INSERT INTO `comment` "
                            + "(doc_id, author, content, anchor_lamport, anchor_site_id, parent_id) "
                            + "VALUES (?, ?, ?, ?, ?, ?)",
                    Statement.RETURN_GENERATED_KEYS);
            statement.setString(1, docId);
            statement.setString(2, author);
            statement.setString(3, content);
            statement.setLong(4, anchorLamport);
            statement.setString(5, anchorSiteId);
            if (parentId == null) {
                statement.setNull(6, java.sql.Types.BIGINT);
            } else {
                statement.setLong(6, parentId);
            }
            return statement;
        }, keyHolder);

        long id = generatedId(keyHolder);
        return findById(docId, id)
                .orElseThrow(() -> new IllegalStateException(
                        "Inserted comment " + id + " could not be read back"));
    }

    /**
     * Extracts the auto-increment id from a generated-key result.
     *
     * <p>H2 (in MySQL mode) also reports the {@code CREATED_AT} column that was
     * filled in by its default, so there can be more than one key and
     * {@link KeyHolder#getKey()} refuses it.  Look the {@code id} column up by
     * name, falling back to the first numeric value.</p>
     */
    private static long generatedId(KeyHolder keyHolder) {
        Map<String, Object> keys = keyHolder.getKeys();
        if (keys != null) {
            for (Map.Entry<String, Object> entry : keys.entrySet()) {
                if ("id".equalsIgnoreCase(entry.getKey())
                        && entry.getValue() instanceof Number number) {
                    return number.longValue();
                }
            }
            for (Object value : keys.values()) {
                if (value instanceof Number number) {
                    return number.longValue();
                }
            }
        }
        return keyHolder.getKey().longValue();
    }

    /**
     * Lists the comments of a document newest first.
     *
     * @param resolved {@code TRUE}/{@code FALSE} to filter, or {@code null} to
     *        return both resolved and open comments
     */
    public List<Comment> find(String docId, Boolean resolved) {
        if (resolved == null) {
            return jdbcTemplate.query(
                    "SELECT * FROM `comment` WHERE doc_id = ? "
                            + "ORDER BY created_at DESC, id DESC",
                    ROW_MAPPER, docId);
        }
        return jdbcTemplate.query(
                "SELECT * FROM `comment` WHERE doc_id = ? AND resolved = ? "
                        + "ORDER BY created_at DESC, id DESC",
                ROW_MAPPER, docId, resolved);
    }

    /**
     * Looks up one comment, scoped to its document so an id from another
     * document is never returned.
     */
    public Optional<Comment> findById(String docId, long id) {
        return jdbcTemplate.query(
                        "SELECT * FROM `comment` WHERE doc_id = ? AND id = ?",
                        ROW_MAPPER, docId, id)
                .stream()
                .findFirst();
    }

    /**
     * Sets the resolved flag.
     *
     * @return {@code true} when a row was updated
     */
    public boolean updateResolved(String docId, long id, boolean resolved) {
        return jdbcTemplate.update(
                "UPDATE `comment` SET resolved = ? WHERE doc_id = ? AND id = ?",
                resolved, docId, id) > 0;
    }

    /**
     * Deletes a comment together with all of its replies, recursively.
     *
     * <p>The reply tree is walked breadth-first through {@code parent_id}; a
     * cycle cannot occur because a reply may only point at a comment that
     * already existed when it was created.</p>
     *
     * @return the ids that were deleted, root first
     */
    public List<Long> deleteWithReplies(String docId, long id) {
        Set<Long> ids = new LinkedHashSet<>();
        ids.add(id);
        List<Long> frontier = new ArrayList<>(ids);
        for (int i = 0; i < frontier.size(); i++) {
            List<Long> children = jdbcTemplate.query(
                    "SELECT id FROM `comment` WHERE doc_id = ? AND parent_id = ?",
                    (rs, rowNum) -> rs.getLong("id"),
                    docId, frontier.get(i));
            for (Long child : children) {
                if (ids.add(child)) {
                    frontier.add(child);
                }
            }
        }

        String placeholders = ids.stream().map(ignored -> "?")
                .collect(Collectors.joining(", "));
        List<Object> arguments = new ArrayList<>();
        arguments.add(docId);
        arguments.addAll(ids);
        jdbcTemplate.update(
                "DELETE FROM `comment` WHERE doc_id = ? AND id IN (" + placeholders + ")",
                arguments.toArray());
        return new ArrayList<>(ids);
    }
}
