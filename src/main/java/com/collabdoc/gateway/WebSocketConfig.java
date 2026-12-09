package com.collabdoc.gateway;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;

/**
 * Registers the collaborative document endpoint at {@code /ws/doc/{docId}}.
 */
@Configuration
@EnableWebSocket
public class WebSocketConfig implements WebSocketConfigurer {

    private final DocWebSocketHandler docWebSocketHandler;
    private final DocIdHandshakeInterceptor docIdHandshakeInterceptor;

    public WebSocketConfig(DocWebSocketHandler docWebSocketHandler,
                           DocIdHandshakeInterceptor docIdHandshakeInterceptor) {
        this.docWebSocketHandler = docWebSocketHandler;
        this.docIdHandshakeInterceptor = docIdHandshakeInterceptor;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(docWebSocketHandler, "/ws/doc/{docId}")
                .addInterceptors(docIdHandshakeInterceptor)
                .setAllowedOrigins("*");
    }
}
