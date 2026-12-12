package com.collabdoc.style;

import com.collabdoc.auth.AccessDeniedException;
import com.collabdoc.auth.AclService;
import com.collabdoc.auth.DocRole;
import com.collabdoc.auth.InvalidTokenException;
import com.collabdoc.auth.JwtTokenProvider;
import java.util.ArrayList;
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
 * Style read/write endpoints for one document.
 *
 * <p>Bearer-token handling mirrors {@code CommentController}: a missing or
 * invalid token is answered with 401, and a valid token without a role on the
 * document with 403.  Any role may read the full style table; only OWNER and
 * EDITOR may write.</p>
 *
 * <p>The table is small (one winning row per character and attribute) and
 * clients fetch it whole after a {@code SYNC}; there is no incremental diff
 * endpoint.</p>
 */
@RestController
@RequestMapping("/api/docs")
public class StyleController {

    private static final String BEARER_PREFIX = "Bearer ";

    /** A batch larger than this is rejected instead of applied partially. */
    private static final int MAX_OPS_PER_REQUEST = 500;

    private final StyleService styleService;
    private final AclService aclService;
    private final JwtTokenProvider jwtTokenProvider;

    public StyleController(StyleService styleService,
                           AclService aclService,
                           JwtTokenProvider jwtTokenProvider) {
        this.styleService = styleService;
        this.aclService = aclService;
        this.jwtTokenProvider = jwtTokenProvider;
    }

    /**
     * Returns every winning style row of the document.
     *
     * <p>Any role on the document may read: styles are part of what a VIEWER
     * is allowed to see.</p>
     */
    @GetMapping("/{docId}/styles")
    public ResponseEntity<List<StyleOp>> styles(
            @PathVariable String docId,
            @RequestHeader(name = "Authorization", required = false) String authorization) {
        String username = currentUser(authorization);
        requireRole(docId, username);
        return ResponseEntity.ok(styleService.styles(docId));
    }

    /**
     * Applies a batch of style operations and returns the document's resulting
     * full style table.
     *
     * <p>Each operation is resolved by last-writer-wins independently, so a
     * stale operation in the batch is accepted and simply does not land.  The
     * body is <code>{"ops":[...]}</code>, at most {@value #MAX_OPS_PER_REQUEST}
     * operations; the path's document id is authoritative and a mismatching
     * {@code docId} in an operation is rejected.</p>
     */
    @PostMapping("/{docId}/styles")
    public ResponseEntity<List<StyleOp>> apply(
            @PathVariable String docId,
            @RequestBody(required = false) StylesRequest request,
            @RequestHeader(name = "Authorization", required = false) String authorization) {
        String username = currentUser(authorization);
        DocRole role = requireRole(docId, username);
        if (!role.canWrite()) {
            throw new AccessDeniedException("only OWNER or EDITOR may change styles");
        }
        if (request == null || request.ops() == null) {
            throw new StyleValidationException("ops is required");
        }
        if (request.ops().size() > MAX_OPS_PER_REQUEST) {
            throw new StyleValidationException(
                    "at most " + MAX_OPS_PER_REQUEST + " style operations per request");
        }

        List<StyleOp> normalized = new ArrayList<>(request.ops().size());
        for (StyleOp op : request.ops()) {
            if (op == null) {
                throw new StyleValidationException("ops must not contain null");
            }
            if (op.docId() != null && !op.docId().equals(docId)) {
                throw new StyleValidationException(
                        "operation docId does not match the path document");
            }
            normalized.add(new StyleOp(docId, op.targetLamport(), op.targetSiteId(),
                    op.attr(), op.value(), op.lamport(), op.siteId()));
        }
        normalized.forEach(styleService::apply);
        return ResponseEntity.ok(styleService.styles(docId));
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

    @ExceptionHandler(StyleValidationException.class)
    public ResponseEntity<ErrorResponse> handleValidation(StyleValidationException e) {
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

    public record StylesRequest(List<StyleOp> ops) {
    }

    public record ErrorResponse(String error) {
    }
}
