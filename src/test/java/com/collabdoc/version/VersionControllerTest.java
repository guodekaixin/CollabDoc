package com.collabdoc.version;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.collabdoc.auth.AclService;
import com.collabdoc.auth.DocRole;
import com.collabdoc.auth.JwtTokenProvider;
import com.collabdoc.crdt.CharId;
import com.collabdoc.crdt.Operation;
import com.collabdoc.crdt.RgaDocument;
import com.collabdoc.persistence.DocumentStore;
import com.collabdoc.persistence.OpLogRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/**
 * End-to-end HTTP tests for version history on embedded H2.
 *
 * <p>The document is seeded directly into {@code op_log} so character ids are
 * deterministic: {@code "hello"} uses ids {@code (1..5, "alice")}, and appending
 * {@code " world"} continues at {@code (6..11, "alice")}.  That makes the
 * restored versions and the LCS-based diff predictable.</p>
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class VersionControllerTest {

    private static final String DOC = "doc-versions";
    private static final String SITE = "alice";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private AclService aclService;

    @Autowired
    private JwtTokenProvider jwtTokenProvider;

    @Autowired
    private OpLogRepository opLogRepository;

    @Autowired
    private DocumentStore documentStore;

    private String ownerToken;
    private String editorToken;
    private String viewerToken;
    private String outsiderToken;

    @BeforeEach
    void setUp() {
        jdbcTemplate.update("DELETE FROM doc_version");
        jdbcTemplate.update("DELETE FROM op_log");
        jdbcTemplate.update("DELETE FROM doc_snapshot");
        jdbcTemplate.update("DELETE FROM doc_acl");
        jdbcTemplate.update("DELETE FROM app_user");

        aclService.ensureOwner(DOC, "owner");
        aclService.grant(DOC, "owner", "editor", DocRole.EDITOR);
        aclService.grant(DOC, "owner", "viewer", DocRole.VIEWER);

        ownerToken = jwtTokenProvider.generateToken("owner");
        editorToken = jwtTokenProvider.generateToken("editor");
        viewerToken = jwtTokenProvider.generateToken("viewer");
        outsiderToken = jwtTokenProvider.generateToken("outsider");

        seedHello();
    }

    // ---------------------------------------------------------------- creating

    @Test
    void createVersionThenListShowsNewestFirstWithSequentialNumbers() throws Exception {
        JsonNode first = createVersion(ownerToken, "first");
        assertEquals(1, first.get("versionNo").asInt());
        assertEquals(5, first.get("opCount").asInt());
        assertEquals("owner", first.get("createdBy").asText());
        assertEquals("first", first.get("label").asText());
        assertEquals("hello", first.get("preview").asText());

        appendToHello(" world");

        JsonNode second = createVersion(ownerToken, "second");
        assertEquals(2, second.get("versionNo").asInt());
        assertEquals(11, second.get("opCount").asInt());
        assertEquals("hello world", second.get("preview").asText());

        JsonNode list = listVersions(ownerToken);
        assertEquals(2, list.size());
        assertEquals(2, list.get(0).get("versionNo").asInt());
        assertEquals("second", list.get(0).get("label").asText());
        assertEquals(1, list.get(1).get("versionNo").asInt());
        assertEquals("first", list.get(1).get("label").asText());
    }

    @Test
    void createVersionByEditorIsRecorded() throws Exception {
        JsonNode created = createVersion(editorToken, "by editor");

        assertEquals(1, created.get("versionNo").asInt());
        assertEquals("editor", created.get("createdBy").asText());
        assertEquals("by editor", created.get("label").asText());
    }

    // ---------------------------------------------------------------- restoring

    @Test
    void restoreOlderVersionIsAppendOnlyAndLeavesAPreRestoreCheckpoint() throws Exception {
        createVersion(ownerToken, "v1");
        appendToHello(" world");
        createVersion(ownerToken, "v2");

        long before = opLogRepository.count(DOC);

        MvcResult result = mockMvc.perform(post(
                        "/api/docs/{docId}/versions/{versionNo}/restore", DOC, 1)
                        .header("Authorization", bearer(editorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.restoredVersionNo").value(1))
                .andExpect(jsonPath("$.newVersionNo").value(3))
                .andReturn();

        JsonNode body = objectMapper.readTree(result.getResponse().getContentAsString());
        assertTrue(body.get("appendedOperations").asInt() > 0,
                "the restore must append operations");

        // Replayed content equals the target version's content.
        assertEquals("hello", documentStore.restore(DOC).content());

        // History was not rewritten: the log only grew.
        assertTrue(opLogRepository.count(DOC) > before,
                "restore must append to op_log, never rewrite it");
        assertEquals(11L + body.get("appendedOperations").asInt(),
                opLogRepository.count(DOC));

        // The automatic pre-restore checkpoint captured the replaced state.
        JsonNode list = listVersions(ownerToken);
        assertEquals(3, list.size());
        assertEquals(3, list.get(0).get("versionNo").asInt());
        assertEquals(VersionService.PRE_RESTORE_LABEL, list.get(0).get("label").asText());
        assertEquals("editor", list.get(0).get("createdBy").asText());
        assertEquals("hello world", list.get(0).get("preview").asText());
    }

    @Test
    void restoreIsReversibleThroughThePreRestoreCheckpoint() throws Exception {
        createVersion(ownerToken, "v1");
        appendToHello(" world");
        createVersion(ownerToken, "v2");

        JsonNode restore = restoreVersion(1);
        assertEquals(3, restore.get("newVersionNo").asInt());
        assertEquals("hello", documentStore.restore(DOC).content());

        JsonNode undo = restoreVersion(3);
        assertEquals(3, undo.get("restoredVersionNo").asInt());
        assertEquals(4, undo.get("newVersionNo").asInt());

        assertEquals("hello world", documentStore.restore(DOC).content());
        assertEquals(VersionService.PRE_RESTORE_LABEL,
                listVersions(ownerToken).get(0).get("label").asText());
    }

    @Test
    void restoreWithoutCheckpointCreatesNoVersionAndReturnsZero() throws Exception {
        createVersion(ownerToken, "v1");
        appendToHello(" world");
        createVersion(ownerToken, "v2");

        mockMvc.perform(post("/api/docs/{docId}/versions/{versionNo}/restore", DOC, 1)
                        .header("Authorization", bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"checkpoint\":false}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.restoredVersionNo").value(1))
                .andExpect(jsonPath("$.newVersionNo").value(0));

        assertEquals("hello", documentStore.restore(DOC).content());
        JsonNode list = listVersions(ownerToken);
        assertEquals(2, list.size(), "no checkpoint version may be created");
        assertEquals(2, list.get(0).get("versionNo").asInt());
        assertEquals(1, list.get(1).get("versionNo").asInt());
    }

    @Test
    void restoreWithExplicitCheckpointStillCreatesOne() throws Exception {
        createVersion(ownerToken, "v1");
        appendToHello(" world");
        createVersion(ownerToken, "v2");

        mockMvc.perform(post("/api/docs/{docId}/versions/{versionNo}/restore", DOC, 1)
                        .header("Authorization", bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"checkpoint\":true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.newVersionNo").value(3));

        JsonNode list = listVersions(ownerToken);
        assertEquals(3, list.size());
        assertEquals(3, list.get(0).get("versionNo").asInt());
        assertEquals(VersionService.PRE_RESTORE_LABEL,
                list.get(0).get("label").asText());
    }

    @Test
    void ownerCanDeleteAVersion() throws Exception {
        createVersion(ownerToken, "v1");
        createVersion(ownerToken, "v2");

        mockMvc.perform(delete("/api/docs/{docId}/versions/{versionNo}", DOC, 1)
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isNoContent());

        JsonNode list = listVersions(ownerToken);
        assertEquals(1, list.size());
        assertEquals(2, list.get(0).get("versionNo").asInt());
    }

    @Test
    void editorAndViewerCannotDeleteAVersion() throws Exception {
        createVersion(ownerToken, "v1");

        mockMvc.perform(delete("/api/docs/{docId}/versions/{versionNo}", DOC, 1)
                        .header("Authorization", bearer(editorToken)))
                .andExpect(status().isForbidden());

        mockMvc.perform(delete("/api/docs/{docId}/versions/{versionNo}", DOC, 1)
                        .header("Authorization", bearer(viewerToken)))
                .andExpect(status().isForbidden());

        assertEquals(1, listVersions(ownerToken).size());
    }

    @Test
    void deleteOfUnknownVersionReturnsNotFound() throws Exception {
        createVersion(ownerToken, "v1");

        mockMvc.perform(delete("/api/docs/{docId}/versions/{versionNo}", DOC, 99)
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isNotFound());
    }

    @Test
    void charactersSharedWithTheTargetKeepTheirOriginalCharIds() throws Exception {
        createVersion(ownerToken, "v1");
        appendToHello(" world");
        createVersion(ownerToken, "v2");

        long before = opLogRepository.count(DOC);
        restoreVersion(1);

        RgaDocument replica = documentStore.restore(DOC);
        assertEquals("hello", replica.content());
        for (long lamport = 1; lamport <= 5; lamport++) {
            assertTrue(replica.isVisible(new CharId(lamport, SITE)),
                    "shared character " + lamport + " must keep its original CharId");
        }
        for (long lamport = 6; lamport <= 11; lamport++) {
            assertFalse(replica.isVisible(new CharId(lamport, SITE)),
                    "character " + lamport + " is not part of the target version");
        }
        assertTrue(opLogRepository.count(DOC) > before);
    }

    // ------------------------------------------------------------------- diff

    @Test
    void diffReportsAddedAndRemovedContentAndAcceptsCurrent() throws Exception {
        createVersion(ownerToken, "v1");
        appendToHello(" world");
        createVersion(ownerToken, "v2");

        JsonNode diff = diffVersions("1", "2");
        assertEquals(1, diff.get("from").asInt());
        assertEquals("2", diff.get("to").asText());
        assertEquals(1, diff.get("additions").asInt());
        assertEquals(1, diff.get("deletions").asInt());
        assertTrue(containsLine(diff, DiffLine.ADD, "hello world"));
        assertTrue(containsLine(diff, DiffLine.REMOVE, "hello"));

        JsonNode current = diffVersions("1", "current");
        assertEquals("current", current.get("to").asText());
        assertEquals(diff.get("additions").asInt(), current.get("additions").asInt());
        assertEquals(diff.get("deletions").asInt(), current.get("deletions").asInt());
        assertTrue(containsLine(current, DiffLine.ADD, "hello world"));
    }

    @Test
    void diffAgainstMissingVersionIsNotFound() throws Exception {
        createVersion(ownerToken, "v1");

        mockMvc.perform(get("/api/docs/{docId}/versions/diff", DOC)
                        .param("from", "1")
                        .param("to", "99")
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isNotFound());
    }

    @Test
    void diffWithInvalidToIsBadRequest() throws Exception {
        createVersion(ownerToken, "v1");

        mockMvc.perform(get("/api/docs/{docId}/versions/diff", DOC)
                        .param("from", "1")
                        .param("to", "somewhere")
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isBadRequest());
    }

    // ------------------------------------------------------------ permissions

    @Test
    void viewerMayListAndDiffButNotCreateOrRestore() throws Exception {
        createVersion(ownerToken, "v1");
        appendToHello(" world");
        createVersion(ownerToken, "v2");

        mockMvc.perform(get("/api/docs/{docId}/versions", DOC)
                        .header("Authorization", bearer(viewerToken)))
                .andExpect(status().isOk());

        mockMvc.perform(get("/api/docs/{docId}/versions/diff", DOC)
                        .param("from", "1")
                        .param("to", "2")
                        .header("Authorization", bearer(viewerToken)))
                .andExpect(status().isOk());

        mockMvc.perform(post("/api/docs/{docId}/versions", DOC)
                        .header("Authorization", bearer(viewerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"label\":\"viewer attempt\"}"))
                .andExpect(status().isForbidden());

        mockMvc.perform(post("/api/docs/{docId}/versions/{versionNo}/restore", DOC, 1)
                        .header("Authorization", bearer(viewerToken)))
                .andExpect(status().isForbidden());
    }

    @Test
    void invalidOrMissingTokenReturnsUnauthorized() throws Exception {
        mockMvc.perform(get("/api/docs/{docId}/versions", DOC))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(get("/api/docs/{docId}/versions", DOC)
                        .header("Authorization", "Bearer not-a-jwt"))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(post("/api/docs/{docId}/versions", DOC)
                        .header("Authorization", "Bearer not-a-jwt")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void userWithoutAnyRoleIsForbiddenOnEveryEndpoint() throws Exception {
        createVersion(ownerToken, "v1");

        mockMvc.perform(get("/api/docs/{docId}/versions", DOC)
                        .header("Authorization", bearer(outsiderToken)))
                .andExpect(status().isForbidden());

        mockMvc.perform(get("/api/docs/{docId}/versions/diff", DOC)
                        .param("from", "1")
                        .param("to", "current")
                        .header("Authorization", bearer(outsiderToken)))
                .andExpect(status().isForbidden());

        mockMvc.perform(post("/api/docs/{docId}/versions", DOC)
                        .header("Authorization", bearer(outsiderToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isForbidden());

        mockMvc.perform(post("/api/docs/{docId}/versions/{versionNo}/restore", DOC, 1)
                        .header("Authorization", bearer(outsiderToken)))
                .andExpect(status().isForbidden());
    }

    @Test
    void restoreOfUnknownVersionReturnsNotFound() throws Exception {
        mockMvc.perform(post("/api/docs/{docId}/versions/{versionNo}/restore", DOC, 99)
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isNotFound());
    }

    // ------------------------------------------------------------------ helpers

    private void seedHello() {
        char[] values = {'h', 'e', 'l', 'l', 'o'};
        CharId refId = null;
        for (int i = 0; i < values.length; i++) {
            CharId id = new CharId(i + 1L, SITE);
            opLogRepository.save(DOC, Operation.insert(id, refId, values[i]));
            refId = id;
        }
    }

    /** Appends {@code text} after the current 5-character "hello". */
    private void appendToHello(String text) {
        CharId refId = new CharId(5L, SITE);
        long lamport = 5L;
        for (char value : text.toCharArray()) {
            CharId id = new CharId(++lamport, SITE);
            opLogRepository.save(DOC, Operation.insert(id, refId, value));
            refId = id;
        }
    }

    private JsonNode createVersion(String token, String label) throws Exception {
        Map<String, Object> body = new LinkedHashMap<>();
        if (label != null) {
            body.put("label", label);
        }
        MvcResult result = mockMvc.perform(post("/api/docs/{docId}/versions", DOC)
                        .header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(body)))
                .andExpect(status().isCreated())
                .andReturn();
        return objectMapper.readTree(result.getResponse().getContentAsString());
    }

    private JsonNode restoreVersion(int versionNo) throws Exception {
        MvcResult result = mockMvc.perform(post(
                        "/api/docs/{docId}/versions/{versionNo}/restore", DOC, versionNo)
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper.readTree(result.getResponse().getContentAsString());
    }

    private JsonNode listVersions(String token) throws Exception {
        MvcResult result = mockMvc.perform(get("/api/docs/{docId}/versions", DOC)
                        .header("Authorization", bearer(token)))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper.readTree(result.getResponse().getContentAsString());
    }

    private JsonNode diffVersions(String from, String to) throws Exception {
        MvcResult result = mockMvc.perform(get("/api/docs/{docId}/versions/diff", DOC)
                        .param("from", from)
                        .param("to", to)
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper.readTree(result.getResponse().getContentAsString());
    }

    private static boolean containsLine(JsonNode diff, String type, String text) {
        for (JsonNode line : diff.get("lines")) {
            if (type.equals(line.get("type").asText())
                    && text.equals(line.get("text").asText())) {
                return true;
            }
        }
        return false;
    }

    private static String bearer(String token) {
        return "Bearer " + token;
    }
}
