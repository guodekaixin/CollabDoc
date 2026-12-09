package com.collabdoc.auth;

/**
 * Raised when a JWT is missing, malformed, has an invalid signature, or has
 * expired.  Callers translate this into an HTTP 401 response.
 */
public class InvalidTokenException extends RuntimeException {

    public InvalidTokenException(String message) {
        super(message);
    }

    public InvalidTokenException(String message, Throwable cause) {
        super(message, cause);
    }
}
