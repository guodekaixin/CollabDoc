package com.collabdoc.auth;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;

/**
 * ACL persistence and authorization rules against the embedded H2 test profile.
 */
@SpringBootTest
@ActiveProfiles("test")
class AclServiceTest {

    @Autowired
    private AclService aclService;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @BeforeEach
    void cleanAcl() {
        jdbcTemplate.update("DELETE FROM doc_acl");
    }

    @Test
    void roleForReturnsNullForUnknownUsersAndDocuments() {
        assertNull(aclService.roleFor("doc", "alice"));
        aclService.ensureOwner("doc", "owner");

        assertNull(aclService.roleFor("doc", "alice"));
        assertNull(aclService.roleFor("other-doc", "owner"));
    }

    @Test
    void firstVisitorBecomesOwnerAndLaterVisitorsCannotClaimTheDocument() {
        assertEquals(DocRole.OWNER, aclService.ensureOwner("doc", "alice"));

        assertNull(aclService.ensureOwner("doc", "bob"));
        assertEquals(DocRole.OWNER, aclService.roleFor("doc", "alice"));
        assertNull(aclService.roleFor("doc", "bob"));
    }

    @Test
    void ownerCanGrantEditorAndViewerRoles() {
        aclService.ensureOwner("doc", "alice");

        assertEquals(DocRole.EDITOR,
                aclService.grant("doc", "alice", "bob", DocRole.EDITOR));
        assertEquals(DocRole.EDITOR, aclService.roleFor("doc", "bob"));

        assertEquals(DocRole.VIEWER,
                aclService.grant("doc", "alice", "carol", DocRole.VIEWER));
        assertEquals(DocRole.VIEWER, aclService.roleFor("doc", "carol"));
    }

    @Test
    void grantingAgainUpdatesTheExistingRole() {
        aclService.ensureOwner("doc", "alice");
        aclService.grant("doc", "alice", "bob", DocRole.VIEWER);

        aclService.grant("doc", "alice", "bob", DocRole.EDITOR);

        assertEquals(DocRole.EDITOR, aclService.roleFor("doc", "bob"));
    }

    @Test
    void editorCannotGrantAccess() {
        aclService.ensureOwner("doc", "alice");
        aclService.grant("doc", "alice", "bob", DocRole.EDITOR);

        assertThrows(AccessDeniedException.class,
                () -> aclService.grant("doc", "bob", "carol", DocRole.VIEWER));
        assertNull(aclService.roleFor("doc", "carol"));
    }

    @Test
    void userWithNoRoleCannotGrantAccess() {
        aclService.ensureOwner("doc", "alice");

        assertThrows(AccessDeniedException.class,
                () -> aclService.grant("doc", "nobody", "carol", DocRole.VIEWER));
    }

    @Test
    void membersListsEveryUserAndRoleForTheDocument() {
        aclService.ensureOwner("doc", "alice");
        aclService.grant("doc", "alice", "bob", DocRole.EDITOR);
        aclService.grant("doc", "alice", "carol", DocRole.VIEWER);

        List<AclService.Member> members = aclService.members("doc");

        assertEquals(List.of(
                new AclService.Member("alice", DocRole.OWNER),
                new AclService.Member("bob", DocRole.EDITOR),
                new AclService.Member("carol", DocRole.VIEWER)), members);
    }

    @Test
    void membersIsEmptyForUnknownAndBlankDocuments() {
        assertTrue(aclService.members("unknown-doc").isEmpty());
        assertTrue(aclService.members(null).isEmpty());
    }

    @Test
    void rolePermissionsFollowTheHierarchy() {
        assertTrue(DocRole.OWNER.canWrite());
        assertTrue(DocRole.OWNER.canManage());

        assertTrue(DocRole.EDITOR.canWrite());
        assertFalse(DocRole.EDITOR.canManage());

        assertFalse(DocRole.VIEWER.canWrite());
        assertFalse(DocRole.VIEWER.canManage());
    }
}
