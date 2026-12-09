package com.collabdoc.comment;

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
 * End-to-end HTTP tests for the comment API on embedded H2.
 *
 * <p>Each test seeds the same five-character document ({@code "hello"}, ids
 * {@code (1..5, "alice")}) so anchors can be chosen deterministically: an
 * anchor on {@code (2, "alice")} is visible (not orphaned) until the test
 * deletes that character.</p>
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class CommentControllerTest {

    private static final String DOC = "doc-comments";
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

    private String ownerToken;
    private String editorToken;
    private String viewerToken;
    private String outsiderToken;

    @BeforeEach
    void setUp() {
        jdbcTemplate.update("DELETE FROM `comment`");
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

        seedDocument();
    }

    // ---------------------------------------------------------------- happy path

    @Test
    void ownerCreatesCommentAndAnchorIsVisible() throws Exception {
        mockMvc.perform(post("/api/docs/{docId}/comments", DOC)
                        .header("Authorization", bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody("first note", 2L, SITE, null)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").isNumber())
                .andExpect(jsonPath("$.docId").value(DOC))
                .andExpect(jsonPath("$.author").value("owner"))
                .andExpect(jsonPath("$.content").value("first note"))
                .andExpect(jsonPath("$.anchorLamport").value(2))
                .andExpect(jsonPath("$.anchorSiteId").value(SITE))
                .andExpect(jsonPath("$.parentId").doesNotExist())
                .andExpect(jsonPath("$.resolved").value(false))
                .andExpect(jsonPath("$.orphaned").value(false));
    }

    @Test
    void listReturnsOpenCommentsNewestFirstAndFiltersByResolved() throws Exception {
        long first = createOk("older", 1L, SITE, null);
        long second = createOk("newer", 3L, SITE, null);

        JsonNode open = listComments("false");
        assertEquals(2, open.size());
        assertEquals(second, open.get(0).get("id").asLong());
        assertEquals(first, open.get(1).get("id").asLong());

        mockMvc.perform(post("/api/docs/{docId}/comments/{id}/resolve", DOC, first)
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resolved").value(true));

        JsonNode stillOpen = listComments("false");
        assertEquals(1, stillOpen.size());
        assertEquals(second, stillOpen.get(0).get("id").asLong());

        JsonNode resolved = listComments("true");
        assertEquals(1, resolved.size());
        assertEquals(first, resolved.get(0).get("id").asLong());

        assertEquals(2, listComments("all").size());
    }

    @Test
    void resolveTogglesWithoutABodyAndAcceptsAnExplicitValue() throws Exception {
        long id = createOk("toggle me", 2L, SITE, null);

        mockMvc.perform(post("/api/docs/{docId}/comments/{id}/resolve", DOC, id)
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resolved").value(true));

        mockMvc.perform(post("/api/docs/{docId}/comments/{id}/resolve", DOC, id)
                        .header("Authorization", bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"resolved\":false}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resolved").value(false));

        // An explicit value is not a toggle: setting false twice stays false.
        mockMvc.perform(post("/api/docs/{docId}/comments/{id}/resolve", DOC, id)
                        .header("Authorization", bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"resolved\":false}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resolved").value(false));
    }

    @Test
    void deleteRemovesCommentAndEveryReplyBelowIt() throws Exception {
        long root = createOk("root", 1L, SITE, null);
        long reply = createOk("reply", 2L, SITE, root);
        long nested = createOk("nested reply", 3L, SITE, reply);
        long sibling = createOk("sibling", 4L, SITE, null);

        mockMvc.perform(delete("/api/docs/{docId}/comments/{id}", DOC, root)
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isNoContent());

        JsonNode remaining = listComments("all");
        assertEquals(1, remaining.size());
        assertEquals(sibling, remaining.get(0).get("id").asLong());

        mockMvc.perform(delete("/api/docs/{docId}/comments/{id}", DOC, nested)
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isNotFound());
    }

    // ------------------------------------------------------------- permissions

    @Test
    void viewerCannotCreate() throws Exception {
        mockMvc.perform(post("/api/docs/{docId}/comments", DOC)
                        .header("Authorization", bearer(viewerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody("viewer attempt", 2L, SITE, null)))
                .andExpect(status().isForbidden());
    }

    @Test
    void viewerCannotResolveOrDelete() throws Exception {
        long id = createOk("owner comment", 2L, SITE, null);

        mockMvc.perform(post("/api/docs/{docId}/comments/{id}/resolve", DOC, id)
                        .header("Authorization", bearer(viewerToken)))
                .andExpect(status().isForbidden());

        mockMvc.perform(delete("/api/docs/{docId}/comments/{id}", DOC, id)
                        .header("Authorization", bearer(viewerToken)))
                .andExpect(status().isForbidden());
    }

    @Test
    void editorCannotResolveOrDeleteAnotherAuthorsComment() throws Exception {
        long id = createOk("written by owner", 2L, SITE, null);

        mockMvc.perform(post("/api/docs/{docId}/comments/{id}/resolve", DOC, id)
                        .header("Authorization", bearer(editorToken)))
                .andExpect(status().isForbidden());

        mockMvc.perform(delete("/api/docs/{docId}/comments/{id}", DOC, id)
                        .header("Authorization", bearer(editorToken)))
                .andExpect(status().isForbidden());
    }

    @Test
    void editorAuthorCanResolveAndDeleteOwnComment() throws Exception {
        long id = createOk(editorToken, "written by editor", 2L, SITE, null);

        mockMvc.perform(post("/api/docs/{docId}/comments/{id}/resolve", DOC, id)
                        .header("Authorization", bearer(editorToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resolved").value(true));

        mockMvc.perform(delete("/api/docs/{docId}/comments/{id}", DOC, id)
                        .header("Authorization", bearer(editorToken)))
                .andExpect(status().isNoContent());
    }

    @Test
    void ownerCanResolveAndDeleteAnyComment() throws Exception {
        long id = createOk(editorToken, "written by editor", 2L, SITE, null);

        mockMvc.perform(post("/api/docs/{docId}/comments/{id}/resolve", DOC, id)
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resolved").value(true));

        mockMvc.perform(delete("/api/docs/{docId}/comments/{id}", DOC, id)
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isNoContent());
    }

    @Test
    void invalidTokenReturnsUnauthorized() throws Exception {
        mockMvc.perform(post("/api/docs/{docId}/comments", DOC)
                        .header("Authorization", "Bearer not-a-jwt")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody("hello", 2L, SITE, null)))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(get("/api/docs/{docId}/comments", DOC)
                        .header("Authorization", "Bearer not-a-jwt"))
                .andExpect(status().isUnauthorized());

        // Missing header is also 401.
        mockMvc.perform(get("/api/docs/{docId}/comments", DOC))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void userWithoutRoleIsForbiddenOnEveryEndpoint() throws Exception {
        long id = createOk("owner comment", 2L, SITE, null);

        mockMvc.perform(post("/api/docs/{docId}/comments", DOC)
                        .header("Authorization", bearer(outsiderToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody("outsider attempt", 2L, SITE, null)))
                .andExpect(status().isForbidden());

        mockMvc.perform(get("/api/docs/{docId}/comments", DOC)
                        .header("Authorization", bearer(outsiderToken)))
                .andExpect(status().isForbidden());

        mockMvc.perform(post("/api/docs/{docId}/comments/{id}/resolve", DOC, id)
                        .header("Authorization", bearer(outsiderToken)))
                .andExpect(status().isForbidden());

        mockMvc.perform(delete("/api/docs/{docId}/comments/{id}", DOC, id)
                        .header("Authorization", bearer(outsiderToken)))
                .andExpect(status().isForbidden());
    }

    // ------------------------------------------------------------ anchor tombstones

    @Test
    void deletedAnchorMakesCommentOrphaned() throws Exception {
        long id = createOk("anchored to e", 2L, SITE, null);
        assertFalse(listComments("all").get(0).get("orphaned").asBoolean());

        opLogRepository.save(DOC, Operation.delete(new CharId(2L, SITE)));

        JsonNode afterDelete = listComments("all");
        assertEquals(1, afterDelete.size());
        assertEquals(id, afterDelete.get(0).get("id").asLong());
        assertTrue(afterDelete.get(0).get("orphaned").asBoolean(),
                "a tombstoned anchor must be reported as orphaned");
    }

    @Test
    void unknownAnchorIsOrphaned() throws Exception {
        mockMvc.perform(post("/api/docs/{docId}/comments", DOC)
                        .header("Authorization", bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody("never existed", 999L, "nobody", null)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.orphaned").value(true));
    }

    // ------------------------------------------------------------- validation

    @Test
    void blankContentReturnsBadRequest() throws Exception {
        mockMvc.perform(post("/api/docs/{docId}/comments", DOC)
                        .header("Authorization", bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody("   ", 2L, SITE, null)))
                .andExpect(status().isBadRequest());
    }

    @Test
    void missingAnchorFieldsReturnBadRequest() throws Exception {
        mockMvc.perform(post("/api/docs/{docId}/comments", DOC)
                        .header("Authorization", bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"content\":\"no anchor\"}"))
                .andExpect(status().isBadRequest());

        mockMvc.perform(post("/api/docs/{docId}/comments", DOC)
                        .header("Authorization", bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"content\":\"no site\",\"anchorLamport\":2}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void nonExistentParentReturnsBadRequest() throws Exception {
        mockMvc.perform(post("/api/docs/{docId}/comments", DOC)
                        .header("Authorization", bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody("reply to nothing", 2L, SITE, 424242L)))
                .andExpect(status().isBadRequest());
    }

    @Test
    void parentFromAnotherDocumentIsRejected() throws Exception {
        String otherDoc = "other-doc";
        aclService.ensureOwner(otherDoc, "owner");
        long otherParent = createOk(otherDoc, ownerToken, "elsewhere", 1L, SITE, null);

        mockMvc.perform(post("/api/docs/{docId}/comments", DOC)
                        .header("Authorization", bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody("cross-document reply", 2L, SITE, otherParent)))
                .andExpect(status().isBadRequest());
    }

    @Test
    void invalidResolvedFilterReturnsBadRequest() throws Exception {
        mockMvc.perform(get("/api/docs/{docId}/comments", DOC)
                        .param("resolved", "sometimes")
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isBadRequest());
    }

    // ------------------------------------------------------------------ helpers

    private void seedDocument() {
        char[] values = {'h', 'e', 'l', 'l', 'o'};
        CharId refId = null;
        for (int i = 0; i < values.length; i++) {
            CharId id = new CharId(i + 1L, SITE);
            opLogRepository.save(DOC, Operation.insert(id, refId, values[i]));
            refId = id;
        }
    }

    private long createOk(String content, long lamport, String siteId, Long parentId)
            throws Exception {
        return createOk(ownerToken, content, lamport, siteId, parentId);
    }

    private long createOk(String token, String content, long lamport, String siteId,
                          Long parentId) throws Exception {
        return createOk(DOC, token, content, lamport, siteId, parentId);
    }

    private long createOk(String docId, String token, String content, long lamport,
                          String siteId, Long parentId) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/docs/{docId}/comments", docId)
                        .header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody(content, lamport, siteId, parentId)))
                .andExpect(status().isCreated())
                .andReturn();
        return objectMapper.readTree(result.getResponse().getContentAsString())
                .get("id")
                .asLong();
    }

    private JsonNode listComments(String resolved) throws Exception {
        MvcResult result = mockMvc.perform(get("/api/docs/{docId}/comments", DOC)
                        .param("resolved", resolved)
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper.readTree(result.getResponse().getContentAsString());
    }

    private String createBody(String content, long lamport, String siteId, Long parentId)
            throws Exception {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("content", content);
        body.put("anchorLamport", lamport);
        body.put("anchorSiteId", siteId);
        if (parentId != null) {
            body.put("parentId", parentId);
        }
        return objectMapper.writeValueAsString(body);
    }

    private static String bearer(String token) {
        return "Bearer " + token;
    }
}
