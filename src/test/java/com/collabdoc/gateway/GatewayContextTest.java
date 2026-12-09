package com.collabdoc.gateway;

import static org.junit.jupiter.api.Assertions.assertNotNull;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;

/**
 * Verifies that the Spring wiring (handler, room manager, WebSocket config)
 * comes up without a real network listener.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.MOCK)
@ActiveProfiles("test")
class GatewayContextTest {

    @Autowired
    private DocWebSocketHandler handler;

    @Autowired
    private RoomManager roomManager;

    @Autowired
    private WebSocketConfig webSocketConfig;

    @Test
    void gatewayBeansAreWired() {
        assertNotNull(handler);
        assertNotNull(roomManager);
        assertNotNull(webSocketConfig);
    }
}
