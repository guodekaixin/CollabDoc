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

-- Threaded comments anchored to a CRDT character position.  An anchor is the
-- (lamport, site_id) pair that identifies a character in the RGA; it is not a
-- foreign key because characters live in the replayed op_log, not in a table.
-- A top-level comment has parent_id NULL; replies point at their parent.
-- `comment` is quoted because COMMENT is a keyword in both H2 and MySQL.
CREATE TABLE IF NOT EXISTS `comment` (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    doc_id VARCHAR(255) NOT NULL,
    author VARCHAR(64) NOT NULL,
    content TEXT NOT NULL,
    anchor_lamport BIGINT NOT NULL,
    anchor_site_id VARCHAR(255) NOT NULL,
    parent_id BIGINT,
    resolved BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Supports listing a document's comments newest-first.
-- H2 accepts IF NOT EXISTS; MySQL 8 does not, so production applies this once.
CREATE INDEX IF NOT EXISTS idx_comment_doc_id ON `comment` (doc_id);

-- Saved document versions.  A version stores the *replayed visible text* at
-- the moment it was created, plus how many operations the log held then.
-- Restoring a version never rewrites history: it appends new CRDT operations
-- to op_log, so the restore is itself undoable.
CREATE TABLE IF NOT EXISTS doc_version (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    doc_id VARCHAR(255) NOT NULL,
    version_no INT NOT NULL,
    content TEXT NOT NULL,
    op_count INT NOT NULL,
    created_by VARCHAR(64) NOT NULL,
    label VARCHAR(255),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (doc_id, version_no)
);

-- Supports listing a document's versions newest-first and looking one up by
-- (doc_id, version_no).  H2 accepts IF NOT EXISTS; MySQL 8 does not, so a
-- production deployment applies this statement once via its migration tool.
CREATE INDEX IF NOT EXISTS idx_doc_version_doc_version
    ON doc_version (doc_id, version_no);

-- Character styles anchored to a CRDT character position.  A row assigns one
-- attribute ("bold", "paragraph.align", ...) to the character identified by
-- (target_lamport, target_site_id).  The primary key enforces one winning value
-- per (character, attribute); conflicting writes are resolved by last-writer-
-- wins on the (op_lamport, op_site_id) pair and the losing write never lands.
-- Like comment anchors, the target is not a foreign key because characters live
-- in the replayed op_log, not in a table.
-- `value` is quoted because VALUE is a keyword in H2; MySQL accepts backticks
-- too, so the same DDL works under both engines.
CREATE TABLE IF NOT EXISTS char_style (
    doc_id VARCHAR(255) NOT NULL,
    target_lamport BIGINT NOT NULL,
    target_site_id VARCHAR(255) NOT NULL,
    attr VARCHAR(64) NOT NULL,
    `value` VARCHAR(255) NOT NULL,
    op_lamport BIGINT NOT NULL,
    op_site_id VARCHAR(255) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (doc_id, target_lamport, target_site_id, attr)
);

-- Supports loading a document's whole style table with one indexed scan.
-- H2 accepts IF NOT EXISTS; MySQL 8 does not, so production applies this
-- statement once via its migration tool.
CREATE INDEX IF NOT EXISTS idx_char_style_doc_id ON char_style (doc_id);
