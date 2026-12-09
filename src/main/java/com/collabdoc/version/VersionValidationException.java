package com.collabdoc.version;

/**
 * Raised when version input is structurally invalid, for example a {@code to}
 * parameter that is neither a version number nor {@code "current"}.
 * Callers translate this into an HTTP 400 response.
 */
public class VersionValidationException extends RuntimeException {

    public VersionValidationException(String message) {
        super(message);
    }
}
