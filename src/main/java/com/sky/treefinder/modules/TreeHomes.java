package com.sky.treefinder.modules;

import com.sky.treefinder.HomeReply;
import com.sky.treefinder.SearchPath.Known;
import meteordevelopment.meteorclient.events.game.ReceiveMessageEvent;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.settings.StringSetting;
import meteordevelopment.meteorclient.utils.player.ChatUtils;
import meteordevelopment.orbit.EventHandler;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Set;
import java.util.TreeSet;

/** Flies to every tree on the list and runs /sethome there. */
public class TreeHomes extends TreeTrip {
    private final SettingGroup sgHome = settings.createGroup("Home");

    private final Setting<String> homeName = sgHome.add(new StringSetting.Builder()
        .name("home-name")
        .description("The tree's number goes after this: tree1, tree2...")
        .defaultValue("tree")
        .build()
    );

    private final Setting<Integer> settleTicks = sgHome.add(new IntSetting.Builder()
        .name("settle-ticks")
        .description("Ticks to stand still before sending /sethome.")
        .defaultValue(20).range(0, 200).sliderRange(0, 100)
        .build()
    );

    private final Setting<Integer> replySeconds = sgHome.add(new IntSetting.Builder()
        .name("reply-seconds")
        .description("How long to wait for the server's answer before flying on.")
        .defaultValue(5).range(1, 60).sliderRange(1, 20)
        .build()
    );

    private final Set<Integer> unconfirmed = new TreeSet<>();
    private final Deque<String> chat = new ArrayDeque<>();
    private boolean listening;
    private int tries, refusals, sendAt, giveUpAt;

    public TreeHomes() {
        super("tree-homes", "Flies to every Christmas tree with ElytraFly and runs /sethome tree1, tree2... at each one.", false);
    }

    @Override
    protected void onStart() {
        unconfirmed.clear();
        chat.clear();
        listening = false;
        tries = refusals = 0;
    }

    @Override
    public void onDeactivate() {
        listening = false;
        super.onDeactivate();
    }

    /** Only remembers the text. It is handled on the next tick, because printing from in here would overwrite the event. */
    @EventHandler
    private void onMessage(ReceiveMessageEvent event) {
        if (listening) chat.add(event.getMessage().getString());
    }

    @Override
    protected void atTree(Known tree, int ticksHere) {
        if (ticksHere <= 1) { // just got here
            listening = false;
            tries = 0;
            sendAt = settleTicks.get();
        }
        if (!listening) {
            if (ticksHere >= sendAt) send(tree, ticksHere);
            return;
        }

        String line;
        while ((line = chat.poll()) != null) {
            HomeReply r = HomeReply.read(line, name(tree));
            switch (r.kind()) {
                case Set -> {
                    listening = false;
                    refusals = 0;
                    info("Home (highlight)%s(default) is set.", name(tree));
                    treeDone(tree);
                    return;
                }
                case Wait -> {
                    listening = false;
                    if (tries >= 5) {
                        error("The server keeps saying to wait. Turn the module on again later to carry on.");
                        stopSafely();
                        return;
                    }
                    sendAt = ticksHere + (r.seconds() + 1) * 20;
                    info("The server wants a wait, trying %s again in %s seconds.", name(tree), r.seconds() + 1);
                    return;
                }
                case Full -> {
                    listening = false;
                    error("The server says you have no homes left, with %s trees to go. Delete a home or get a higher rank, then turn this on again.", treesLeft());
                    stopSafely();
                    return;
                }
                case Refused -> {
                    listening = false;
                    if (++refusals >= 3) {
                        error("The server refused three homes in a row, stopping. Check the chat for the reason.");
                        stopSafely();
                    } else skip(tree, "the server refused the home");
                    return;
                }
                case Other -> { }
            }
        }
        if (ticksHere > giveUpAt) {
            listening = false;
            unconfirmed.add(tree.number());
            warning("No clear answer for %s. Check it with /homes.", name(tree));
            treeDone(tree);
        }
    }

    private void send(Known tree, int ticksHere) {
        chat.clear();
        listening = true;
        tries++;
        giveUpAt = ticksHere + replySeconds.get() * 20;
        ChatUtils.sendPlayerMsg("/sethome " + name(tree), false);
    }

    private String name(Known tree) { return homeName.get().strip() + tree.number(); }

    @Override
    protected void printResult(int finished) {
        info("Done: %s homes set.", finished);
        if (!unconfirmed.isEmpty()) warning("Not confirmed by the server, check with /homes: %s.", unconfirmed);
    }
}
