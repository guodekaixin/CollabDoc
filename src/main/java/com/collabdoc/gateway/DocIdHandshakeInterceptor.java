package com.collabdoc.gateway;

import com.collabdoc.auth.AclService;
import com.collabdoc.auth.DocRole;
import com.collabdoc.auth.InvalidTokenException;
import com.collabdoc.auth.JwtTokenProvider;
import com.collabdoc.crdt.VectorClock;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.WebSocketHandler;
import org.springframework.web.socket.server.HandshakeInterceptor;
import org.springframework.web.util.UriUtils;

/**
 * Extracts the {@code docId} from the handshake path {@code /ws/doc/{docId}},
 * authenticates the caller from the required {@code token} query parameter,
 * authorizes the caller against the document's ACL, and stores the resulting
 * identity in the WebSocket session attributes.
 */
@Component
public class DocIdHandshakeInterceptor implements HandshakeInterceptor {

    static final String DOC_ID_ATTRIBUTE = "docId";
    static final String USERNAME_ATTRIBUTE = "username";
    static final String ROLE_ATTRIBUTE = "role";
    static final String LAST_LAMPORT_ATTRIBUTE = "lastLamport";
    static final String VECTOR_ATTRIBUTE = "vector";
    private static final String TOKEN_PARAMETER = "token";
    private static final String DOC_PATH_PREFIX = "/ws/doc/";

    private final JwtTokenProvider jwtTokenProvider;
    private final AclService aclService;

    public DocIdHandshakeInterceptor(JwtTokenProvider jwtTokenProvider, AclService aclService) {
        this.jwtTokenProvider = jwtTokenProvider;
        this.aclService = aclService;
    }

    @Override
    public boolean beforeHandshake(ServerHttpRequest request, ServerHttpResponse response,
                                   WebSocketHandler wsHandler, Map<String, Object> attributes) {
        String docId = extractDocId(request.getURI().getPath());
        if (docId == null) {
            response.setStatusCode(HttpStatus.BAD_REQUEST);
            return false;
        }

        String query = request.getURI().getQuery();
        String token = queryParameter(query, TOKEN_PARAMETER);
        if (token == null || token.isBlank()) {
            response.setStatusCode(HttpStatus.UNAUTHORIZED);
            return false;
        }

        String username;
        try {
            username = jwtTokenProvider.parseToken(UriUtils.decode(token, StandardCharsets.UTF_8));
        } catch (InvalidTokenException | IllegalArgumentException e) {
            response.setStatusCode(HttpStatus.UNAUTHORIZED);
            return false;
        }

        DocRole role = aclService.roleFor(docId, username);
        if (role == null) {
            // Unclaimed document: the first authenticated visitor owns it.
            // An already-claimed document returns null and is rejected below.
            role = aclService.ensureOwner(docId, username);
        }
        if (role == null) {
            response.setStatusCode(HttpStatus.FORBIDDEN);
            return false;
        }

        attributes.put(DOC_ID_ATTRIBUTE, docId);
        attributes.put(USERNAME_ATTRIBUTE, username);
        attributes.put(ROLE_ATTRIBUTE, role);
        Long lastLamport = parseLastLamport(query);
        if (lastLamport != null) {
            attributes.put(LAST_LAMPORT_ATTRIBUTE, lastLamport);
        }
        VectorClock vector = parseVector(query);
        if (vector != null) {
            attributes.put(VECTOR_ATTRIBUTE, vector);
        }
        return true;
    }

    /**
     * Reads the optional {@code lastLamport} query parameter from the
     * handshake URI.  A missing or malformed value means "nothing seen yet".
     */
    static Long parseLastLamport(String query) {
        if (query == null || query.isEmpty()) {
            return null;
        }
        for (String pair : query.split("&")) {
            int equals = pair.indexOf('=');
            String key = (equals < 0) ? pair : pair.substring(0, equals);
            if (LAST_LAMPORT_ATTRIBUTE.equals(key)) {
                String value = (equals < 0) ? "0" : pair.substring(equals + 1);
                try {
                    return Math.max(0L, Long.parseLong(value));
                } catch (NumberFormatException e) {
                    return null;
                }
            }
        }
        return null;
    }

    /**
     * Reads the optional {@code vector} query parameter from the handshake URI,
     * for example {@code ?vector=A:5,C:4}.  A missing, blank or malformed
     * value means the client did not announce a vector; the handler then falls
     * back to the legacy {@code lastLamport} path.
     */
    static VectorClock parseVector(String query) {
        String value = queryParameter(query, VECTOR_ATTRIBUTE);
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            return VectorClock.parse(value);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static String queryParameter(String query, String name) {
        if (query == null || query.isEmpty()) {
            return null;
        }
        for (String pair : query.split("&")) {
            int equals = pair.indexOf('=');
            String key = (equals < 0) ? pair : pair.substring(0, equals);
            if (name.equals(key)) {
                return (equals < 0) ? "" : pair.substring(equals + 1);
            }
        }
        return null;
    }

    @Override
    public void afterHandshake(ServerHttpRequest request, ServerHttpResponse response,
                               WebSocketHandler wsHandler, Exception exception) {
        // Nothing to do.
    }

    /**
     * @return the decoded document id, or {@code null} when the path does not
     *         point at a valid {@code /ws/doc/{docId}} endpoint
     */
    static String extractDocId(String path) {
        if (path == null) {
            return null;
        }
        int start = path.indexOf(DOC_PATH_PREFIX);
        if (start < 0) {
            return null;
        }
        String segment = path.substring(start + DOC_PATH_PREFIX.length());
        while (segment.endsWith("/")) {
            segment = segment.substring(0, segment.length() - 1);
        }
        if (segment.isEmpty() || segment.contains("/")) {
            return null;
        }
        return UriUtils.decode(segment, StandardCharsets.UTF_8);
    }
}
