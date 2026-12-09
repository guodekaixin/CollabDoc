package com.collabdoc.auth;

/**
 * Access level a user holds on a single document.
 *
 * <p>Roles are ordered from most to least privileged: an {@code OWNER} may
 * manage access and edit, an {@code EDITOR} may edit, and a {@code VIEWER}
 * may only read.</p>
 */
public enum DocRole {

    OWNER,
    EDITOR,
    VIEWER;

    /**
     * @return {@code true} when this role may change the document content
     */
    public boolean canWrite() {
        return this != VIEWER;
    }

    /**
     * @return {@code true} when this role may grant or revoke access
     */
    public boolean canManage() {
        return this == OWNER;
    }
}
