package com.sky.builder;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Talks to the 6b6t Builder Panel running on this PC (http://127.0.0.1:port).
 * Everything is async, so the game never waits on the panel.
 */
public final class PanelClient {
    private PanelClient() {}

    private static final HttpClient HTTP = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(2))
        .version(HttpClient.Version.HTTP_1_1)
        .build();

    /** A message for the panel's /api/client (the addon endpoint). Completes with the reply body. */
    public static CompletableFuture<String> send(int port, String json) {
        return post(port, "/api/client", json);
    }

    public static CompletableFuture<String> post(int port, String path, String json) {
        HttpRequest req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
            .timeout(Duration.ofSeconds(4))
            .header("Content-Type", "application/json")
            .header("X-Panel-Client", "sky-builder")
            .POST(HttpRequest.BodyPublishers.ofString(json))
            .build();
        return HTTP.sendAsync(req, HttpResponse.BodyHandlers.ofString()).thenApply(HttpResponse::body);
    }

    /** JSON string literal. */
    public static String q(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (char c : s.toCharArray()) {
            switch (c) {
                case '"' -> b.append("\\\"");
                case '\\' -> b.append("\\\\");
                case '\n' -> b.append("\\n");
                case '\r' -> b.append("\\r");
                case '\t' -> b.append("\\t");
                default -> { if (c < 0x20) b.append(String.format("\\u%04x", (int) c)); else b.append(c); }
            }
        }
        return b.append('"').toString();
    }

    public static boolean ok(String reply) {
        return reply != null && reply.contains("\"ok\":true");
    }

    /** A string field from the panel's (flat) JSON reply, or null. */
    public static String field(String reply, String name) {
        if (reply == null) return null;
        Matcher m = Pattern.compile("\"" + Pattern.quote(name) + "\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"").matcher(reply);
        if (!m.find()) return null;
        return m.group(1).replace("\\\"", "\"").replace("\\\\", "\\");
    }

    /** A number field from the reply, or -1. */
    public static int number(String reply, String name) {
        if (reply == null) return -1;
        Matcher m = Pattern.compile("\"" + Pattern.quote(name) + "\"\\s*:\\s*(-?\\d+)").matcher(reply);
        return m.find() ? Integer.parseInt(m.group(1)) : -1;
    }
}
