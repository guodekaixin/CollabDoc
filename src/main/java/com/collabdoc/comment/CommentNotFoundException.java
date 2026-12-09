package com.collabdoc.comment;

/**
 * Raised when a comment id does not exist on the requested document.  Callers
 * translate this into an HTTP 404 response.
 */
public class CommentNotFoundException extends RuntimeException {

    public CommentNotFoundException(String message) {
        super(message);
    }
}
