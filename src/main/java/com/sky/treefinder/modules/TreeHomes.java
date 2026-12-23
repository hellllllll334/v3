package com.sky.treefinder.modules;

import com.sky.treefinder.HomeReply;
import com.sky.treefinder.SearchPath;
import com.sky.treefinder.SearchPath.Known;
import com.sky.treefinder.TreeFinderAddon;
import com.sky.treefinder.TreeRoute;
import meteordevelopment.meteorclient.events.game.GameLeftEvent;
import meteordevelopment.meteorclient.events.game.ReceiveMessageEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.settings.*;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.systems.modules.movement.elytrafly.ElytraFlightModes;
import meteordevelopment.meteorclient.systems.modules.movement.elytrafly.ElytraFly;
import meteordevelopment.meteorclient.utils.Utils;
import meteordevelopment.meteorclient.utils.player.ChatUtils;
import meteordevelopment.meteorclient.utils.player.FindItemResult;
import meteordevelopment.meteorclient.utils.player.InvUtils;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.fluid.FluidState;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.network.packet.c2s.play.ClientCommandC2SPacket;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.Heightmap;
import net.minecraft.world.World;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Deque;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;

/** Flies to every tree on the list with Meteor's ElytraFly, lands and runs /sethome there. */
public class TreeHomes extends Module {
    public enum Order { Shortest, Numbered }
    private enum State { Fly, Descend, Settle, Reply, Finish }

    private final SettingGroup sgTrees = settings.getDefaultGroup();
    private final SettingGroup sgFlight = settings.createGroup("Flight");
    private final SettingGroup sgHome = settings.createGroup("Home");

    // Trees

    private final Setting<List<String>> trees = sgTrees.add(new StringListSetting.Builder()
        .name("trees")
        .description("Overworld trees to visit: number x z. 20 and 23 are in the Nether, so they aren't here.")
        .defaultValue(
            "1 5092 5399", "2 6830 -3016", "3 8905 -1945", "4 7187 -6791", "5 -5833 2711", "6 -5651 -1164",
            "7 2131 -6168", "8 -1993 6007", "9 -1532 -6216", "10 -5628 2930", "11 -5500 -3150", "12 -3383 5350",
            "13 5318 3380", "14 6041 1385", "15 5732 -2185", "16 6450 -717", "17 -4792 -3887", "18 -860 3940",
            "19 7867 3515", "21 -7656 -5064", "22 8098 -5245"
        )
        .build()
    );

    private final Setting<Order> order = sgTrees.add(new EnumSetting.Builder<Order>()
        .name("order")
        .description("Shortest = the shortest trip from where you are. Numbered = 1, 2, 3...")
        .defaultValue(Order.Shortest)
        .build()
    );

    private final Setting<String> done = sgTrees.add(new StringSetting.Builder()
        .name("done")
        .description("Trees that already have a home. They are skipped, so you can stop and carry on later. Clear it to start over.")
        .defaultValue("")
        .build()
    );

    // Flight

    private final Setting<Integer> cruiseY = sgFlight.add(new IntSetting.Builder()
        .name("cruise-height")
        .description("Height to fly at. 330 is above the build limit, so there is nothing to crash into.")
        .defaultValue(330).range(64, 600).sliderRange(100, 400)
        .build()
    );

