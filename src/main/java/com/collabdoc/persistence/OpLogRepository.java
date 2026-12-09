package com.collabdoc.persistence;

import com.collabdoc.crdt.Operation;
import com.collabdoc.crdt.VectorClock;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/**
 * Append-only storage for CRDT operations.
 *
 * <p>Operations are stored as JSON so the CRDT package needs no persistence
 * annotations or knowledge of the database.  Rows are read back in Lamport
 * order, which is the order in which they must be replayed.</p>
 */
@Repository
public class OpLogRepository {

    /**
     * Mapper used for {@code op_json}.  It mirrors the gateway's wire mapper:
     * clients may omit {@code refId}/{@code value} for DELETE operations.
     */
    static final ObjectMapper OBJECT_MAPPER = new ObjectMapper()
            .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)
            .configure(DeserializationFeature.FAIL_ON_NULL_FOR_PRIMITIVES, false);

    private final JdbcTemplate jdbcTemplate;

    public OpLogRepository(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = Objects.requireNonNull(jdbcTemplate, "jdbcTemplate");
    }

    /**
     * Appends {@code operation} to the log of {@code docId}.
     */
    public void save(String docId, Operation operation) {
        Objects.requireNonNull(docId, "docId");
        Objects.requireNonNull(operation, "operation");
        jdbcTemplate.update(
                "INSERT INTO op_log (doc_id, op_json, lamport, site_id) VALUES (?, ?, ?, ?)",
                docId,
                serialize(operation),
                operation.targetId().lamport(),
                operation.targetId().siteId());
    }

    /**
     * Returns every stored operation whose Lamport timestamp is strictly
     * greater than {@code lamport}, in ascending Lamport order.  Replicas use
     * this to fetch the operations they have not seen yet.
     */
    public List<Operation> findAfter(String docId, long lamport) {
        Objects.requireNonNull(docId, "docId");
        return jdbcTemplate.query(
                "SELECT op_json FROM op_log WHERE doc_id = ? AND lamport > ? "
                        + "ORDER BY lamport ASC, id ASC",
                (rs, rowNum) -> deserialize(rs.getString("op_json")),
                docId, lamport);
    }

    /**
     * Returns every stored operation that {@code seen} has not observed yet,
     * in ascending Lamport order.
     *
     * <p>A version vector is compared per site: for a site present in the
     * vector, rows with a greater Lamport timestamp are missing. For a site the
     * vector has never heard of, <em>all</em> of its rows are missing. That
     * last branch is what makes this correct across a partition; a single
     * Lamport high-water mark cannot express "I have seen A:5 but nothing from
     * C", so it silently drops C's older operations.</p>
     *
     * <p>Rows with a {@code NULL} site_id (only possible for legacy data) are
     * returned as well because their progress cannot be tracked.</p>
     */
    public List<Operation> findAfterVector(String docId, VectorClock seen) {
        Objects.requireNonNull(docId, "docId");
        Objects.requireNonNull(seen, "seen");
        Map<String, Long> thresholds = seen.asMap();
        if (thresholds.isEmpty()) {
            return findAll(docId);
        }

        StringBuilder sql = new StringBuilder(
                "SELECT op_json FROM op_log WHERE doc_id = ? AND (site_id IS NULL");
        List<Object> arguments = new ArrayList<>();
        arguments.add(docId);
        for (Map.Entry<String, Long> threshold : thresholds.entrySet()) {
            sql.append(" OR (site_id = ? AND lamport > ?)");
            arguments.add(threshold.getKey());
            arguments.add(threshold.getValue());
        }
        sql.append(" OR site_id NOT IN (");
        for (int i = 0; i < thresholds.size(); i++) {
            if (i > 0) {
                sql.append(", ");
            }
            sql.append('?');
        }
        sql.append(")) ORDER BY lamport ASC, id ASC");
        arguments.addAll(thresholds.keySet());

        return jdbcTemplate.query(
                sql.toString(),
                (rs, rowNum) -> deserialize(rs.getString("op_json")),
                arguments.toArray());
    }

    /**
     * Returns the complete operation log for a document in replay order.
     */
    public List<Operation> findAll(String docId) {
        Objects.requireNonNull(docId, "docId");
        return jdbcTemplate.query(
                "SELECT op_json FROM op_log WHERE doc_id = ? ORDER BY lamport ASC, id ASC",
                (rs, rowNum) -> deserialize(rs.getString("op_json")),
                docId);
    }

    /**
     * @return the number of operations stored for {@code docId}
     */
    public long count(String docId) {
        Objects.requireNonNull(docId, "docId");
        Long count = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM op_log WHERE doc_id = ?", Long.class, docId);
        return (count == null) ? 0L : count;
    }

    /**
     * Encodes an operation as the JSON wire format used by {@code op_json} and
     * by the WebSocket protocol.
     *
     * <p>Public so that the room manager can broadcast restore operations in
     * exactly the same shape that live client operations use.  The SQL and
     * storage behaviour are unchanged.</p>
     */
    public static String serialize(Operation operation) {
        try {
            return OBJECT_MAPPER.writeValueAsString(operation);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Could not serialize operation", e);
        }
    }

    static Operation deserialize(String json) {
        try {
            return OBJECT_MAPPER.readValue(json, Operation.class);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Could not deserialize operation: " + json, e);
        }
    }
}
