package com.collabdoc.style;

/**
 * Raised when a style operation is structurally valid JSON but violates the
 * attribute/value contract, for example an unknown attribute or a font size
 * outside 8-72.  REST callers translate this into HTTP 400; the WebSocket
 * handler reports it as an {@code ERROR} frame without closing the session.
 */
public class StyleValidationException extends RuntimeException {

    public StyleValidationException(String message) {
        super(message);
    }
}
