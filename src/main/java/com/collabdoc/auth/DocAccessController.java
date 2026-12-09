package com.collabdoc.auth;

import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Document access lookup and grant endpoints.
 *
 * <p>The frontend needs to tell "your session expired" (401) apart from "you
 * are signed in but this document is not yours" (200 with a null role on a
 * claimed document).  It also needs an entry point for an owner to share a
 * document with collaborators.</p>
 *
 * <p>Every endpoint expects {@code Authorization: Bearer <token>}; a missing
 * or invalid token is answered with 401 by {@link #handleInvalidToken}.</p>
 */
@RestController
@RequestMapping("/api/docs")
public class DocAccessController {

    private static final String BEARER_PREFIX = "Bearer ";

    private final AclService aclService;
    private final JwtTokenProvider jwtTokenProvider;

    public DocAccessController(AclService aclService, JwtTokenProvider jwtTokenProvider) {
        this.aclService = aclService;
        this.jwtTokenProvider = jwtTokenProvider;
    }

    /**
     * Reports the caller's role on the document and whether anybody has
     * claimed it yet.  A signed-in user without access gets 200 with a null
     * role, not 401: the token is fine, the document is simply not shared
     * with them.
     */
    @GetMapping("/{docId}/role")
    public ResponseEntity<RoleResponse> role(
            @PathVariable String docId,
            @RequestHeader(name = "Authorization", required = false) String authorization) {
        String username = currentUser(authorization);
        DocRole role = aclService.roleFor(docId, username);
        boolean claimed = !aclService.members(docId).isEmpty();
        return ResponseEntity.ok(new RoleResponse(docId, username, role, claimed));
    }

    /**
     * Grants {@code role} on the document to another user.  Only the current
     * owner may do this.
     */
    @PostMapping("/{docId}/grant")
    public ResponseEntity<?> grant(
            @PathVariable String docId,
            @RequestBody(required = false) GrantRequest request,
            @RequestHeader(name = "Authorization", required = false) String authorization) {
        String username = currentUser(authorization);

        if (request == null
                || request.username() == null || request.username().isBlank()
                || request.role() == null || request.role().isBlank()) {
            return ResponseEntity.badRequest()
                    .body(new ErrorResponse("username and role are required"));
        }
        DocRole role = parseRole(request.role());
        if (role == null) {
            return ResponseEntity.badRequest()
                    .body(new ErrorResponse("role must be one of OWNER, EDITOR, VIEWER"));
        }
        if (aclService.roleFor(docId, username) != DocRole.OWNER) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN)
                    .body(new ErrorResponse("only the OWNER of this document may grant access"));
        }

        aclService.grant(docId, username, request.username(), role);
        return ResponseEntity.ok(new GrantResponse(docId, request.username(), role));
    }

    /**
     * Lists the users and roles on the document.  Any role on the document is
     * enough to see the member list.
     */
    @GetMapping("/{docId}/members")
    public ResponseEntity<?> members(
            @PathVariable String docId,
            @RequestHeader(name = "Authorization", required = false) String authorization) {
        String username = currentUser(authorization);
        if (aclService.roleFor(docId, username) == null) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN)
                    .body(new ErrorResponse("no access to this document"));
        }
        return ResponseEntity.ok(new MembersResponse(docId, aclService.members(docId)));
    }

    @ExceptionHandler(InvalidTokenException.class)
    public ResponseEntity<ErrorResponse> handleInvalidToken(InvalidTokenException e) {
        return ResponseEntity.status(HttpStatus.UNAUTHORIZED)
                .body(new ErrorResponse("invalid or missing token"));
    }

    /**
     * Resolves the bearer token to a username.
     *
     * @throws InvalidTokenException when the header is absent, malformed, or
     *         carries an invalid/expired token
     */
    private String currentUser(String authorization) {
        if (authorization == null
                || !authorization.regionMatches(true, 0, BEARER_PREFIX, 0,
                        BEARER_PREFIX.length())) {
            throw new InvalidTokenException("Missing or malformed Authorization header");
        }
        String token = authorization.substring(BEARER_PREFIX.length()).trim();
        if (token.isEmpty()) {
            throw new InvalidTokenException("Token is missing");
        }
        return jwtTokenProvider.parseToken(token);
    }

    private static DocRole parseRole(String value) {
        try {
            return DocRole.valueOf(value);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    public record RoleResponse(String docId, String username, DocRole role, boolean claimed) {
    }

    public record GrantRequest(String username, String role) {
    }

    public record GrantResponse(String docId, String username, DocRole role) {
    }

    public record MembersResponse(String docId, List<AclService.Member> members) {
    }

    public record ErrorResponse(String error) {
    }
}
