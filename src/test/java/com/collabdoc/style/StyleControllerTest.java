package com.collabdoc.style;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.collabdoc.auth.AclService;
import com.collabdoc.auth.DocRole;
import com.collabdoc.auth.JwtTokenProvider;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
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

/**
 * End-to-end HTTP tests for the style API on embedded H2.
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class StyleControllerTest {

    private static final String DOC = "doc-styles";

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

    private String ownerToken;
    private String editorToken;
    private String viewerToken;
    private String outsiderToken;

    @BeforeEach
    void setUp() {
        jdbcTemplate.update("DELETE FROM char_style");
        jdbcTemplate.update("DELETE FROM doc_acl");

        aclService.ensureOwner(DOC, "owner");
        aclService.grant(DOC, "owner", "editor", DocRole.EDITOR);
        aclService.grant(DOC, "owner", "viewer", DocRole.VIEWER);

        ownerToken = jwtTokenProvider.generateToken("owner");
        editorToken = jwtTokenProvider.generateToken("editor");
        viewerToken = jwtTokenProvider.generateToken("viewer");
        outsiderToken = jwtTokenProvider.generateToken("outsider");
    }

    @Test
    void ownerWritesAndTheStyleIsListed() throws Exception {
        mockMvc.perform(post("/api/docs/{docId}/styles", DOC)
                        .header("Authorization", bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(List.of(styleOp("bold", "true", 5L, "site-a")))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].docId").value(DOC))
                .andExpect(jsonPath("$[0].targetLamport").value(1))
                .andExpect(jsonPath("$[0].targetSiteId").value("alice"))
                .andExpect(jsonPath("$[0].attr").value("bold"))
                .andExpect(jsonPath("$[0].value").value("true"))
                .andExpect(jsonPath("$[0].lamport").value(5))
                .andExpect(jsonPath("$[0].siteId").value("site-a"));

        mockMvc.perform(get("/api/docs/{docId}/styles", DOC)
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].attr").value("bold"))
                .andExpect(jsonPath("$[0].value").value("true"))
                .andExpect(jsonPath("$[0].lamport").value(5));
    }

    @Test
    void editorMayWriteAndViewerMayRead() throws Exception {
        mockMvc.perform(post("/api/docs/{docId}/styles", DOC)
                        .header("Authorization", bearer(editorToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(List.of(styleOp("paragraph.align", "center", 2L, "site-e")))))
                .andExpect(status().isOk());

        mockMvc.perform(get("/api/docs/{docId}/styles", DOC)
                        .header("Authorization", bearer(viewerToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].attr").value("paragraph.align"))
                .andExpect(jsonPath("$[0].value").value("center"));
    }

    @Test
    void viewerCannotWrite() throws Exception {
        mockMvc.perform(post("/api/docs/{docId}/styles", DOC)
                        .header("Authorization", bearer(viewerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(List.of(styleOp("bold", "true", 1L, "site-v")))))
                .andExpect(status().isForbidden());
    }

    @Test
    void userWithoutRoleIsForbidden() throws Exception {
        mockMvc.perform(post("/api/docs/{docId}/styles", DOC)
                        .header("Authorization", bearer(outsiderToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(List.of(styleOp("bold", "true", 1L, "site-o")))))
                .andExpect(status().isForbidden());

        mockMvc.perform(get("/api/docs/{docId}/styles", DOC)
                        .header("Authorization", bearer(outsiderToken)))
                .andExpect(status().isForbidden());
    }

    @Test
    void missingAuthorizationIsUnauthorized() throws Exception {
        mockMvc.perform(post("/api/docs/{docId}/styles", DOC)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(List.of(styleOp("bold", "true", 1L, "site-a")))))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(get("/api/docs/{docId}/styles", DOC))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(get("/api/docs/{docId}/styles", DOC)
                        .header("Authorization", "Bearer not-a-jwt"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void moreThanFiveHundredOpsReturnsBadRequest() throws Exception {
        List<Map<String, Object>> ops = new ArrayList<>();
        for (int i = 0; i < 501; i++) {
            ops.add(styleOp("bold", "true", i + 1L, "site-a"));
        }

        mockMvc.perform(post("/api/docs/{docId}/styles", DOC)
                        .header("Authorization", bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(ops)))
                .andExpect(status().isBadRequest());

        mockMvc.perform(get("/api/docs/{docId}/styles", DOC)
                        .header("Authorization", bearer(ownerToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(0));

        // Exactly 500 is accepted.
        ops.remove(500);
        mockMvc.perform(post("/api/docs/{docId}/styles", DOC)
                        .header("Authorization", bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(ops)))
                .andExpect(status().isOk());
    }

    @Test
    void invalidValueReturnsBadRequest() throws Exception {
        mockMvc.perform(post("/api/docs/{docId}/styles", DOC)
                        .header("Authorization", bearer(ownerToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(List.of(styleOp("fontSize", "200", 1L, "site-a")))))
                .andExpect(status().isBadRequest());
    }

    private Map<String, Object> styleOp(String attr, String value, long lamport, String siteId) {
        Map<String, Object> op = new LinkedHashMap<>();
        op.put("docId", DOC);
        op.put("targetLamport", 1);
        op.put("targetSiteId", "alice");
        op.put("attr", attr);
        op.put("value", value);
        op.put("lamport", lamport);
        op.put("siteId", siteId);
        return op;
    }

    private String body(List<Map<String, Object>> ops) throws Exception {
        return objectMapper.writeValueAsString(Map.of("ops", ops));
    }

    private static String bearer(String token) {
        return "Bearer " + token;
    }
}
