package com.collabdoc.version;

import com.collabdoc.crdt.CharId;
import com.collabdoc.crdt.Operation;
import com.collabdoc.crdt.RgaDocument;
import com.collabdoc.gateway.RoomManager;
import com.collabdoc.persistence.DocumentStore;
import com.collabdoc.persistence.OpLogRepository;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Objects;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Version-history use cases: save a checkpoint, list versions, diff two
 * versions, and restore an older version by appending CRDT operations.
 *
 * <p><strong>Restore is append-only.</strong>  The CRDT keeps every character
 * as a tombstone, and the authoritative state is the replay of {@code op_log}.
 * A restore therefore never rewrites history.  It computes the difference
 * between the current visible text and the target version's text, appends the
 * required INSERT/DELETE operations, and leaves every prior row untouched.  By
 * default a "pre-restore checkpoint" version of the replaced state is saved
 * first, so the restore itself can be undone; callers may turn that off.</p>
 *
 * <p>Authorization is enforced by {@link VersionController}; this service only
 * enforces version-specific invariants.</p>
 */
@Service
public class VersionService {

    /** Longest preview embedded in a version summary. */
    public static final int PREVIEW_LENGTH = 80;

    /** Label of the automatic checkpoint created before a restore. */
    public static final String PRE_RESTORE_LABEL = "pre-restore checkpoint";

    private static final int MAX_LABEL_LENGTH = 255;

    private final VersionRepository versionRepository;
    private final DocumentStore documentStore;
    private final OpLogRepository opLogRepository;
    private final RoomManager roomManager;

    public VersionService(VersionRepository versionRepository,
                          DocumentStore documentStore,
                          OpLogRepository opLogRepository,
                          RoomManager roomManager) {
        this.versionRepository = Objects.requireNonNull(versionRepository, "versionRepository");
        this.documentStore = Objects.requireNonNull(documentStore, "documentStore");
        this.opLogRepository = Objects.requireNonNull(opLogRepository, "opLogRepository");
        this.roomManager = Objects.requireNonNull(roomManager, "roomManager");
    }

    /**
     * Saves the current replayed content as the document's next version.
     */
    @Transactional
    public VersionSummary create(String docId, String username, String label) {
        return summarize(createInternal(docId, username, label));
    }

    /**
     * Lists a document's versions newest-first.
     */
    public List<VersionSummary> list(String docId) {
        return versionRepository.findAll(docId).stream()
                .map(VersionService::summarize)
                .toList();
    }

    /**
     * Restores {@code versionNo} and keeps the previous behaviour of saving a
     * pre-restore checkpoint.  Equivalent to
     * {@link #restore(String, int, String, boolean) restore(docId, versionNo,
     * username, true)}.
     */
    @Transactional
    public RestoreResult restore(String docId, int versionNo, String username) {
        return restore(docId, versionNo, username, true);
    }

    /**
     * Restores {@code versionNo} by appending operations to {@code op_log}.
     *
     * <ol>
     *   <li>Optionally save a checkpoint of the state that is about to be
     *       replaced (only when {@code checkpoint} is {@code true}).</li>
     *   <li>Replay the log into a fresh server replica.</li>
     *   <li>Align the visible characters with the target text using a longest
     *       common subsequence, so characters common to both versions keep
     *       their original {@link CharId}.</li>
     *   <li>Append INSERT operations for unmatched target characters and
     *       DELETE operations for unmatched current characters.</li>
     *   <li>Apply the same batch to a live room, if one exists, and broadcast
     *       it so connected editors converge without reconnecting.</li>
     * </ol>
     *
     * @param checkpoint when {@code false}, no version is created and
     *        {@link RestoreResult#newVersionNo()} is {@code 0}
     * @throws VersionNotFoundException when {@code versionNo} does not exist
     */
    @Transactional
    public RestoreResult restore(String docId, int versionNo, String username,
                                 boolean checkpoint) {
        DocumentVersion target = requireVersion(docId, versionNo);
        int newVersionNo = 0;
        if (checkpoint) {
            newVersionNo = createInternal(docId, username, PRE_RESTORE_LABEL).versionNo();
        }

        RgaDocument replica = documentStore.restore(docId);
        List<Operation> operations = planRestore(replica, target.content(), username, versionNo);
        for (Operation operation : operations) {
            opLogRepository.save(docId, operation);
        }

        // Only a live room needs to be updated; a later join replays op_log.
        roomManager.applyOperations(docId, operations);

        return new RestoreResult(versionNo, operations.size(), newVersionNo);
    }

