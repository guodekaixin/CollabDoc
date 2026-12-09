package com.collabdoc.metrics;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.collabdoc.gateway.DocWebSocketHandler;
import com.collabdoc.gateway.RoomManager;
import io.micrometer.core.instrument.Timer;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.net.URI;
import java.time.Duration;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

/**
 * Verifies the meter contract with an in-memory {@link SimpleMeterRegistry};
 * no Prometheus server (or HTTP endpoint) is involved.
 */
class CollabMetricsTest {

    private static final String INSERT_PAYLOAD =
            "{\"type\":\"INSERT\",\"targetId\":{\"lamport\":1,\"siteId\":\"alice\"},"
                    + "\"refId\":null,\"value\":\"H\"}";

    private SimpleMeterRegistry registry;
    private CollabMetrics metrics;

    @BeforeEach
    void setUp() {
        registry = new SimpleMeterRegistry();
        metrics = new CollabMetrics(registry);
    }

    @Test
    void operationCounterIncrementsOncePerMergedOperation() {
        metrics.recordOperation();
        metrics.recordOperation();
        metrics.recordOperation();

        assertEquals(3.0, counterCount());
    }

    @Test
    void gaugesReportTheSuppliedValuesAndFollowChanges() {
        AtomicInteger connections = new AtomicInteger(2);
        AtomicInteger rooms = new AtomicInteger(1);

        metrics.registerRoomGauges(connections::get, rooms::get);

        assertEquals(2.0, gaugeValue(CollabMetrics.CONNECTIONS));
        assertEquals(1.0, gaugeValue(CollabMetrics.ACTIVE_ROOMS));

        connections.set(7);
        rooms.set(4);

        assertEquals(7.0, gaugeValue(CollabMetrics.CONNECTIONS));
        assertEquals(4.0, gaugeValue(CollabMetrics.ACTIVE_ROOMS));
    }

    @Test
    void mergeTimerRecordsEverySample() {
        metrics.recordMerge(Duration.ofMillis(7).toNanos());
        metrics.recordMerge(Duration.ofMillis(3).toNanos());

        Timer timer = registry.get(CollabMetrics.MERGE_DURATION).timer();
        assertEquals(2, timer.count());
        assertTrue(timer.totalTime(TimeUnit.MILLISECONDS) >= 10.0,
                "the timer must accumulate the recorded merge durations");
    }

    @Test
    void roomManagerFeedsTheConnectionAndRoomGauges() {
        RoomManager manager = new RoomManager(metrics);
        try {
            WebSocketSession alice = mock(WebSocketSession.class);
            WebSocketSession bob = mock(WebSocketSession.class);

            manager.join("doc-1", alice);
            manager.join("doc-2", bob);

            assertEquals(2.0, gaugeValue(CollabMetrics.CONNECTIONS));
            assertEquals(2.0, gaugeValue(CollabMetrics.ACTIVE_ROOMS));

            manager.leave("doc-2", bob);

            // The empty room stays in memory for its TTL, so only the
            // connection count drops.
            assertEquals(1.0, gaugeValue(CollabMetrics.CONNECTIONS));
            assertEquals(2.0, gaugeValue(CollabMetrics.ACTIVE_ROOMS));
        } finally {
            manager.close();
        }
    }

    @Test
    void handlerCountsOnlyOperationsThatWereSuccessfullyMerged() throws Exception {
        RoomManager manager = new RoomManager();
        try {
            DocWebSocketHandler handler = new DocWebSocketHandler(manager, null, metrics);
            WebSocketSession session = session("alice");

            handler.afterConnectionEstablished(session);
            handler.handleMessage(session, new TextMessage("this is not json"));
            assertEquals(0.0, counterCount(), "malformed frames must not be counted");

            handler.handleMessage(session, new TextMessage(INSERT_PAYLOAD));
            assertEquals(1.0, counterCount());
        } finally {
            manager.close();
        }
    }

    private double counterCount() {
        return registry.get(CollabMetrics.OPERATIONS_TOTAL).counter().count();
    }

    private double gaugeValue(String name) {
        return registry.get(name).gauge().value();
    }

    private static WebSocketSession session(String id) {
        WebSocketSession session = mock(WebSocketSession.class);
        when(session.getId()).thenReturn(id);
        when(session.getUri()).thenReturn(URI.create("ws://localhost:8080/ws/doc/doc-1"));
        when(session.getAttributes()).thenReturn(new ConcurrentHashMap<>());
        when(session.isOpen()).thenReturn(true);
        return session;
    }
}
