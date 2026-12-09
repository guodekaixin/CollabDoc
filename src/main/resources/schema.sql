-- CollabDoc persistence schema.
--
-- The "test" profile uses H2 in MySQL compatibility mode and applies this file
-- automatically (see application-test.yml).  Production uses MySQL; the
-- application leaves spring.sql.init.mode=never so startup never blocks on
-- database availability.  In production this script can be applied by hand or
-- by the deployment pipeline.

CREATE TABLE IF NOT EXISTS op_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    doc_id VARCHAR(255) NOT NULL,
    op_json TEXT NOT NULL,
    lamport BIGINT NOT NULL,
    site_id VARCHAR(255),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Supports version-vector catch-up: per-document lookups by (site_id, lamport)
-- when deciding which operations a reconnecting replica is missing.
-- H2 accepts IF NOT EXISTS.  MySQL 8 does not, so a production deployment
-- applies this statement once (or creates the index from its migration tool).
CREATE INDEX IF NOT EXISTS idx_op_log_doc_site_lamport
    ON op_log (doc_id, site_id, lamport);

CREATE TABLE IF NOT EXISTS doc_snapshot (
    doc_id VARCHAR(255) PRIMARY KEY,
    content_json TEXT,
    op_count INT NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Authentication identities.  Passwords are never stored in plain text: the
-- column holds a BCrypt hash produced by the application.
CREATE TABLE IF NOT EXISTS app_user (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(64) UNIQUE NOT NULL,
    password_hash VARCHAR(100) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Per-document access control.  A document with no rows here is unclaimed:
-- the first authenticated user to open it becomes its OWNER.  The composite
-- primary key also prevents duplicate grants for the same user/document.
CREATE TABLE IF NOT EXISTS doc_acl (
    doc_id VARCHAR(128) NOT NULL,
    username VARCHAR(64) NOT NULL,
    `role` VARCHAR(16) NOT NULL,
    PRIMARY KEY (doc_id, username),
    CHECK (`role` IN ('OWNER', 'EDITOR', 'VIEWER'))
);
