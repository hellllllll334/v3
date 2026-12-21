package com.sky.treefinder.modules;

import com.sky.treefinder.SearchPath;
import com.sky.treefinder.SearchPath.Known;
import com.sky.treefinder.SearchPath.Point;
import com.sky.treefinder.TreeFinderAddon;
import com.sky.treefinder.TreeScanner;
import it.unimi.dsi.fastutil.longs.Long2IntOpenHashMap;
import meteordevelopment.meteorclient.events.game.GameLeftEvent;
import meteordevelopment.meteorclient.events.world.ChunkDataEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.settings.*;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.systems.modules.movement.elytrafly.ElytraFlightModes;
import meteordevelopment.meteorclient.systems.modules.movement.elytrafly.ElytraFly;
import meteordevelopment.meteorclient.systems.waypoints.Waypoint;
import meteordevelopment.meteorclient.systems.waypoints.Waypoints;
import meteordevelopment.meteorclient.utils.Utils;
import meteordevelopment.meteorclient.utils.player.FindItemResult;
import meteordevelopment.meteorclient.utils.player.InvUtils;
import meteordevelopment.meteorclient.utils.player.PlayerUtils;
import meteordevelopment.meteorclient.utils.render.MeteorToast;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.client.sound.PositionedSoundInstance;
import net.minecraft.entity.Entity;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.entity.decoration.DisplayEntity;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.network.packet.c2s.play.ClientCommandC2SPacket;
import net.minecraft.sound.SoundEvents;
import net.minecraft.util.Hand;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.ChunkPos;
import net.minecraft.util.math.MathHelper;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.World;
import net.minecraft.world.chunk.Chunk;
import org.lwjgl.glfw.GLFW;

import java.util.ArrayList;
import java.util.List;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;

public class TreeFinder extends Module {
    public enum Pattern { Smart, Gaps, Ring, Area }
    public enum Flight { ElytraFly, Rockets, ScanOnly }
    public enum OnFound { Circle, KeepSearching, Land }

    private final SettingGroup sgSearch = settings.getDefaultGroup();
    private final SettingGroup sgFlight = settings.createGroup("Flight");
    private final SettingGroup sgDetect = settings.createGroup("Detection");
    private final SettingGroup sgNotify = settings.createGroup("Notification");

    // Search

    private final Setting<Pattern> pattern = sgSearch.add(new EnumSetting.Builder<Pattern>()
        .name("pattern")
        .description("Smart = the empty gaps first, then everything else inside max-distance. Gaps = only the parts of the ring with no known tree, widest first. Ring = the whole ring around spawn. Area = square spiral around a point.")
        .defaultValue(Pattern.Smart)
        .build()
    );

    private final Setting<Integer> maxDistance = sgSearch.add(new IntSetting.Builder()
        .name("max-distance")
        .description("Never search further than this from 0 0. The Christmas trees are all within 10000.")
        .defaultValue(10000).range(500, 100000).sliderRange(1000, 10000)
        .build()
    );

    private final Setting<Integer> ringInner = sgSearch.add(new IntSetting.Builder()
        .name("ring-inner")
        .description("Inner distance from 0 0. Trees 5 to 17 were 5770 to 6540 out, so this ring goes first.")
        .defaultValue(5750).range(0, 30000).sliderRange(0, 10000)
        .visible(() -> pattern.get() != Pattern.Area)
        .build()
    );

    private final Setting<Integer> ringOuter = sgSearch.add(new IntSetting.Builder()
        .name("ring-outer")
        .description("Outer distance from 0 0.")
        .defaultValue(6600).range(0, 30000).sliderRange(0, 10000)
        .visible(() -> pattern.get() != Pattern.Area)
        .build()
    );

    private final Setting<Integer> minGap = sgSearch.add(new IntSetting.Builder()
        .name("min-gap")
        .description("Smallest gap between two known trees that is worth searching, in degrees.")
        .defaultValue(25).range(1, 360).sliderRange(5, 90)
        .visible(() -> pattern.get() == Pattern.Gaps || pattern.get() == Pattern.Smart)
        .build()
    );

    private final Setting<Integer> areaX = sgSearch.add(new IntSetting.Builder()
        .name("area-x").description("Centre X of the area.")
        .defaultValue(1700).noSlider()
        .visible(() -> pattern.get() == Pattern.Area)
        .build()
    );

