package com.collabdoc.version;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.collabdoc.crdt.CharId;
import com.collabdoc.crdt.Operation;
import com.collabdoc.persistence.DocumentStore;
import com.collabdoc.persistence.OpLogRepository;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;

/**
 * Service-level tests for the optional pre-restore checkpoint.
 *
 * <p>They exercise {@link VersionService} directly, so the behaviour is
 * verified independently of HTTP request parsing.</p>
 */
@SpringBootTest
@ActiveProfiles("test")
class VersionServiceTest {

    private static final String DOC = "doc-version-service";
    private static final String SITE = "alice";

    @Autowired
    private VersionService versionService;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private OpLogRepository opLogRepository;

    @Autowired
    private DocumentStore documentStore;

    @BeforeEach
    void setUp() {
        jdbcTemplate.update("DELETE FROM doc_version");
        jdbcTemplate.update("DELETE FROM op_log");
        jdbcTemplate.update("DELETE FROM doc_snapshot");

        seedHello();
    }

    @Test
    void restoreWithoutCheckpointReturnsZeroAndCreatesNoVersion() {
        versionService.create(DOC, "owner", "v1");
        appendToHello(" world");
        versionService.create(DOC, "owner", "v2");

        RestoreResult result = versionService.restore(DOC, 1, "owner", false);

        assertEquals(1, result.restoredVersionNo());
        assertEquals(0, result.newVersionNo(),
                "checkpoint=false must not create a version");
        assertEquals("hello", documentStore.restore(DOC).content());
        assertEquals(2, versionService.list(DOC).size());
    }

    @Test
    void threeArgRestoreStillCreatesThePreRestoreCheckpoint() {
        versionService.create(DOC, "owner", "v1");
        appendToHello(" world");
        versionService.create(DOC, "owner", "v2");

        RestoreResult result = versionService.restore(DOC, 1, "owner");

        assertEquals(3, result.newVersionNo());
        List<VersionSummary> versions = versionService.list(DOC);
        assertEquals(3, versions.size());
        assertEquals(VersionService.PRE_RESTORE_LABEL, versions.get(0).label());
        assertEquals("hello world", versions.get(0).preview());
    }

    @Test
    void deleteRemovesOnlyTheVersionRow() {
        versionService.create(DOC, "owner", "v1");
        appendToHello(" world");
        versionService.create(DOC, "owner", "v2");
        long opsBefore = opLogRepository.count(DOC);

        versionService.delete(DOC, 1);

        List<VersionSummary> versions = versionService.list(DOC);
        assertEquals(1, versions.size());
        assertEquals(2, versions.get(0).versionNo());
        assertEquals(opsBefore, opLogRepository.count(DOC),
                "deleting a version must not touch op_log");
        assertEquals("hello world", documentStore.restore(DOC).content());
    }

    private void seedHello() {
        char[] values = {'h', 'e', 'l', 'l', 'o'};
        CharId refId = null;
        for (int i = 0; i < values.length; i++) {
            CharId id = new CharId(i + 1L, SITE);
            opLogRepository.save(DOC, Operation.insert(id, refId, values[i]));
            refId = id;
        }
    }

    private void appendToHello(String text) {
        CharId refId = new CharId(5L, SITE);
        long lamport = 5L;
        for (char value : text.toCharArray()) {
            CharId id = new CharId(++lamport, SITE);
            opLogRepository.save(DOC, Operation.insert(id, refId, value));
            refId = id;
        }
    }
}
