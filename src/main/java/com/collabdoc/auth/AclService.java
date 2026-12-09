package com.collabdoc.auth;

import java.util.List;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * Per-document access control backed by the {@code doc_acl} table.
 *
 * <p>A document starts unclaimed: it has no rows, and the first authenticated
 * user to open it becomes its {@link DocRole#OWNER owner}.  From then on only
 * an owner may grant access to other users.</p>
 */
@Component
public class AclService {

    private final JdbcTemplate jdbcTemplate;

    public AclService(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    /**
     * Looks up the role {@code username} holds on {@code docId}.
     *
     * @return the role, or {@code null} when the user has no access (or the
     *         document has no ACL rows at all)
     */
    public DocRole roleFor(String docId, String username) {
        if (isBlank(docId) || isBlank(username)) {
            return null;
        }
        List<String> roles = jdbcTemplate.query(
                "SELECT `role` FROM doc_acl WHERE doc_id = ? AND username = ?",
                (rs, rowNum) -> rs.getString("role"),
                docId, username);
        return roles.isEmpty() ? null : parseRole(roles.get(0));
    }

    /**
     * Lists every user with an ACL entry on {@code docId}, ordered by username.
     *
     * @return the members and their roles; empty when the document is
     *         unclaimed or {@code docId} is blank
     */
    public List<Member> members(String docId) {
        if (isBlank(docId)) {
            return List.of();
        }
        return jdbcTemplate.query(
                        "SELECT username, `role` FROM doc_acl WHERE doc_id = ? ORDER BY username",
                        (rs, rowNum) -> new Member(
                                rs.getString("username"), parseRole(rs.getString("role"))),
                        docId)
                .stream()
                .filter(member -> member.role() != null)
                .toList();
    }

    /**
     * Grants {@code role} on {@code docId} to {@code targetUsername}.
     *
     * @param ownerUsername the user performing the grant; must currently be
     *        the document owner
     * @throws AccessDeniedException when {@code ownerUsername} is not the
     *         owner of {@code docId}
     */
    public DocRole grant(String docId, String ownerUsername, String targetUsername, DocRole role) {
        if (isBlank(docId) || isBlank(ownerUsername) || isBlank(targetUsername) || role == null) {
            throw new IllegalArgumentException("docId, usernames and role are required");
        }
        if (roleFor(docId, ownerUsername) != DocRole.OWNER) {
            throw new AccessDeniedException(
                    "Only the OWNER of document " + docId + " may grant access");
        }
        upsert(docId, targetUsername, role);
        return role;
    }

    /**
     * Claims an unclaimed document for {@code username}, making that user its
     * owner.  A document that already has ACL rows is left untouched, so a
     * later visitor cannot take ownership.
     *
     * @return the user's resulting role, or {@code null} when the document is
     *         already claimed by somebody else
     */
    public DocRole ensureOwner(String docId, String username) {
        if (isBlank(docId) || isBlank(username)) {
            return null;
        }
        Long count = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM doc_acl WHERE doc_id = ?", Long.class, docId);
        if (count == null || count == 0) {
            try {
                insert(docId, username, DocRole.OWNER);
            } catch (DuplicateKeyException e) {
                // A concurrent handshake claimed the document first.  The
                // unique primary key keeps exactly one owner.
            }
        }
        return roleFor(docId, username);
    }

    private void upsert(String docId, String username, DocRole role) {
        int updated = jdbcTemplate.update(
                "UPDATE doc_acl SET `role` = ? WHERE doc_id = ? AND username = ?",
                role.name(), docId, username);
        if (updated > 0) {
            return;
        }
        try {
            insert(docId, username, role);
        } catch (DuplicateKeyException e) {
            // Raced with another grant for the same user; apply ours last.
            jdbcTemplate.update(
                    "UPDATE doc_acl SET `role` = ? WHERE doc_id = ? AND username = ?",
                    role.name(), docId, username);
        }
    }

    private void insert(String docId, String username, DocRole role) {
        jdbcTemplate.update(
                "INSERT INTO doc_acl (doc_id, username, `role`) VALUES (?, ?, ?)",
                docId, username, role.name());
    }

    private static DocRole parseRole(String value) {
        try {
            return DocRole.valueOf(value);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }

    /**
     * A single ACL entry: the user and the role they hold on the document.
     */
    public record Member(String username, DocRole role) {
    }
}