    /**
     * Deletes one saved version.
     *
     * <p>Version rows are independent of {@code op_log}, so this changes
     * neither the document content nor its operation history.</p>
     *
     * @throws VersionNotFoundException when {@code versionNo} does not exist
     */
    @Transactional
    public void delete(String docId, int versionNo) {
        requireVersion(docId, versionNo);
        versionRepository.delete(docId, versionNo);
    }

    /**
     * Compares the line-level text of version {@code from} with version
     * {@code to}, or with the current replayed content when {@code to} is the
     * literal {@code "current"}.
     *
     * @throws VersionNotFoundException when either version does not exist
     * @throws VersionValidationException when {@code to} is neither a number
     *         nor {@code "current"}
     */
    public VersionDiff diff(String docId, int from, String to) {
        DocumentVersion fromVersion = requireVersion(docId, from);

        String toLabel;
        String toContent;
        if (to == null || to.isBlank()) {
            throw new VersionValidationException(
                    "to is required and must be a version number or 'current'");
        }
        if ("current".equalsIgnoreCase(to.trim())) {
            toLabel = "current";
            toContent = documentStore.restore(docId).content();
        } else {
            int toVersionNo;
            try {
                toVersionNo = Integer.parseInt(to.trim());
            } catch (NumberFormatException e) {
                throw new VersionValidationException(
                        "to must be a version number or 'current'");
            }
            DocumentVersion toVersion = requireVersion(docId, toVersionNo);
            toLabel = Integer.toString(toVersionNo);
            toContent = toVersion.content();
        }

        List<DiffLine> lines = diffLines(fromVersion.content(), toContent);
        int additions = 0;
        int deletions = 0;
        for (DiffLine line : lines) {
            if (DiffLine.ADD.equals(line.type())) {
                additions++;
            } else if (DiffLine.REMOVE.equals(line.type())) {
                deletions++;
            }
        }
        return new VersionDiff(from, toLabel, additions, deletions, lines);
    }

    private DocumentVersion createInternal(String docId, String username, String label) {
        RgaDocument current = documentStore.restore(docId);
        String content = current.content();
        int versionNo = versionRepository.maxVersionNo(docId) + 1;
        int opCount = (int) opLogRepository.count(docId);
        return versionRepository.insert(
                docId, versionNo, content, opCount, username, normalizeLabel(label));
    }

    private DocumentVersion requireVersion(String docId, int versionNo) {
        return versionRepository.find(docId, versionNo)
                .orElseThrow(() -> new VersionNotFoundException(
                        "version " + versionNo + " does not exist on document " + docId));
    }

    /**
     * Builds the append-only batch that turns {@code replica} into
     * {@code targetText}.
     *
     * <p>The LCS alignment decides which current characters may stay.  Every
     * target character that is not matched is inserted after the last kept (or
     * newly inserted) character, and every current character that is not
     * matched is tombstoned afterwards.  New ids use a per-restore site id and
     * a Lamport clock strictly greater than every observed timestamp, so they
     * sort after all existing characters and cannot collide.</p>
     */
    private static List<Operation> planRestore(RgaDocument replica, String targetText,
                                               String username, int versionNo) {
        List<RgaDocument.VisibleChar> current = replica.visibleSequence();
        char[] target = targetText.toCharArray();
        int[] targetToCurrent = align(current, target);

        String restoreSiteId = "restore-" + username + "-" + versionNo;
        long lamport = replica.lamportClock();
        boolean[] kept = new boolean[current.size()];
        List<Operation> operations = new ArrayList<>();
        CharId lastId = null;

        for (int t = 0; t < target.length; t++) {
            int currentIndex = targetToCurrent[t];
            if (currentIndex >= 0) {
                kept[currentIndex] = true;
                lastId = current.get(currentIndex).id();
            } else {
                CharId newId = new CharId(++lamport, restoreSiteId);
                operations.add(Operation.insert(newId, lastId, target[t]));
                lastId = newId;
            }
        }
        for (int i = 0; i < current.size(); i++) {
            if (!kept[i]) {
                operations.add(Operation.delete(current.get(i).id()));
            }
        }
        return operations;
    }