    private final Setting<Integer> areaZ = sgSearch.add(new IntSetting.Builder()
        .name("area-z").description("Centre Z of the area.")
        .defaultValue(6000).noSlider()
        .visible(() -> pattern.get() == Pattern.Area)
        .build()
    );

    private final Setting<Integer> areaRadius = sgSearch.add(new IntSetting.Builder()
        .name("area-radius").description("How far out from the centre to search.")
        .defaultValue(1000).range(100, 30000).sliderRange(100, 10000)
        .visible(() -> pattern.get() == Pattern.Area)
        .build()
    );

    private final Setting<Boolean> autoLane = sgSearch.add(new BoolSetting.Builder()
        .name("auto-lane-width")
        .description("Space the passes by how many chunks the server sends you. Wait for the chunks around you to load before turning the module on.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Integer> laneChunks = sgSearch.add(new IntSetting.Builder()
        .name("lane-width")
        .description("Chunks between two passes. Lower it if the server only sends a few chunks around you.")
        .defaultValue(10).range(2, 32).sliderRange(4, 24)
        .visible(() -> !autoLane.get())
        .build()
    );

    private final Setting<List<String>> knownTrees = sgSearch.add(new StringListSetting.Builder()
        .name("known-trees")
        .description("Trees you don't want alerts for: number x z (or number x y z).")
        .defaultValue(
            "1 5075 5402", "2 6808 -3016", "3 8988 -1855", "4 7191 -6793", "5 -5833 2711", "6 -5656 -1160",
            "7 2144 -6176", "8 -1993 6007", "9 -1543 -6239", "10 -5632 2936", "11 -5488 -3136", "12 -3383 5350",
            "13 5335 3367", "14 6040 1384", "15 5751 -2187", "16 6448 -720", "17 -4800 -3888", "18 -848 3936", "19 7868 3517"
        )
        .build()
    );

    // Flight

    private final Setting<Flight> flight = sgFlight.add(new EnumSetting.Builder<Flight>()
        .name("flight")
        .description("ElytraFly = steers Meteor's ElytraFly (uses the speed you set there). Rockets = normal gliding with firework rockets. ScanOnly = you fly, it only looks.")
        .defaultValue(Flight.ElytraFly)
        .build()
    );

    private final Setting<Boolean> fallback = sgFlight.add(new BoolSetting.Builder()
        .name("rocket-fallback")
        .description("Switch to rockets if ElytraFly isn't getting anywhere.")
        .defaultValue(true)
        .visible(() -> flight.get() == Flight.ElytraFly)
        .build()
    );

    private final Setting<Integer> cruiseY = sgFlight.add(new IntSetting.Builder()
        .name("cruise-height")
        .description("Height to fly at. 330 is above the build limit, so there is nothing to crash into, and whole chunks are scanned from any height.")
        .defaultValue(330).range(64, 600).sliderRange(100, 400)
        .visible(() -> flight.get() != Flight.ScanOnly)
        .build()
    );

    private final Setting<Integer> rocketDelay = sgFlight.add(new IntSetting.Builder()
        .name("rocket-delay")
        .description("Least ticks between two rockets.")
        .defaultValue(40).range(5, 200).sliderRange(10, 100)
        .visible(() -> flight.get() != Flight.ScanOnly)
        .build()
    );

    private final Setting<Integer> rocketSlot = sgFlight.add(new IntSetting.Builder()
        .name("rocket-slot")
        .description("Hotbar slot that rockets are moved to when the hotbar has none.")
        .defaultValue(9).range(1, 9).sliderRange(1, 9)
        .visible(() -> flight.get() != Flight.ScanOnly)
        .build()
    );

    private final Setting<Integer> minDurability = sgFlight.add(new IntSetting.Builder()
        .name("min-durability")
        .description("Swap to another elytra below this, or glide down and land if you have none.")
        .defaultValue(60).range(10, 400).sliderRange(10, 200)
        .visible(() -> flight.get() != Flight.ScanOnly)
        .build()
    );

    // Detection

    private final Setting<Integer> minDecor = sgDetect.add(new IntSetting.Builder()
        .name("min-decorations")
        .description("Lights, baubles and heads next to leaves needed to call it a tree. Use .treescan next to a real one to see its numbers.")
        .defaultValue(12).range(1, 1000).sliderRange(1, 100)
        .build()
    );

    private final Setting<Integer> minLeaves = sgDetect.add(new IntSetting.Builder()
        .name("min-leaves").description("Leaf blocks needed around the decorations.")
        .defaultValue(80).range(1, 10000).sliderRange(1, 500)
        .build()
    );

    private final Setting<Integer> minHeight = sgDetect.add(new IntSetting.Builder()
        .name("min-height").description("Height between the lowest and highest decoration.")
        .defaultValue(12).range(1, 300).sliderRange(1, 60)
        .build()
    );

    private final Setting<Integer> minDisplays = sgDetect.add(new IntSetting.Builder()
        .name("min-displays")
        .description("Also alert for this many display entities in one spot, in case the tree is made of those. 0 = off.")
        .defaultValue(60).range(0, 2000).sliderRange(0, 200)
        .build()
    );

    // Notification

    private final Setting<OnFound> onFound = sgNotify.add(new EnumSetting.Builder<OnFound>()
        .name("when-found")
        .description("Circle = stay above the tree until you turn the module off. KeepSearching = carry on. Land = glide down.")
        .defaultValue(OnFound.Circle)
        .visible(() -> flight.get() != Flight.ScanOnly)
        .build()
    );

    private final Setting<Integer> toastSeconds = sgNotify.add(new IntSetting.Builder()
        .name("popup-seconds").description("How long the pop-up stays on screen.")
        .defaultValue(15).range(1, 120).sliderRange(3, 60)
        .build()
    );

    private final Setting<Boolean> flashWindow = sgNotify.add(new BoolSetting.Builder()
        .name("flash-window").description("Flash Minecraft in the taskbar if you are in another window.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Boolean> addWaypoint = sgNotify.add(new BoolSetting.Builder()
        .name("waypoint").description("Add a Meteor waypoint on the tree.")
        .defaultValue(true)
        .build()
    );

    private final TreeScanner scanner = new TreeScanner();
    private final Queue<Chunk> toScan = new ConcurrentLinkedQueue<>();
    private final List<BlockPos> found = new ArrayList<>();
    private final List<Known> known = new ArrayList<>();
    private final List<Integer> knownSeen = new ArrayList<>();

    private List<Point> path = List.of();
    private int index, ticks, openSentTick, takeoffTicks, rocketCd, nextSwapTick;
    private int lane = 10;
    private boolean secondPass, landing, done;
    private BlockPos circle;

    // Progress check
    private double checkX, checkY, checkZ;
    private int checkTick;
    private boolean efBroken, roofWarned;

    // What we changed in ElytraFly, to put back
    private boolean keysHeld, efSaved, efPrevActive, efPrevFireworks, efPrevAutopilot;
    private ElytraFlightModes efPrevMode;

    public TreeFinder() {
        super(TreeFinderAddon.CATEGORY, "tree-finder", "Elytra-flies over an area and notifies you when it finds a Christmas tree.");
    }

    @Override
    public void onActivate() {
        if (!Utils.canUpdate()) { toggle(); return; }
        if (mc.world.getRegistryKey() != World.OVERWORLD) {
            error("The trees are in the Overworld. Go there first.");
            toggle();
            return;
        }

        scanner.clear();
        toScan.clear();
        found.clear();
        known.clear();
        knownSeen.clear();
        for (String line : knownTrees.get()) {
            Known k = SearchPath.parse(line);
            if (k != null) known.add(k);
            else if (!line.isBlank()) warning("Can't read known tree '%s'. Write it as: number x z", line);
        }

        index = ticks = takeoffTicks = rocketCd = nextSwapTick = 0;
        openSentTick = -100;
        secondPass = landing = done = efBroken = roofWarned = false;
        circle = null;
        for (Chunk chunk : Utils.chunks()) toScan.add(chunk);

        if (flight.get() == Flight.ScanOnly) {
            info("Scanning while you fly.");
            return;
        }
        if (!wearingElytra()) {
            error("Put an elytra on first.");
            toggle();
            return;
        }

        double px = mc.player.getX(), pz = mc.player.getZ();
        lane = autoLane.get() ? loadedWidth() : laneChunks.get();
        double spacing = lane * 16, limit = maxDistance.get();
        int inner = Math.min(ringInner.get(), ringOuter.get()), outer = Math.max(ringInner.get(), ringOuter.get());
        path = switch (pattern.get()) {
            case Smart -> SearchPath.smart(known, inner, outer, limit, spacing, minGap.get(), px, pz);
            case Gaps -> SearchPath.gaps(known, inner, outer, spacing, minGap.get(), px, pz);
            case Ring -> SearchPath.ring(inner, outer, spacing, px, pz);
            case Area -> SearchPath.spiral(areaX.get(), areaZ.get(), areaRadius.get(), spacing);
        };
        path = SearchPath.within(path, limit);
        if (path.isEmpty()) {
            error("Nothing to search. Raise max-distance, lower min-gap or use another pattern.");
            toggle();
            return;
        }
        resetProgress();
        info("Searching up to %sk blocks of flight path (passes %s chunks apart), starting at %s %s.", (int) (SearchPath.length(path) / 1000), lane, (int) path.getFirst().x(), (int) path.getFirst().z());
    }

    @Override
    public void onDeactivate() {
        release();
        toScan.clear();
        path = List.of();
    }

    @EventHandler
    private void onGameLeft(GameLeftEvent event) {
        if (isActive()) toggle();
    }

    @EventHandler
    private void onChunkData(ChunkDataEvent event) {
        toScan.add(event.chunk());
    }

    @EventHandler
    private void onTick(TickEvent.Pre event) {
        if (!Utils.canUpdate()) return;
        if (mc.world.getRegistryKey() != World.OVERWORLD) {
            warning("You left the Overworld, stopping.");
            toggle();
            return;
        }
        ticks++;
        if (rocketCd > 0) rocketCd--;

        scanQueue();
        if (minDisplays.get() > 0 && ticks % 40 == 0) scanDisplays();
        if (flight.get() != Flight.ScanOnly) fly();
    }

    // ---------------------------------------------------------------- Detection

    private void scanQueue() {
        long end = System.nanoTime() + 4_000_000L; // at most about 4 ms a tick
        Chunk chunk;
        while ((chunk = toScan.poll()) != null) {
            TreeScanner.Stats s = scanner.scan(chunk);
            if (s != null && s.decor >= minDecor.get() && s.leaves >= minLeaves.get() && s.height() >= minHeight.get()) {
                treeAt(new BlockPos(s.x(), s.y(), s.z()));
            }
            if (System.nanoTime() > end) return;
        }
    }

    private void scanDisplays() {
        Long2IntOpenHashMap counts = new Long2IntOpenHashMap();
        for (Entity e : mc.world.getEntities()) {
            if (!(e instanceof DisplayEntity)) continue;
            long cell = ChunkPos.toLong(e.getBlockX() >> 5, e.getBlockZ() >> 5);
            if (counts.addTo(cell, 1) + 1 == minDisplays.get()) treeAt(e.getBlockPos());
        }
    }

    private void treeAt(BlockPos pos) {
        if (Math.hypot(pos.getX(), pos.getZ()) > maxDistance.get() + 100) return;
        for (Known k : known) {
            if (Math.hypot(k.x() - pos.getX(), k.z() - pos.getZ()) > 150) continue;
            if (!knownSeen.contains(k.number())) {
                knownSeen.add(k.number());
                info("Passed tree %s, which you already know. The detector works.", k.number());
            }
            return;
        }
        for (BlockPos f : found) {
            if (Math.hypot(f.getX() - pos.getX(), f.getZ() - pos.getZ()) < 80) return;
        }
        found.add(pos);
        alert(pos);

        if (onFound.get() == OnFound.Circle && circle == null) circle = pos;
        else if (onFound.get() == OnFound.Land) landing = true;
    }

    private void alert(BlockPos pos) {
        String coords = pos.getX() + " " + pos.getY() + " " + pos.getZ();
        mc.getToastManager().add(new MeteorToast.Builder("Christmas tree found!")
            .text(coords)
            .icon(Items.SPRUCE_SAPLING)
            .duration(toastSeconds.get() * 1000L)
            .sound(PositionedSoundInstance.master(SoundEvents.ENTITY_PLAYER_LEVELUP, 1f, 1f))
            .build());
        info("Christmas tree found at (highlight)%s(default)!", coords);

        if (addWaypoint.get()) {
            Waypoints.get().add(new Waypoint.Builder()
                .name("Tree " + pos.getX() + " " + pos.getZ())
                .icon("star")
                .pos(pos)
                .dimension(PlayerUtils.getDimension())
                .build());
        }
        if (flashWindow.get()) GLFW.glfwRequestWindowAttention(mc.getWindow().getHandle());
    }

    // ---------------------------------------------------------------- Flight

    private void fly() {
        if (landing) { land(); return; }
        if (!checkElytra()) return;
        if (!mc.player.isGliding()) { takeOff(); return; }
        takeoffTicks = 0;

        Point target = circle != null ? new Point(circle.getX(), circle.getZ()) : nextPoint();
        if (target == null) {
            if (!done) {
                done = true;
                warning("Searched everything, no new tree. Try another pattern or a wider ring.");
            }
            landing = true;
            return;
        }

        if (flight.get() == Flight.ElytraFly && !efBroken) flyHack(target);
        else flyRockets(target);
    }

    /** The next spot that hasn't been seen yet. Points already covered by earlier passes are skipped. */
    private Point nextPoint() {
        while (true) {
            while (index < path.size()) {
                Point p = path.get(index);
                if (p.dist(mc.player.getX(), mc.player.getZ()) > 24 && !covered(p)) return p;
                index++;
            }
            if (secondPass) return null;

            // One more go at the spots whose chunks never arrived
            secondPass = true;
            List<Point> missed = new ArrayList<>();
            for (Point p : path) if (!scanner.isScanned(chunk(p.x()), chunk(p.z()))) missed.add(p);
            if (missed.isEmpty()) return null;
            info("Going back for %s spots that didn't load.", missed.size());
            path = missed;
            index = 0;
        }
    }

    private boolean covered(Point p) {
        int x = chunk(p.x()), z = chunk(p.z()), r = lane / 2;
        return scanner.isScanned(x, z) && scanner.isScanned(x + r, z) && scanner.isScanned(x - r, z)
            && scanner.isScanned(x, z + r) && scanner.isScanned(x, z - r);
    }

    /** How many chunks wide one pass sees, from what is loaded around the player right now. */
    private int loadedWidth() {
        int x = chunk(mc.player.getX()), z = chunk(mc.player.getZ()), r = 0;
        while (r < 16 && loaded(x + r + 1, z) && loaded(x - r - 1, z) && loaded(x, z + r + 1) && loaded(x, z - r - 1)) r++;
        return Math.max(4, r * 2 - 2); // a little overlap, so a tree on the edge isn't cut in half
    }

    private boolean loaded(int x, int z) {
        return mc.world.getChunkManager().isChunkLoaded(x, z);
    }

    private static int chunk(double block) {
        return MathHelper.floor(block) >> 4;
    }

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

    private void flyHack(Point target) {
        takeOverElytraFly();
        double y = mc.player.getY(), dist = target.dist(mc.player.getX(), mc.player.getZ());
        boolean low = y < cruiseY.get() - 2, hover = circle != null && dist < 6;

        face(target, 0);
        // Go up first, then along; if something is in the way up, move along to get out from under it
        boolean blockedUp = low && ticks - checkTick > 40;
        mc.options.forwardKey.setPressed(!hover && (y > cruiseY.get() - 30 || blockedUp));
        mc.options.jumpKey.setPressed(low);
        mc.options.sneakKey.setPressed(y > cruiseY.get() + 6);
        keysHeld = true;

        if (hover && !low || moved()) { resetProgress(); return; }
        if (blockedUp && !roofWarned) {
            roofWarned = true;
            warning("Can't climb, there may be a roof above you. Moving along to get out from under it.");
        }
        if (ticks - checkTick > 160) {
            release();
            if (fallback.get()) {
                efBroken = true;
                resetProgress();
                warning("ElytraFly isn't moving here, switching to rockets.");
            } else {
                error("ElytraFly isn't moving here. Try another mode in it, or set flight to Rockets.");
                toggle();
            }
        }
    }

    private void flyRockets(Point target) {
        release();
        double y = mc.player.getY();
        float pitch = y < cruiseY.get() - 15 ? -45 : y < cruiseY.get() - 2 ? -15 : y > cruiseY.get() + 6 ? 12 : 0;
        face(target, pitch);

        if (moved()) resetProgress();
        else if (ticks - checkTick > 300) {
            error("Stuck: not moving with rockets either. Landing.");
            landing = true;
            return;
        }
        boolean slow = mc.player.getVelocity().horizontalLength() < 0.9;
        if ((y < cruiseY.get() - 2 || slow) && rocketCd <= 0) fireRocket();
    }

    private void fireRocket() {
        FindItemResult rocket = InvUtils.findInHotbar(Items.FIREWORK_ROCKET);
        if (!rocket.found()) {
            FindItemResult stored = InvUtils.find(Items.FIREWORK_ROCKET);
            if (!stored.found()) {
                error("Out of rockets, landing.");
                landing = true;
                return;
            }
            InvUtils.move().from(stored.slot()).toHotbar(rocketSlot.get() - 1);
            rocketCd = 3; // fire once the move has synced
            return;
        }
        if (rocket.isOffhand()) mc.interactionManager.interactItem(mc.player, Hand.OFF_HAND);
        else {
            InvUtils.swap(rocket.slot(), true);
            mc.interactionManager.interactItem(mc.player, Hand.MAIN_HAND);
            InvUtils.swapBack();
        }
        rocketCd = rocketDelay.get();
    }

    /** Glides down gently. Falling slower than 0.5 blocks a tick keeps fall damage at zero. */
    private void land() {
        release();
        if (mc.player.isOnGround() || mc.player.isTouchingWater()) {
            info("Landed.");
            toggle();
            return;
        }
        double vy = mc.player.getVelocity().y;
        if (!mc.player.isGliding()) {
            if (vy < 0 && ticks - openSentTick > 10) openElytra();
            return;
        }
        mc.player.setPitch(vy < -0.45 ? -8 : 15);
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
            error("Elytra is almost worn out and there is no spare, landing.");
            landing = true;
        }
        return false;
    }

    private ItemStack chest() { return mc.player.getEquippedStack(EquipmentSlot.CHEST); }
    private boolean wearingElytra() { return chest().getItem() == Items.ELYTRA; }
    private static int durability(ItemStack s) { return s.getMaxDamage() - s.getDamage(); }

    private void face(Point target, float pitch) {
        double dx = target.x() - mc.player.getX(), dz = target.z() - mc.player.getZ();
        mc.player.setYaw((float) Math.toDegrees(Math.atan2(dz, dx)) - 90f);
        mc.player.setPitch(pitch);
    }

    private boolean moved() {
        Vec3d p = new Vec3d(mc.player.getX(), mc.player.getY(), mc.player.getZ());
        return p.squaredDistanceTo(checkX, checkY, checkZ) > 100;
    }

    private void resetProgress() {
        checkX = mc.player.getX();
        checkY = mc.player.getY();
        checkZ = mc.player.getZ();
        checkTick = ticks;
    }

    // ---------------------------------------------------------------- Meteor's ElytraFly

    private void takeOverElytraFly() {
        ElytraFly ef = Modules.get().get(ElytraFly.class);
        if (!efSaved) {
            efPrevActive = ef.isActive();
            efPrevFireworks = ef.useFireworks.get();
            efPrevAutopilot = ef.autoPilot.get();
            efPrevMode = ef.flightMode.get();
            efSaved = true;
            ef.useFireworks.set(false);
            ef.autoPilot.set(false);
            // Pitch40 and Bounce steer by themselves
            if (efPrevMode == ElytraFlightModes.Pitch40 || efPrevMode == ElytraFlightModes.Bounce) ef.flightMode.set(ElytraFlightModes.Vanilla);
        }
        if (!ef.isActive()) ef.toggle();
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
            // Turning ElytraFly off can cut the glide or swap to a chestplate. Never do that up here.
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
    }

    @Override
    public String getInfoString() {
        if (!found.isEmpty()) return found.size() + " found";
        if (path.isEmpty()) return scanner.scannedCount() + " chunks";
        return (index * 100 / path.size()) + "%";
    }
}
