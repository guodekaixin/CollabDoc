package com.collabdoc.version;

/**
 * Raised when a requested version number does not exist for a document.
 * Callers translate this into an HTTP 404 response.
 */
public class VersionNotFoundException extends RuntimeException {

    public VersionNotFoundException(String message) {
        super(message);
    }
}