    /**
     * Longest-common-subsequence alignment of the visible character values.
     *
     * @return for every target position, the index of the matching current
     *         character, or {@code -1} when the target character is new
     */
    private static int[] align(List<RgaDocument.VisibleChar> current, char[] target) {
        int n = current.size();
        int m = target.length;
        int[][] dp = new int[n + 1][m + 1];
        for (int i = n - 1; i >= 0; i--) {
            for (int j = m - 1; j >= 0; j--) {
                if (current.get(i).value() == target[j]) {
                    dp[i][j] = dp[i + 1][j + 1] + 1;
                } else {
                    dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
                }
            }
        }

        int[] matches = new int[m];
        Arrays.fill(matches, -1);
        int i = 0;
        int j = 0;
        while (i < n && j < m) {
            if (current.get(i).value() == target[j]) {
                matches[j] = i;
                i++;
                j++;
            } else if (dp[i][j + 1] >= dp[i + 1][j]) {
                j++;
            } else {
                i++;
            }
        }
        return matches;
    }

    /**
     * Line-level diff.  Public to the package so it can be unit-tested without
     * an HTTP round trip.
     */
    static List<DiffLine> diffLines(String fromContent, String toContent) {
        List<String> from = splitLines(fromContent);
        List<String> to = splitLines(toContent);
        int n = from.size();
        int m = to.size();

        int[][] dp = new int[n + 1][m + 1];
        for (int i = n - 1; i >= 0; i--) {
            for (int j = m - 1; j >= 0; j--) {
                if (from.get(i).equals(to.get(j))) {
                    dp[i][j] = dp[i + 1][j + 1] + 1;
                } else {
                    dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
                }
            }
        }

        List<DiffLine> lines = new ArrayList<>();
        int i = 0;
        int j = 0;
        while (i < n && j < m) {
            if (from.get(i).equals(to.get(j))) {
                lines.add(DiffLine.equal(from.get(i)));
                i++;
                j++;
            } else if (dp[i + 1][j] >= dp[i][j + 1]) {
                lines.add(DiffLine.remove(from.get(i)));
                i++;
            } else {
                lines.add(DiffLine.add(to.get(j)));
                j++;
            }
        }
        while (j < m) {
            lines.add(DiffLine.add(to.get(j)));
            j++;
        }
        while (i < n) {
            lines.add(DiffLine.remove(from.get(i)));
            i++;
        }
        return lines;
    }

    private static List<String> splitLines(String content) {
        if (content == null || content.isEmpty()) {
            return List.of();
        }
        return content.lines().toList();
    }

    private static VersionSummary summarize(DocumentVersion version) {
        return new VersionSummary(
                version.versionNo(),
                version.opCount(),
                version.createdBy(),
                version.label(),
                version.createdAt(),
                preview(version.content()));
    }

    private static String preview(String content) {
        if (content == null) {
            return "";
        }
        return content.length() <= PREVIEW_LENGTH
                ? content
                : content.substring(0, PREVIEW_LENGTH);
    }

    private static String normalizeLabel(String label) {
        if (label == null) {
            return null;
        }
        String trimmed = label.trim();
        if (trimmed.isEmpty()) {
            return null;
        }
        if (trimmed.length() > MAX_LABEL_LENGTH) {
            throw new VersionValidationException(
                    "label must be at most " + MAX_LABEL_LENGTH + " characters");
        }
        return trimmed;
    }
}