    private final Setting<Boolean> land = sgFlight.add(new BoolSetting.Builder()
        .name("land")
        .description("Land before setting the home. If off, the home is set up in the air and /home drops you.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Integer> minDurability = sgFlight.add(new IntSetting.Builder()
        .name("min-durability")
        .description("Swap to another elytra below this, or land and stop if you have none.")
        .defaultValue(60).range(10, 400).sliderRange(10, 200)
        .build()
    );

    // Home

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

    private final Deque<Known> route = new ArrayDeque<>();
    private final Set<Integer> unconfirmed = new TreeSet<>();
    private final Set<Integer> skipped = new TreeSet<>();
    private final Deque<String> chat = new ArrayDeque<>();

    private State state = State.Fly;
    private int ticks, stateTick, sendAt, tries, refusals, homesSet;
    private int openSentTick, takeoffTicks, nextSwapTick;
    private double groundY, holdY;
    private boolean overWater, listening, roofWarned;

    // Progress check
    private double checkX, checkY, checkZ;
    private int checkTick;

    // What we changed in ElytraFly, to put back
    private boolean keysHeld, efSaved, efPrevActive, efPrevFireworks, efPrevAutopilot;
    private double efPrevHorizontal, efPrevVertical;
    private ElytraFlightModes efPrevMode;

    public TreeHomes() {
        super(TreeFinderAddon.CATEGORY, "tree-homes", "Flies to every Christmas tree with ElytraFly and runs /sethome tree1, tree2... at each one.");
    }

    @Override
    public void onActivate() {
        if (!Utils.canUpdate()) { toggle(); return; }
        if (mc.world.getRegistryKey() != World.OVERWORLD) {
            error("These trees are in the Overworld. Go there first.");
            toggle();
            return;
        }
        if (!wearingElytra()) {
            error("Put an elytra on first.");
            toggle();
            return;
        }
        if (Modules.get().get(TreeFinder.class).isActive()) {
            error("Turn tree-finder off first, they would fight over the controls.");
            toggle();
            return;
        }

        route.clear();
        unconfirmed.clear();
        skipped.clear();
        chat.clear();
        ticks = tries = refusals = homesSet = takeoffTicks = nextSwapTick = 0;
        openSentTick = -100;
        listening = roofWarned = false;

        Set<Integer> finished = doneNumbers();
        List<Known> todo = new ArrayList<>();
        for (String line : trees.get()) {
            Known k = SearchPath.parse(line);
            if (k == null) {
                if (!line.isBlank()) warning("Can't read tree '%s'. Write it as: number x z", line);
            } else if (!finished.contains(k.number())) todo.add(k);
        }
        if (todo.isEmpty()) {
            info("Every tree already has a home. Clear the 'done' setting to start over.");
            toggle();
            return;
        }

        double px = mc.player.getX(), pz = mc.player.getZ();
        if (order.get() == Order.Shortest) todo = TreeRoute.shortest(todo, px, pz);
        else todo.sort(Comparator.comparingInt(Known::number));
        route.addAll(todo);
        go(State.Fly);
        info("Visiting %s trees, about %sk blocks. First is tree %s.", route.size(), Math.round(TreeRoute.length(todo, px, pz) / 1000), route.peek().number());
    }

    @Override
    public void onDeactivate() {
        listening = false;
        release();
        route.clear();
    }

    @EventHandler
    private void onGameLeft(GameLeftEvent event) {
        if (isActive()) toggle();
    }

    /** Only remembers the text. It is handled on the next tick, because printing from in here would overwrite the event. */
    @EventHandler
    private void onMessage(ReceiveMessageEvent event) {
        if (listening) chat.add(event.getMessage().getString());
    }

    @EventHandler
    private void onTick(TickEvent.Pre event) {
        if (!Utils.canUpdate()) return;
        ticks++;
        if (!mc.player.isAlive()) {
            error("You died, stopping. Turn the module on again to carry on with the trees that are left.");
            toggle();
            return;
        }
        if (mc.world.getRegistryKey() != World.OVERWORLD) {
            warning("You left the Overworld, stopping.");
            toggle();
            return;
        }

        switch (state) {
            case Fly -> fly();
            case Descend -> descend();
            case Settle -> settle();
            case Reply -> reply();
            case Finish -> finish();
        }
    }

    private void go(State next) {
        state = next;
        stateTick = ticks;
        resetProgress();
    }

    // ---------------------------------------------------------------- Getting there

    private void fly() {
        Known tree = route.peek();
        if (tree == null) { go(State.Finish); return; }
        if (!checkElytra()) return;
        if (!mc.player.isGliding()) { takeOff(); return; }
        takeoffTicks = 0;

        ElytraFly ef = takeOverElytraFly();
        double y = mc.player.getY(), dist = distance(tree);
        boolean low = y < cruiseY.get() - 2;

        if (dist < 0.7) {
            startDescent(tree);
            return;
        }

        steer(ef, tree, dist);
        // Go up first, then along; if something is in the way up, move along to get out from under it.
        boolean blockedUp = low && ticks - checkTick > 40;
        boolean forward = y > cruiseY.get() - 30 || blockedUp;
        ef.verticalSpeed.set(efPrevVertical);
        keys(forward, low, y > cruiseY.get() + 6);

        if (moved() || dist < 10 && !low) { resetProgress(); return; }
        if (blockedUp && !roofWarned) {
            roofWarned = true;
            warning("Can't climb, there may be a roof above you. Moving along to get out from under it.");
        }
        if (ticks - checkTick > 400) {
            error("ElytraFly isn't moving here. Try another mode or a lower speed in ElytraFly, then turn this on again.");
            stopSafely();
        }
    }

    private void startDescent(Known tree) {
        if (!land.get()) {
            holdY = mc.player.getY();
            go(State.Settle);
            return;
        }
        keys(false, false, false);
        if (!mc.world.getChunkManager().isChunkLoaded(tree.x() >> 4, tree.z() >> 4)) {
            if (ticks - stateTick > 0 && ticks % 200 == 0) info("Waiting for the chunks at tree %s to load.", tree.number());
            resetProgress();
            return;
        }
        groundY = mc.world.getTopY(Heightmap.Type.MOTION_BLOCKING, tree.x(), tree.z());
        FluidState fluid = mc.world.getFluidState(new BlockPos(tree.x(), (int) groundY - 1, tree.z()));
        if (fluid.isIn(FluidTags.LAVA)) {
            skip(tree, "there is lava at that spot");
            return;
        }
        if (groundY <= mc.world.getBottomY()) {
            skip(tree, "there is no ground there");
            return;
        }
        overWater = fluid.isIn(FluidTags.WATER);
        go(State.Descend);
    }

    /** Straight down onto the tree, slower and slower towards the end. */
    private void descend() {
        Known tree = route.peek();
        if (tree == null) { go(State.Finish); return; }
        if (mc.player.isOnGround() || mc.player.isTouchingWater()) {
            release();
            holdY = mc.player.getY();
            go(State.Settle);
            return;
        }
        if (!mc.player.isGliding()) {
            if (mc.player.getVelocity().y < 0 && ticks - openSentTick > 10) openElytra();
            return;
        }

        ElytraFly ef = takeOverElytraFly();
        double above = mc.player.getY() - groundY, dist = distance(tree);
        // Can't take off from water, so stay just above it
        if (overWater && above < 1.5) {
            holdY = mc.player.getY();
            go(State.Settle);
            return;
        }
        steer(ef, tree, dist);
        // ElytraFly goes down half of vertical-speed a tick
        ef.verticalSpeed.set(Math.min(efPrevVertical, Math.max(0.3, above / 4)));
        keys(dist > 0.7, false, true);

        if (Math.abs(mc.player.getY() - checkY) > 0.5) resetProgress();
        else if (ticks - checkTick > 60) {
            if (above < 8) { // standing on something the height map doesn't show, or held up just above it
                holdY = mc.player.getY();
                go(State.Settle);
            } else skip(tree, "couldn't get down to it");
        }
    }

    private void skip(Known tree, String why) {
        warning("Skipping tree %s: %s.", tree.number(), why);
        skipped.add(tree.number());
        next();
    }

    private void next() {
        listening = false;
        tries = 0;
        route.poll();
        go(State.Fly);
        if (route.peek() != null) info("Next is tree %s, %s left.", route.peek().number(), route.size());
    }

    // ---------------------------------------------------------------- Setting the home

    private void settle() {
        if (!stayPut()) return;
        if (ticks - stateTick >= settleTicks.get()) send();
    }

    private void send() {
        Known tree = route.peek();
        if (tree == null) { go(State.Finish); return; }
        chat.clear();
        listening = true;
        tries++;
        sendAt = 0;
        go(State.Reply);
        ChatUtils.sendPlayerMsg("/sethome " + name(tree), false);
    }

    private void reply() {
        if (!stayPut()) return;
        if (sendAt > 0) {
            if (ticks >= sendAt) send();
            return;
        }

        Known tree = route.peek();
        if (tree == null) { go(State.Finish); return; }
        String line;
        while ((line = chat.poll()) != null) {
            HomeReply r = HomeReply.read(line, name(tree));
            switch (r.kind()) {
                case Set -> {
                    refusals = 0;
                    homeSet(tree);
                    return;
                }
                case Wait -> {
                    listening = false;
                    if (tries >= 5) {
                        error("The server keeps saying to wait. Turn the module on again later to carry on.");
                        stopSafely();
                        return;
                    }
                    sendAt = ticks + (r.seconds() + 1) * 20;
                    info("The server wants a wait, trying %s again in %s seconds.", name(tree), r.seconds() + 1);
                    return;
                }
                case Full -> {
                    listening = false;
                    error("The server says you have no homes left. %s set this time, %s trees to go. Delete a home or get a higher rank, then turn this on again.", homesSet, route.size());
                    stopSafely();
                    return;
                }
                case Refused -> {
                    if (++refusals >= 3) {
                        listening = false;
                        error("The server refused three homes in a row, stopping. Check the chat for the reason.");
                        stopSafely();
                    } else skip(tree, "the server refused the home");
                    return;
                }
                case Other -> { }
            }
        }
        if (ticks - stateTick > replySeconds.get() * 20) {
            unconfirmed.add(tree.number());
            warning("No clear answer for %s. Check it with /homes.", name(tree));
            homeSet(tree);
        }
    }

    private void homeSet(Known tree) {
        homesSet++;
        if (!unconfirmed.contains(tree.number())) info("Home (highlight)%s(default) is set.", name(tree));
        Set<Integer> finished = doneNumbers();
        finished.add(tree.number());
        StringBuilder text = new StringBuilder();
        for (int n : finished) text.append(text.isEmpty() ? "" : " ").append(n);
        done.set(text.toString());
        next();
    }

    /** Keeps still. In the air that means holding the height. False if we fell off, which goes back to flying. */
    private boolean stayPut() {
        if (mc.player.isGliding()) {
            ElytraFly ef = takeOverElytraFly();
            ef.verticalSpeed.set(Math.min(efPrevVertical, 0.5));
            keys(false, mc.player.getY() < holdY - 0.3, false);
            return true;
        }
        if (mc.player.isOnGround() || mc.player.isTouchingWater()) {
            release();
            return true;
        }
        if (Math.abs(mc.player.getY() - holdY) < 3) return true;
        listening = false;
        go(State.Fly);
        return false;
    }

    private String name(Known tree) { return homeName.get().strip() + tree.number(); }

    private Set<Integer> doneNumbers() {
        Set<Integer> out = new TreeSet<>();
        for (String s : done.get().split("\\D+")) if (!s.isEmpty() && s.length() < 9) out.add(Integer.parseInt(s));
        return out;
    }

    // ---------------------------------------------------------------- Ending

    private void stopSafely() {
        route.clear();
        go(State.Finish);
    }

    /** Comes down where we are, then prints the result and turns off. */
    private void finish() {
        if (mc.player.isOnGround() || mc.player.isTouchingWater()) {
            release();
            info("Done: %s homes set.", homesSet);
            if (!skipped.isEmpty()) warning("Skipped trees: %s. Turn the module on again to retry them.", skipped);
            if (!unconfirmed.isEmpty()) warning("Not confirmed by the server, check with /homes: %s.", unconfirmed);
            toggle();
            return;
        }
        if (!mc.player.isGliding()) {
            if (mc.player.getVelocity().y < 0 && ticks - openSentTick > 10) openElytra();
            return;
        }
        ElytraFly ef = takeOverElytraFly();
        double above = mc.player.getY() - mc.world.getTopY(Heightmap.Type.MOTION_BLOCKING, mc.player.getBlockX(), mc.player.getBlockZ());
        ef.verticalSpeed.set(Math.min(efPrevVertical, Math.max(0.3, above / 4)));
        keys(false, false, true);
        if (Math.abs(mc.player.getY() - checkY) > 0.5) resetProgress();
        else if (ticks - checkTick > 100) {
            warning("Can't get down here. Take over the controls.");
            toggle();
        }
    }

    // ---------------------------------------------------------------- Flight

    private void takeOff() {
        release();
        resetProgress();
        if (mc.player.isTouchingWater() || mc.player.isInLava()) {
            if (takeoffTicks++ == 0) warning("Get out of the water or lava to take off.");
            return;
        }
        if (++takeoffTicks > 200) {
            error("Can't take off. Is there a roof right above you?");
            toggle();
            return;
        }
        // Jump, then open the elytra while falling. Sending it again too soon would close it.
        if (mc.player.isOnGround()) {
            if (takeoffTicks % 10 == 1) mc.player.jump();
        } else if (mc.player.getVelocity().y < 0 && ticks - openSentTick > 10) {
            openElytra();
        }
    }

    private void openElytra() {
        mc.getNetworkHandler().sendPacket(new ClientCommandC2SPacket(mc.player, ClientCommandC2SPacket.Mode.START_FALL_FLYING));
        openSentTick = ticks;
    }

    /** Swaps a worn-out elytra. Returns false while there is nothing to fly with. */
    private boolean checkElytra() {
        if (wearingElytra() && durability(chest()) > minDurability.get()) return true;
        if (ticks < nextSwapTick) return false;
        FindItemResult spare = InvUtils.find(s -> s.getItem() == Items.ELYTRA && durability(s) > minDurability.get());
        if (spare.found()) {
            InvUtils.move().from(spare.slot()).toArmor(2);
            nextSwapTick = ticks + 20;
            info("Swapped to a fresh elytra.");
        } else {
            error("Elytra is almost worn out and there is no spare, landing. Turn this on again to carry on.");
            stopSafely();
        }
        return false;
    }

    private ItemStack chest() { return mc.player.getEquippedStack(EquipmentSlot.CHEST); }
    private boolean wearingElytra() { return chest().getItem() == Items.ELYTRA; }
    private static int durability(ItemStack s) { return s.getMaxDamage() - s.getDamage(); }

    private double distance(Known tree) {
        return Math.hypot(tree.x() + 0.5 - mc.player.getX(), tree.z() + 0.5 - mc.player.getZ());
    }

    /** Looks at the tree and slows down close to it, so it doesn't shoot past. */
    private void steer(ElytraFly ef, Known tree, double dist) {
        double dx = tree.x() + 0.5 - mc.player.getX(), dz = tree.z() + 0.5 - mc.player.getZ();
        if (dist > 0.2) mc.player.setYaw((float) Math.toDegrees(Math.atan2(dz, dx)) - 90f);
        mc.player.setPitch(0);
        // ElytraFly moves horizontal-speed blocks a tick
        ef.horizontalSpeed.set(Math.min(efPrevHorizontal, Math.max(0.15, dist / 4)));
    }

    private void keys(boolean forward, boolean up, boolean down) {
        mc.options.forwardKey.setPressed(forward);
        mc.options.jumpKey.setPressed(up);
        mc.options.sneakKey.setPressed(down);
        keysHeld = true;
    }

    private boolean moved() {
        return new Vec3d(mc.player.getX(), mc.player.getY(), mc.player.getZ()).squaredDistanceTo(checkX, checkY, checkZ) > 100;
    }

    private void resetProgress() {
        checkX = mc.player.getX();
        checkY = mc.player.getY();
        checkZ = mc.player.getZ();
        checkTick = ticks;
    }

    // ---------------------------------------------------------------- Meteor's ElytraFly

    private ElytraFly takeOverElytraFly() {
        ElytraFly ef = Modules.get().get(ElytraFly.class);
        if (!efSaved) {
            efPrevActive = ef.isActive();
            efPrevFireworks = ef.useFireworks.get();
            efPrevAutopilot = ef.autoPilot.get();
            efPrevHorizontal = ef.horizontalSpeed.get();
            efPrevVertical = ef.verticalSpeed.get();
            efPrevMode = ef.flightMode.get();
            efSaved = true;
            ef.useFireworks.set(false);
            ef.autoPilot.set(false);
            // Pitch40 and Bounce steer by themselves
            if (efPrevMode == ElytraFlightModes.Pitch40 || efPrevMode == ElytraFlightModes.Bounce) ef.flightMode.set(ElytraFlightModes.Vanilla);
        }
        if (!ef.isActive()) ef.toggle();
        return ef;
    }

    /** Lets go of the keys and puts ElytraFly back how it was. */
    private void release() {
        if (keysHeld) {
            mc.options.forwardKey.setPressed(false);
            mc.options.jumpKey.setPressed(false);
            mc.options.sneakKey.setPressed(false);
            keysHeld = false;
        }
        if (!efSaved) return;
        efSaved = false;
        ElytraFly ef = Modules.get().get(ElytraFly.class);
        if (mc.player != null && ef.isActive() != efPrevActive) {
            // Turning ElytraFly off can cut the glide or swap to a chestplate. Never do that here.
            ElytraFly.ChestSwapMode swap = ef.chestSwap.get();
            Setting<?> dropSetting = ef.settings.get("insta-drop");
            BoolSetting drop = dropSetting instanceof BoolSetting b && b.get() ? b : null;
            ef.chestSwap.set(ElytraFly.ChestSwapMode.Never);
            if (drop != null) drop.set(false);
            ef.toggle();
            ef.chestSwap.set(swap);
            if (drop != null) drop.set(true);
        }
        ef.flightMode.set(efPrevMode);
        ef.useFireworks.set(efPrevFireworks);
        ef.autoPilot.set(efPrevAutopilot);
        ef.horizontalSpeed.set(efPrevHorizontal);
        ef.verticalSpeed.set(efPrevVertical);
    }

    @Override
    public String getInfoString() {
        Known tree = route.peek();
        return tree == null ? null : name(tree) + ", " + route.size() + " left";
    }
}
