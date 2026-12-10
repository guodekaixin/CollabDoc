package com.collabdoc.auth;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.nullValue;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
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
import org.springframework.test.web.servlet.MvcResult;

/**
 * End-to-end HTTP tests for the document access endpoints, using the real
 * Spring beans and the embedded H2 test profile.  Users are registered and
 * logged in over HTTP, exactly as the frontend would do.
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class DocAccessControllerTest {

    private static final String DOC = "doc-1";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private AclService aclService;

    @BeforeEach
    void cleanDatabase() {
        jdbcTemplate.update("DELETE FROM doc_acl");
        jdbcTemplate.update("DELETE FROM app_user");
    }

    @Test
    void roleWithoutTokenReturnsUnauthorized() throws Exception {
        mockMvc.perform(get("/api/docs/{docId}/role", DOC))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void roleWithInvalidTokenReturnsUnauthorized() throws Exception {
        mockMvc.perform(get("/api/docs/{docId}/role", DOC)
                        .header("Authorization", "Bearer not-a-jwt"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void roleOnUnclaimedDocumentReturnsNullRoleAndUnclaimed() throws Exception {
        String alice = registerAndLogin("alice");

        mockMvc.perform(get("/api/docs/{docId}/role", DOC)
                        .header("Authorization", bearer(alice)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.docId").value(DOC))
                .andExpect(jsonPath("$.username").value("alice"))
                .andExpect(jsonPath("$.role").value(nullValue()))
                .andExpect(jsonPath("$.claimed").value(false));
    }

    @Test
    void firstVisitorBecomesOwner() throws Exception {
        String alice = registerAndLogin("alice");
        aclService.ensureOwner(DOC, "alice");

        mockMvc.perform(get("/api/docs/{docId}/role", DOC)
                        .header("Authorization", bearer(alice)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value("alice"))
                .andExpect(jsonPath("$.role").value("OWNER"))
                .andExpect(jsonPath("$.claimed").value(true));
    }

    @Test
    void nonMemberOnClaimedDocumentGetsNullRoleWithClaimedTrue() throws Exception {
        aclService.ensureOwner(DOC, "owner");
        String bob = registerAndLogin("bob");

        mockMvc.perform(get("/api/docs/{docId}/role", DOC)
                        .header("Authorization", bearer(bob)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value("bob"))
                .andExpect(jsonPath("$.role").value(nullValue()))
                .andExpect(jsonPath("$.claimed").value(true));
    }

    @Test
    void ownerGrantsEditorAndGranteeSeesTheRole() throws Exception {
        String alice = registerAndLogin("alice");
        aclService.ensureOwner(DOC, "alice");
        String bob = registerAndLogin("bob");

        mockMvc.perform(post("/api/docs/{docId}/grant", DOC)
                        .header("Authorization", bearer(alice))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(grantBody("bob", "EDITOR")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.docId").value(DOC))
                .andExpect(jsonPath("$.username").value("bob"))
                .andExpect(jsonPath("$.role").value("EDITOR"));

        mockMvc.perform(get("/api/docs/{docId}/role", DOC)
                        .header("Authorization", bearer(bob)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value("bob"))
                .andExpect(jsonPath("$.role").value("EDITOR"))
                .andExpect(jsonPath("$.claimed").value(true));
    }

    @Test
    void grantToUnknownUserIsRejected() throws Exception {
        String alice = registerAndLogin("alice");
        aclService.ensureOwner(DOC, "alice");

        mockMvc.perform(post("/api/docs/{docId}/grant", DOC)
                        .header("Authorization", bearer(alice))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(grantBody("no-such-user-zz", "VIEWER")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value(containsString("no-such-user-zz")));

        assertEquals(1, aclService.members(DOC).size());
        assertEquals("alice", aclService.members(DOC).get(0).username());
    }

    @Test
    void grantToOverlongUsernameIsRejected() throws Exception {
        String alice = registerAndLogin("alice");
        aclService.ensureOwner(DOC, "alice");

        mockMvc.perform(post("/api/docs/{docId}/grant", DOC)
                        .header("Authorization", bearer(alice))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(grantBody("x".repeat(80), "VIEWER")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("username is too long"));

        assertEquals(1, aclService.members(DOC).size());
    }

    @Test
    void grantToSelfIsRejected() throws Exception {
        String alice = registerAndLogin("alice");
        aclService.ensureOwner(DOC, "alice");

        mockMvc.perform(post("/api/docs/{docId}/grant", DOC)
                        .header("Authorization", bearer(alice))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(grantBody("alice", "VIEWER")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("you cannot change your own role"));

        assertEquals(DocRole.OWNER, aclService.roleFor(DOC, "alice"));
    }

    @Test
    void grantTrimsSurroundingWhitespace() throws Exception {
        String alice = registerAndLogin("alice");
        aclService.ensureOwner(DOC, "alice");
        registerAndLogin("bob");

        mockMvc.perform(post("/api/docs/{docId}/grant", DOC)
                        .header("Authorization", bearer(alice))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(grantBody(" bob ", "EDITOR")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value("bob"))
                .andExpect(jsonPath("$.role").value("EDITOR"));

        List<String> usernames = aclService.members(DOC).stream()
                .map(AclService.Member::username)
                .toList();
        assertEquals(List.of("alice", "bob"), usernames);
    }

    @Test
    void nonOwnerCannotGrant() throws Exception {
        String alice = registerAndLogin("alice");
        aclService.ensureOwner(DOC, "alice");
        aclService.grant(DOC, "alice", "bob", DocRole.EDITOR);
        String bob = registerAndLogin("bob");

        mockMvc.perform(post("/api/docs/{docId}/grant", DOC)
                        .header("Authorization", bearer(bob))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(grantBody("carol", "VIEWER")))
                .andExpect(status().isForbidden());
    }

    @Test
    void grantWithInvalidRoleReturnsBadRequest() throws Exception {
        String alice = registerAndLogin("alice");
        aclService.ensureOwner(DOC, "alice");

        mockMvc.perform(post("/api/docs/{docId}/grant", DOC)
                        .header("Authorization", bearer(alice))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(grantBody("bob", "ADMIN")))
                .andExpect(status().isBadRequest());
    }

    @Test
    void grantWithoutTokenReturnsUnauthorized() throws Exception {
        mockMvc.perform(post("/api/docs/{docId}/grant", DOC)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(grantBody("bob", "EDITOR")))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void nonMemberCannotListMembers() throws Exception {
        aclService.ensureOwner(DOC, "owner");
        String bob = registerAndLogin("bob");

        mockMvc.perform(get("/api/docs/{docId}/members", DOC)
                        .header("Authorization", bearer(bob)))
                .andExpect(status().isForbidden());
    }

    @Test
    void membersWithoutTokenReturnsUnauthorized() throws Exception {
        mockMvc.perform(get("/api/docs/{docId}/members", DOC))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void memberListIncludesOwnerAndGranteeAndIsVisibleToBoth() throws Exception {
        String alice = registerAndLogin("alice");
        aclService.ensureOwner(DOC, "alice");
        aclService.grant(DOC, "alice", "bob", DocRole.EDITOR);
        String bob = registerAndLogin("bob");

        mockMvc.perform(get("/api/docs/{docId}/members", DOC)
                        .header("Authorization", bearer(alice)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.docId").value(DOC))
                .andExpect(jsonPath("$.members", hasSize(2)))
                .andExpect(jsonPath("$.members[0].username").value("alice"))
                .andExpect(jsonPath("$.members[0].role").value("OWNER"))
                .andExpect(jsonPath("$.members[1].username").value("bob"))
                .andExpect(jsonPath("$.members[1].role").value("EDITOR"));

        // An EDITOR also holds a role on the document, so the list is visible.
        mockMvc.perform(get("/api/docs/{docId}/members", DOC)
                        .header("Authorization", bearer(bob)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.members", hasSize(2)));
    }

    private String registerAndLogin(String username) throws Exception {
        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(credentials(username)))
                .andExpect(status().isCreated());

        MvcResult result = mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(credentials(username)))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper.readTree(result.getResponse().getContentAsString())
                .get("token")
                .asText();
    }

    private String credentials(String username) throws Exception {
        return objectMapper.writeValueAsString(
                new AuthController.Credentials(username, "password"));
    }

    private String grantBody(String username, String role) throws Exception {
        return objectMapper.writeValueAsString(Map.of("username", username, "role", role));
    }

    private static String bearer(String token) {
        return "Bearer " + token;
    }
}
