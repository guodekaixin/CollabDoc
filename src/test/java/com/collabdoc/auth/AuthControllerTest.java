package com.collabdoc.auth;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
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
 * End-to-end HTTP tests against the embedded H2 test profile.
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class AuthControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private JwtTokenProvider jwtTokenProvider;

    @BeforeEach
    void cleanUsers() {
        jdbcTemplate.update("DELETE FROM app_user");
    }

    @Test
    void registerCreatesUserWithBcryptHash() throws Exception {
        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(credentials("alice", "s3cret")))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.username").value("alice"));

        Integer count = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM app_user WHERE username = ?", Integer.class, "alice");
        assertEquals(1, count);

        String storedHash = jdbcTemplate.queryForObject(
                "SELECT password_hash FROM app_user WHERE username = ?", String.class, "alice");
        assertNotEquals("s3cret", storedHash);
        assertTrue(storedHash.startsWith("$2"), "expected a BCrypt hash, got " + storedHash);
    }

    @Test
    void duplicateUsernameReturnsConflict() throws Exception {
        register("bob", "pw");

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(credentials("bob", "another-password")))
                .andExpect(status().isConflict());
    }

    @Test
    void loginSuccessReturnsUsableToken() throws Exception {
        register("carol", "correct-password");

        MvcResult result = mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(credentials("carol", "correct-password")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value("carol"))
                .andExpect(jsonPath("$.expiresIn").value(3600))
                .andReturn();

        JsonNode body = objectMapper.readTree(result.getResponse().getContentAsString());
        String token = body.get("token").asText();
        assertFalse(token.isBlank());
        assertEquals("carol", jwtTokenProvider.parseToken(token));
    }

    @Test
    void wrongPasswordReturnsUnauthorized() throws Exception {
        register("dave", "right-password");

        mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(credentials("dave", "wrong-password")))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void unknownUserReturnsUnauthorized() throws Exception {
        mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(credentials("nobody", "whatever")))
                .andExpect(status().isUnauthorized());
    }

    private void register(String username, String password) throws Exception {
        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(credentials(username, password)))
                .andExpect(status().isCreated());
    }

    private String credentials(String username, String password) throws Exception {
        return objectMapper.writeValueAsString(
                new AuthController.Credentials(username, password));
    }
}
