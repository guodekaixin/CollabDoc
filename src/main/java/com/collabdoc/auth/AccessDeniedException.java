package com.collabdoc.auth;

/**
 * Raised when an authenticated user attempts an operation their document
 * role does not allow, for example when a non-owner tries to grant access.
 */
public class AccessDeniedException extends RuntimeException {

    public AccessDeniedException(String message) {
        super(message);
    }
}
