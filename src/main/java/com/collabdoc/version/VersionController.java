package com.collabdoc.version;

import com.collabdoc.auth.AccessDeniedException;
import com.collabdoc.auth.AclService;
import com.collabdoc.auth.DocRole;
import com.collabdoc.auth.InvalidTokenException;
import com.collabdoc.auth.JwtTokenProvider;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Version history API: save, list, diff and restore document versions.
 *
 * <p>Bearer-token handling mirrors {@code DocAccessController} exactly: every
 * endpoint expects {@code Authorization: Bearer <token>}, a missing or invalid
 * token is answered with 401, and a valid token for a user with no role on the
 * document is answered with 403.</p>
 *
 * <p>Permissions:</p>
 * <ul>
 *   <li>list versions and diff: any role (OWNER, EDITOR, VIEWER)</li>
 *   <li>create version and restore: OWNER or EDITOR only (VIEWER gets 403)</li>
 *   <li>delete version: OWNER only (EDITOR and VIEWER get 403)</li>
 * </ul>
 *
 * <p>Restoring or deleting a version number that does not exist is answered
 * with <strong>404</strong>.</p>
 */
@RestController
@RequestMapping("/api/docs")
public class VersionController {

    private static final String BEARER_PREFIX = "Bearer ";

    private final VersionService versionService;
    private final AclService aclService;
    private final JwtTokenProvider jwtTokenProvider;

    public VersionController(VersionService versionService,
                             AclService aclService,
                             JwtTokenProvider jwtTokenProvider) {
        this.versionService = versionService;
        this.aclService = aclService;
        this.jwtTokenProvider = jwtTokenProvider;
    }

    /**
     * Saves the current replayed content as the next version number.
     */
    @PostMapping("/{docId}/versions")
    public ResponseEntity<VersionSummary> create(
            @PathVariable String docId,
            @RequestBody(required = false) CreateVersionRequest request,
            @RequestHeader(name = "Authorization", required = false) String authorization) {
        String username = currentUser(authorization);
        requireWrite(requireRole(docId, username), "create versions");

        String label = (request == null) ? null : request.label();
        VersionSummary created = versionService.create(docId, username, label);
        return ResponseEntity.status(HttpStatus.CREATED).body(created);
    }

    /**
     * Lists versions newest-first.
     */
    @GetMapping("/{docId}/versions")
    public ResponseEntity<List<VersionSummary>> list(
            @PathVariable String docId,
            @RequestHeader(name = "Authorization", required = false) String authorization) {
        String username = currentUser(authorization);
        requireRole(docId, username);
        return ResponseEntity.ok(versionService.list(docId));
    }

    /**
     * Restores an older version by appending operations to the op log, and
     * returns the number of appended operations plus the pre-restore
     * checkpoint version number.
     *
     * <p>The optional body {@code {"checkpoint": true|false}} controls whether
     * the replaced state is saved as a new version.  When the body is absent,
     * or {@code checkpoint} is null, the default is {@code true} for backwards
     * compatibility.  With {@code checkpoint: false} the response's
     * {@code newVersionNo} is {@code 0}.</p>
     */
    @PostMapping("/{docId}/versions/{versionNo}/restore")
    public ResponseEntity<RestoreResult> restore(
            @PathVariable String docId,
            @PathVariable int versionNo,
            @RequestBody(required = false) RestoreRequest request,
            @RequestHeader(name = "Authorization", required = false) String authorization) {
        String username = currentUser(authorization);
        requireWrite(requireRole(docId, username), "restore versions");
        boolean checkpoint = (request == null || request.checkpoint() == null)
                ? true
                : request.checkpoint();
        return ResponseEntity.ok(
                versionService.restore(docId, versionNo, username, checkpoint));
    }

    /**
     * Deletes one saved version.  Only the OWNER may delete; {@code op_log}
     * and the document content are unaffected.
     *
     * @return 204 on success, 403 for EDITOR/VIEWER, 404 when the version does
     *         not exist
     */
    @DeleteMapping("/{docId}/versions/{versionNo}")
    public ResponseEntity<Void> delete(
            @PathVariable String docId,
            @PathVariable int versionNo,
            @RequestHeader(name = "Authorization", required = false) String authorization) {
        String username = currentUser(authorization);
        DocRole role = requireRole(docId, username);
        if (role != DocRole.OWNER) {
            throw new AccessDeniedException("only OWNER may delete versions");
        }
        versionService.delete(docId, versionNo);
        return ResponseEntity.noContent().build();
    }

    /**
     * Line-level diff from {@code from} to {@code to}.  {@code to} accepts a
     * version number or the literal {@code current}.
     */
    @GetMapping("/{docId}/versions/diff")
    public ResponseEntity<VersionDiff> diff(
            @PathVariable String docId,
            @RequestParam(name = "from") int from,
            @RequestParam(name = "to", required = false) String to,
            @RequestHeader(name = "Authorization", required = false) String authorization) {
        String username = currentUser(authorization);
        requireRole(docId, username);
        return ResponseEntity.ok(versionService.diff(docId, from, to));
    }

    @ExceptionHandler(InvalidTokenException.class)
    public ResponseEntity<ErrorResponse> handleInvalidToken(InvalidTokenException e) {
        return ResponseEntity.status(HttpStatus.UNAUTHORIZED)
                .body(new ErrorResponse("invalid or missing token"));
    }

    @ExceptionHandler(AccessDeniedException.class)
    public ResponseEntity<ErrorResponse> handleAccessDenied(AccessDeniedException e) {
        return ResponseEntity.status(HttpStatus.FORBIDDEN)
                .body(new ErrorResponse(e.getMessage()));
    }

    @ExceptionHandler(VersionNotFoundException.class)
    public ResponseEntity<ErrorResponse> handleNotFound(VersionNotFoundException e) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND)
                .body(new ErrorResponse(e.getMessage()));
    }

    @ExceptionHandler(VersionValidationException.class)
    public ResponseEntity<ErrorResponse> handleValidation(VersionValidationException e) {
        return ResponseEntity.badRequest().body(new ErrorResponse(e.getMessage()));
    }

    private DocRole requireRole(String docId, String username) {
        DocRole role = aclService.roleFor(docId, username);
        if (role == null) {
            throw new AccessDeniedException("no access to this document");
        }
        return role;
    }

    private static void requireWrite(DocRole role, String action) {
        if (!role.canWrite()) {
            throw new AccessDeniedException(
                    "only OWNER or EDITOR may " + action);
        }
    }

    /**
     * Resolves the bearer token to a username, exactly as
     * {@code DocAccessController} does.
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

    public record CreateVersionRequest(String label) {
    }

    public record RestoreRequest(Boolean checkpoint) {
    }

    public record ErrorResponse(String error) {
    }
}
