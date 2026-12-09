package com.collabdoc.persistence;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.collabdoc.crdt.CharId;
import com.collabdoc.crdt.Operation;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;

/**
 * Repository-level tests against embedded H2 (MySQL mode).  No external
 * database, Redis or Docker is required.
 */
@SpringBootTest
@ActiveProfiles("test")
class OpLogRepositoryTest {

    @Autowired
    private OpLogRepository repository;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @BeforeEach
    void cleanDatabase() {
        jdbcTemplate.update("DELETE FROM op_log");
        jdbcTemplate.update("DELETE FROM doc_snapshot");
    }

    @Test
    void findAfterReturnsOnlyOperationsWithNewerLamportInOrder() {
        List<Operation> operations = fiveOperations();
        operations.forEach(operation -> repository.save("doc-find", operation));

        List<Operation> missing = repository.findAfter("doc-find", 2L);

        assertEquals(List.of(3L, 4L, 5L), lamports(missing));
        // JSON round-trip preserves the whole record.
        assertEquals(operations.subList(2, 5), missing);
        assertEquals(5L, repository.count("doc-find"));
    }

    @Test
    void findAfterWithZeroReturnsTheWholeHistory() {
        fiveOperations().forEach(operation -> repository.save("doc-all", operation));

        assertEquals(5, repository.findAfter("doc-all", 0L).size());
        assertEquals(0, repository.findAfter("doc-all", 5L).size());
    }

    static List<Operation> fiveOperations() {
        char[] values = {'h', 'e', 'l', 'l', 'o'};
        List<Operation> operations = new ArrayList<>();
        CharId refId = null;
        for (int i = 0; i < values.length; i++) {
            CharId id = new CharId(i + 1L, "alice");
            operations.add(Operation.insert(id, refId, values[i]));
            refId = id;
        }
        return operations;
    }

    private static List<Long> lamports(List<Operation> operations) {
        return operations.stream()
                .map(operation -> operation.targetId().lamport())
                .collect(Collectors.toList());
    }
}
