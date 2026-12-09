package com.collabdoc.comment;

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
 * Comment CRUD anchored to CRDT character positions.
 *
 * <p>Bearer-token handling mirrors {@code DocAccessController} exactly: every
 * endpoint expects {@code Authorization: Bearer <token>}, and a missing or
 * invalid token is answered with 401 by {@link #handleInvalidToken}.  A valid
 * token for a user with no role on the document is answered with 403.</p>
 *
 * <p>Permissions:</p>
 * <ul>
 *   <li>list: any role on the document (OWNER, EDITOR or VIEWER)</li>
 *   <li>create: OWNER or EDITOR (VIEWER gets 403)</li>
 *   <li>resolve / delete: the document OWNER or the comment's author when that
 *       author is an EDITOR; any other EDITOR gets 403 and a VIEWER always
 *       gets 403</li>
 * </ul>
 */
@RestController
@RequestMapping("/api/docs")
public class CommentController {

    private static final String BEARER_PREFIX = "Bearer ";

    private final CommentService commentService;
    private final AclService aclService;
    private final JwtTokenProvider jwtTokenProvider;

    public CommentController(CommentService commentService,
                             AclService aclService,
                             JwtTokenProvider jwtTokenProvider) {
        this.commentService = commentService;
        this.aclService = aclService;
        this.jwtTokenProvider = jwtTokenProvider;
    }

    /**
     * Creates a top-level comment or a reply.
     *
     * <p>{@code content} must not be blank and both anchor fields are
     * required; a missing or blank value is answered with 400.  A
     * {@code parentId} that does not name a comment on this document is also
     * answered with 400.  The created comment (including its generated id and
     * derived {@code orphaned} flag) is returned with 201.</p>
     */
    @PostMapping("/{docId}/comments")
    public ResponseEntity<Comment> create(
            @PathVariable String docId,
            @RequestBody(required = false) CreateCommentRequest request,
            @RequestHeader(name = "Authorization", required = false) String authorization) {
        String username = currentUser(authorization);
        DocRole role = requireRole(docId, username);
        if (!role.canWrite()) {
            throw new AccessDeniedException(
                    "only OWNER or EDITOR may create comments");
        }
        if (request == null || isBlank(request.content())) {
            throw new CommentValidationException("content is required");
        }
        if (request.anchorLamport() == null || isBlank(request.anchorSiteId())) {
            throw new CommentValidationException(
                    "anchorLamport and anchorSiteId are required");
        }

        Comment created = commentService.create(docId, username, request.content(),
                request.anchorLamport(), request.anchorSiteId(), request.parentId());
        return ResponseEntity.status(HttpStatus.CREATED).body(created);
    }

    /**
     * Lists comments newest first.
     *
     * @param resolved {@code false} (default) for open comments, {@code true}
     *        for resolved comments, {@code all} for both
     */
    @GetMapping("/{docId}/comments")
    public ResponseEntity<List<Comment>> list(
            @PathVariable String docId,
            @RequestParam(name = "resolved", required = false, defaultValue = "false")
            String resolved,
            @RequestHeader(name = "Authorization", required = false) String authorization) {
        String username = currentUser(authorization);
        requireRole(docId, username);
        return ResponseEntity.ok(commentService.list(docId, parseResolved(resolved)));
    }

    /**
     * Resolves or reopens a comment.
     *
     * <p>The body is optional.  With no body (or {@code {"resolved": null}})
     * the current flag is toggled; with {@code {"resolved": true}} or
     * {@code {"resolved": false}} the flag is set explicitly.  The updated
     * comment is returned.</p>
     */
    @PostMapping("/{docId}/comments/{id}/resolve")
    public ResponseEntity<Comment> resolve(
            @PathVariable String docId,
            @PathVariable long id,
            @RequestBody(required = false) ResolveRequest request,
            @RequestHeader(name = "Authorization", required = false) String authorization) {
        String username = currentUser(authorization);
        DocRole role = requireRole(docId, username);
        Comment comment = commentService.get(docId, id);
        requireModerator(role, username, comment);

        Boolean explicit = (request == null) ? null : request.resolved();
        return ResponseEntity.ok(commentService.resolve(docId, id, explicit));
    }

    /**
     * Deletes a comment and all of its replies.
     */
    @DeleteMapping("/{docId}/comments/{id}")
    public ResponseEntity<Void> delete(
            @PathVariable String docId,
            @PathVariable long id,
            @RequestHeader(name = "Authorization", required = false) String authorization) {
        String username = currentUser(authorization);
        DocRole role = requireRole(docId, username);
        Comment comment = commentService.get(docId, id);
        requireModerator(role, username, comment);

        commentService.delete(docId, id);
        return ResponseEntity.noContent().build();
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

    @ExceptionHandler(CommentNotFoundException.class)
    public ResponseEntity<ErrorResponse> handleNotFound(CommentNotFoundException e) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND)
                .body(new ErrorResponse(e.getMessage()));
    }

    @ExceptionHandler(CommentValidationException.class)
    public ResponseEntity<ErrorResponse> handleValidation(CommentValidationException e) {
        return ResponseEntity.badRequest().body(new ErrorResponse(e.getMessage()));
    }

    private DocRole requireRole(String docId, String username) {
        DocRole role = aclService.roleFor(docId, username);
        if (role == null) {
            throw new AccessDeniedException("no access to this document");
        }
        return role;
    }

    /**
     * Resolve/delete is reserved for the document OWNER and for an EDITOR
     * acting on their own comment.
     */
    private static void requireModerator(DocRole role, String username, Comment comment) {
        if (role == DocRole.OWNER) {
            return;
        }
        if (role == DocRole.EDITOR && comment.author().equals(username)) {
            return;
        }
        throw new AccessDeniedException(
                "only the comment author or the document OWNER may modify this comment");
    }

    private static Boolean parseResolved(String value) {
        if (value == null || value.isBlank() || "false".equalsIgnoreCase(value)) {
            return Boolean.FALSE;
        }
        if ("true".equalsIgnoreCase(value)) {
            return Boolean.TRUE;
        }
        if ("all".equalsIgnoreCase(value)) {
            return null;
        }
        throw new CommentValidationException(
                "resolved must be one of true, false, all");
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

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }

    public record CreateCommentRequest(
            String content, Long anchorLamport, String anchorSiteId, Long parentId) {
    }

    public record ResolveRequest(Boolean resolved) {
    }

    public record ErrorResponse(String error) {
    }
}
