package com.collabdoc.comment;

/**
 * Raised when a comment request is structurally valid JSON but semantically
 * invalid, for example when it replies to a comment that does not exist.
 * Callers translate this into an HTTP 400 response.
 */
public class CommentValidationException extends RuntimeException {

    public CommentValidationException(String message) {
        super(message);
    }
}
