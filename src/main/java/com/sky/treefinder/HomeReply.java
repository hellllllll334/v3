package com.sky.treefinder;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Works out what the server answered to /sethome. Plain text, no Minecraft classes. */
public record HomeReply(Kind kind, int seconds) {
    public enum Kind { Set, Wait, Full, Refused, Other }

    private static final Pattern PLAYER_CHAT = Pattern.compile("^(\\[[^]]*]\\s*)*<[^>]+>.*", Pattern.DOTALL);
    private static final Pattern WAIT = Pattern.compile("\\b(wait|cooldown|again in)\\b");
    private static final Pattern TIME = Pattern.compile("(\\d+)\\s*(h|m|s)");
    private static final Pattern FULL = Pattern.compile("reached|exceed|too many|more than|no more|any more|only (set|have)|limit|maximum");
    private static final Pattern NO = Pattern.compile("can't|cannot|can not|couldn't|could not|unable|fail|not allowed|invalid|already|must|error|don't|unknown");
    private static final Pattern YES = Pattern.compile("\\b(set|saved|created|updated|added|successfully)\\b");

    public static HomeReply read(String message, String home) {
        String m = message.toLowerCase(Locale.ROOT).replace('\u2019', '\'').strip();
        if (PLAYER_CHAT.matcher(m).matches() || m.startsWith("[meteor")) return new HomeReply(Kind.Other, 0);

        Matcher time = TIME.matcher(m);
        if (WAIT.matcher(m).find()) {
            int seconds = 0;
            while (time.find()) {
                int unit = switch (time.group(2)) { case "h" -> 3600; case "m" -> 60; default -> 1; };
                if (time.group(1).length() < 5) seconds += Integer.parseInt(time.group(1)) * unit;
            }
            if (seconds > 0 || m.contains("cooldown")) return new HomeReply(Kind.Wait, seconds > 0 ? seconds : 30);
        }
        if (!m.contains("home") && !m.contains(home.toLowerCase(Locale.ROOT))) return new HomeReply(Kind.Other, 0);
        boolean no = NO.matcher(m).find();
        // "Home set (3/12, maximum 12)" is a yes, "Maximum homes reached" isn't
        boolean yes = YES.matcher(m).find() && !no && !m.contains("reached") && !m.contains("only") && !m.contains("more") && !m.contains("too many");
        if (yes) return new HomeReply(Kind.Set, 0);
        if (FULL.matcher(m).find()) return new HomeReply(Kind.Full, 0);
        return new HomeReply(no ? Kind.Refused : Kind.Other, 0);
    }
}
