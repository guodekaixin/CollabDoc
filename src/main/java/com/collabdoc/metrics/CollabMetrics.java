package com.collabdoc.metrics;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import java.util.Objects;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * Central registry of the operational meters exposed by CollabDoc.
 *
 * <p>The meters are registered with Micrometer; the actuator Prometheus
 * endpoint then renders them.  Keeping the names and descriptions in one place
 * means a dashboard or alert rule can rely on a stable contract.</p>
 *
 * <p>The room-backed gauges are pull-based: they are registered with suppliers
 * that {@code RoomManager} owns, so a scrape always reports the current value
 * instead of a value that has to be pushed on every join/leave.</p>
 */
@Component
public class CollabMetrics {

    /** Metric-name prefix shared by every CollabDoc meter. */
    public static final String PREFIX = "collabdoc";

    public static final String CONNECTIONS = PREFIX + ".websocket.connections";
    public static final String ACTIVE_ROOMS = PREFIX + ".rooms.active";
    public static final String OPERATIONS_TOTAL = PREFIX + ".operations.total";
    public static final String MERGE_DURATION = PREFIX + ".merge.duration";

    private static final CollabMetrics NOOP = new CollabMetrics();

    private final MeterRegistry registry;
    private final Counter operations;
    private final Timer mergeTimer;

    // Explicit @Autowired is required: this class also declares a private
    // no-argument constructor for the NOOP singleton.  With more than one
    // unannotated constructor Spring falls back to the no-arg one, which would
    // silently produce a metrics bean that never touches the MeterRegistry.
    @Autowired
    public CollabMetrics(MeterRegistry registry) {
        this.registry = Objects.requireNonNull(registry, "registry");
        this.operations = Counter.builder(OPERATIONS_TOTAL)
                .description("Total number of collaborative operations merged by this server")
                .register(registry);
        this.mergeTimer = Timer.builder(MERGE_DURATION)
                .description("Time spent merging one operation into the server replica")
                .register(registry);
    }

    /** A disabled instance used by the legacy constructors and by unit tests. */
    private CollabMetrics() {
        this.registry = null;
        this.operations = null;
        this.mergeTimer = null;
    }

    /**
     * Returns a metrics instance that records nothing.  Callers that are not
     * managed by Spring (unit tests, embedded uses) keep working without a
     * {@link MeterRegistry}.
     */
    public static CollabMetrics noop() {
        return NOOP;
    }

    /**
     * Registers the two pull-based gauges.  The suppliers are evaluated on
     * every scrape and therefore must be cheap and non-blocking.
     */
    public void registerRoomGauges(Supplier<Number> connections, Supplier<Number> activeRooms) {
        Objects.requireNonNull(connections, "connections");
        Objects.requireNonNull(activeRooms, "activeRooms");
        if (registry == null) {
            return;
        }
        Gauge.builder(CONNECTIONS, connections, supplier -> supplier.get().doubleValue())
                .description("WebSocket sessions currently connected across all rooms")
                .strongReference(true)
                .register(registry);
        Gauge.builder(ACTIVE_ROOMS, activeRooms, supplier -> supplier.get().doubleValue())
                .description("Rooms currently held in memory")
                .strongReference(true)
                .register(registry);
    }

    /** Counts one operation that was successfully merged into the replica. */
    public void recordOperation() {
        if (operations != null) {
            operations.increment();
        }
    }

    /** Records the wall-clock cost of a single merge. */
    public void recordMerge(long durationNanos) {
        if (mergeTimer != null) {
            mergeTimer.record(durationNanos, TimeUnit.NANOSECONDS);
        }
    }
}
