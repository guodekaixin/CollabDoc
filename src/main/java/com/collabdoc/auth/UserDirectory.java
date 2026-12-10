package com.collabdoc.auth;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * Read-only lookup of registered accounts (the {@code app_user} table).
 *
 * <p>The ACL table stores usernames without a foreign key, so a grant endpoint
 * that trusts its input can create a member row for an account that does not
 * exist.  Such a row is a ghost: it shows up in the members panel and can
 * never sign in.  This component is the single place that answers "is this a
 * real account?" so every caller agrees on the definition.</p>
 */
@Component
public class UserDirectory {

    private final JdbcTemplate jdbcTemplate;

    public UserDirectory(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    /**
     * Reports whether an account with exactly this username exists.
     *
     * <p>The match is exact (and therefore case-sensitive), mirroring login:
     * sharing a document with {@code Bob} must not silently target {@code bob},
     * who is a different account.</p>
     *
     * @param username the name to look up; blank or {@code null} is never a
     *        registered account
     * @return true when a row with this exact username exists
     */
    public boolean userExists(String username) {
        if (username == null || username.isBlank()) {
            return false;
        }
        Integer count = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM app_user WHERE username = ?", Integer.class,
                username.trim());
        return count != null && count > 0;
    }
}
