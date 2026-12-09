package com.collabdoc.gateway;

import com.collabdoc.crdt.Operation;
import com.collabdoc.crdt.RgaDocument;
import com.collabdoc.metrics.CollabMetrics;
import com.collabdoc.persistence.DocumentStore;
import com.collabdoc.persistence.OpLogRepository;
import jakarta.annotation.PreDestroy;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.WebSocketSession;

/**
 * Owns the mapping {@code docId -> Room}.
 *
 * <p>A room is created on first join and removed five minutes after its last
 * session leaves. If somebody rejoins before the timer fires, the pending
 * cleanup is cancelled and the existing document replica is kept.</p>
 */
@Component
public class RoomManager {

    static final Duration DEFAULT_EMPTY_ROOM_TTL = Duration.ofMinutes(5);

    private static final Logger log = LoggerFactory.getLogger(RoomManager.class);

    private final ConcurrentHashMap<String, Room> rooms = new ConcurrentHashMap<>();
    /** Guarded by {@link #lifecycleLock}. */
    private final Map<String, ScheduledFuture<?>> expiryTasks = new HashMap<>();
    private final Object lifecycleLock = new Object();
    private final ScheduledExecutorService scheduler;
    private final Duration emptyRoomTtl;
    private final DocumentStore documentStore;
    private final CollabMetrics metrics;

    @Autowired
    public RoomManager(DocumentStore documentStore, CollabMetrics metrics) {
        this(documentStore, DEFAULT_EMPTY_ROOM_TTL, metrics);
    }

    public RoomManager(DocumentStore documentStore) {
        this(documentStore, DEFAULT_EMPTY_ROOM_TTL, CollabMetrics.noop());
    }

    public RoomManager() {
        this(null, DEFAULT_EMPTY_ROOM_TTL, CollabMetrics.noop());
    }

    /**
     * Test/embedded constructor that keeps only the no-argument lifecycle.
     * Production wiring uses {@link #RoomManager(DocumentStore, CollabMetrics)}.
     */
    public RoomManager(CollabMetrics metrics) {
        this(null, DEFAULT_EMPTY_ROOM_TTL, metrics);
    }

    RoomManager(Duration emptyRoomTtl) {
        this(null, emptyRoomTtl, CollabMetrics.noop());
    }

    RoomManager(DocumentStore documentStore, Duration emptyRoomTtl) {
        this(documentStore, emptyRoomTtl, CollabMetrics.noop());
    }

    RoomManager(DocumentStore documentStore, Duration emptyRoomTtl, CollabMetrics metrics) {
        this.documentStore = documentStore;
        this.emptyRoomTtl = Objects.requireNonNull(emptyRoomTtl, "emptyRoomTtl");
        this.metrics = Objects.requireNonNull(metrics, "metrics");
        this.scheduler = Executors.newSingleThreadScheduledExecutor(runnable -> {
            Thread thread = new Thread(runnable, "room-expiry");
            thread.setDaemon(true);
            return thread;
        });
        // Pull-based gauges: registered once, evaluated on every scrape.
        metrics.registerRoomGauges(this::totalSessionCount, this::roomCount);
    }

    /**
     * Adds the session to the room for {@code docId}, creating the room when
     * necessary.
     */
    public Room join(String docId, WebSocketSession session) {
        Objects.requireNonNull(docId, "docId");
        Objects.requireNonNull(session, "session");
        synchronized (lifecycleLock) {
            cancelExpiry(docId);
            Room room = rooms.computeIfAbsent(docId, this::createRoom);
            room.addSession(session);
            return room;
        }
    }

    /**
     * Creates a room, seeding its server replica from durable history when a
     * {@link DocumentStore} is available.  A storage failure must not prevent
     * clients from editing; the room falls back to an empty replica and the
     * error is logged so the failure is still visible.
     */
    private Room createRoom(String docId) {
        if (documentStore == null) {
            return new Room(docId, metrics);
        }
        try {
            RgaDocument restored = documentStore.restore(docId);
            log.debug("Restored room {} with {} visible character(s)",
                    docId, restored.visibleChars());
            return new Room(docId, restored, metrics);
        } catch (RuntimeException e) {
            log.error("Failed to restore document {}; starting with an empty replica", docId, e);
            return new Room(docId, metrics);
        }
    }

    /**
     * Removes the session from the room. When the room becomes empty its
     * removal is scheduled after the configured TTL.
     */
    public void leave(String docId, WebSocketSession session) {
        if (docId == null) {
            return;
        }
        synchronized (lifecycleLock) {
            Room room = rooms.get(docId);
            if (room == null) {
                return;
            }
            room.removeSession(session);
            if (!room.isEmpty()) {
                return;
            }
            scheduleExpiry(docId, room);
        }
    }

    Room room(String docId) {
        return rooms.get(docId);
    }

    int roomCount() {
        return rooms.size();
    }

    /**
     * Sum of the session counts of every live room.  Used by the
     * {@code websocket.connections} gauge, so it deliberately walks the rooms
     * instead of maintaining a separate counter that could drift.
     */
    public int totalSessionCount() {
        int total = 0;
        for (Room room : rooms.values()) {
            total += room.sessionCount();
        }
        return total;
    }

    /**
     * Applies a batch of already-persisted operations to the live replica of
     * {@code docId} and broadcasts each one to every session in the room.
     *
     * <p>A REST restore appends operations directly to durable storage; without
     * this hook the in-memory room would keep serving the pre-restore text to
     * everybody who is already connected.  When no room is live the call is a
     * no-op, because the next joiner rebuilds its replica from {@code op_log}
     * via {@link DocumentStore#restore(String)}.</p>
     *
     * <p>The broadcast payload is the same JSON encoding the WebSocket handler
     * uses for client operations, so live editors merge the restore exactly
     * like any other remote operation.</p>
     *
     * @return the number of operations applied (0 when the room is not live)
     */
    public int applyOperations(String docId, List<Operation> operations) {
        Objects.requireNonNull(docId, "docId");
        Objects.requireNonNull(operations, "operations");
        Room room = rooms.get(docId);
        if (room == null) {
            return 0;
        }
        int applied = 0;
        for (Operation operation : operations) {
            room.apply(operation);
            room.broadcast(OpLogRepository.serialize(operation), null);
            applied++;
        }
        return applied;
    }

    private void scheduleExpiry(String docId, Room room) {
        cancelExpiry(docId);
        ScheduledFuture<?> task = scheduler.schedule(
                () -> expire(docId, room), emptyRoomTtl.toMillis(), TimeUnit.MILLISECONDS);
        expiryTasks.put(docId, task);
    }

    private void cancelExpiry(String docId) {
        ScheduledFuture<?> task = expiryTasks.remove(docId);
        if (task != null) {
            task.cancel(false);
        }
    }

    private void expire(String docId, Room room) {
        synchronized (lifecycleLock) {
            if (rooms.get(docId) == room && room.isEmpty()) {
                rooms.remove(docId);
                expiryTasks.remove(docId);
                log.debug("Removed empty room {}", docId);
            }
        }
    }

    @PreDestroy
    public void close() {
        synchronized (lifecycleLock) {
            expiryTasks.values().forEach(task -> task.cancel(false));
            expiryTasks.clear();
            rooms.clear();
        }
        scheduler.shutdownNow();
    }
}
