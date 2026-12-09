package com.collabdoc.auth;

import java.util.List;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Registration and login endpoints.
 *
 * <p>This round only establishes identity; it does not attach any document
 * ACL decisions to the resulting token.</p>
 */
@RestController
@RequestMapping("/api/auth")
public class AuthController {

    private final JdbcTemplate jdbcTemplate;
    private final JwtTokenProvider jwtTokenProvider;
    private final BCryptPasswordEncoder passwordEncoder = new BCryptPasswordEncoder();

    public AuthController(JdbcTemplate jdbcTemplate, JwtTokenProvider jwtTokenProvider) {
        this.jdbcTemplate = jdbcTemplate;
        this.jwtTokenProvider = jwtTokenProvider;
    }

    /**
     * Creates an account.  The plain-text password never reaches the database;
     * only its BCrypt hash is stored.
     */
    @PostMapping("/register")
    public ResponseEntity<?> register(@RequestBody(required = false) Credentials credentials) {
        if (!isValid(credentials)) {
            return ResponseEntity.badRequest()
                    .body(new ErrorResponse("username and password are required"));
        }
        try {
            jdbcTemplate.update(
                    "INSERT INTO app_user (username, password_hash) VALUES (?, ?)",
                    credentials.username(),
                    passwordEncoder.encode(credentials.password()));
        } catch (DataIntegrityViolationException e) {
            // The unique constraint on username is the expected conflict.
            return ResponseEntity.status(HttpStatus.CONFLICT)
                    .body(new ErrorResponse("username already exists"));
        }
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(new RegisterResponse(credentials.username()));
    }

    /**
     * Verifies the password and returns a signed token on success.
     */
    @PostMapping("/login")
    public ResponseEntity<?> login(@RequestBody(required = false) Credentials credentials) {
        if (!isValid(credentials)) {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED)
                    .body(new ErrorResponse("invalid username or password"));
        }

        List<String> passwordHashes = jdbcTemplate.query(
                "SELECT password_hash FROM app_user WHERE username = ?",
                (rs, rowNum) -> rs.getString("password_hash"),
                credentials.username());

        if (passwordHashes.isEmpty()
                || !passwordEncoder.matches(credentials.password(), passwordHashes.get(0))) {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED)
                    .body(new ErrorResponse("invalid username or password"));
        }

        String token = jwtTokenProvider.generateToken(credentials.username());
        return ResponseEntity.ok(
                new TokenResponse(token, credentials.username(), jwtTokenProvider.getTtlSeconds()));
    }

    private static boolean isValid(Credentials credentials) {
        return credentials != null
                && credentials.username() != null
                && !credentials.username().isBlank()
                && credentials.password() != null
                && !credentials.password().isBlank();
    }

    public record Credentials(String username, String password) {
    }

    public record TokenResponse(String token, String username, long expiresIn) {
    }

    public record RegisterResponse(String username) {
    }

    public record ErrorResponse(String error) {
    }
}
