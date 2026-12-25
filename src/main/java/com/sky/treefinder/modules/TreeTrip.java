package com.sky.treefinder.modules;

import com.sky.treefinder.RoofScan;
import com.sky.treefinder.SearchPath;
import com.sky.treefinder.SearchPath.Known;
import com.sky.treefinder.TreeFinderAddon;
import com.sky.treefinder.TreeRoute;
import meteordevelopment.meteorclient.events.game.GameLeftEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.settings.*;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.systems.modules.movement.elytrafly.ElytraFlightModes;
import meteordevelopment.meteorclient.systems.modules.movement.elytrafly.ElytraFly;
import meteordevelopment.meteorclient.utils.Utils;
import meteordevelopment.meteorclient.utils.player.FindItemResult;
import meteordevelopment.meteorclient.utils.player.InvUtils;
import meteordevelopment.meteorclient.utils.player.Rotations;
import meteordevelopment.meteorclient.utils.world.BlockUtils;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.block.BlockState;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.network.packet.c2s.play.ClientCommandC2SPacket;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.MathHelper;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.Heightmap;
import net.minecraft.world.World;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Deque;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;

/** Flies to every tree on the list with Meteor's ElytraFly and lands there, digging through roofs if asked. What happens at a tree is up to the subclass. */
public abstract class TreeTrip extends Module {
    public enum Order { Shortest, Numbered }
    private enum State { Fly, Descend, AtTree, Finish }

    private final SettingGroup sgTrees = settings.getDefaultGroup();
    private final SettingGroup sgFlight = settings.createGroup("Flight");
    private final SettingGroup sgRoof = settings.createGroup("Roof");

    // Trees

    private final Setting<List<String>> trees = sgTrees.add(new StringListSetting.Builder()
        .name("tree-list") // was "trees": a new name, so an older saved list doesn't replace these spots
        .description("Overworld trees to visit: number x z. 20 is in the Nether and 23 is in the End, so they aren't here.")
        .defaultValue(
            "1 5092 5406", "2 6828 -3013", "3 8994 -1893", "4 7189 -6790", "5 -5839 2709", "6 -5645 -1169",
            "7 2153 -6153", "8 -1987 6014", "9 -1534 -6223", "10 -5630 2930", "11 -5485 -3140", "12 -3383 5350",
            "13 5340 3370", "14 6041 1385", "15 5740 -2185", "16 6445 -715", "17 -4800 -3890", "18 -840 3928",
            "19 7867 3515", "21 -7642 -5050", "22 8098 -5245", "24 -4190 7839"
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
        .description("Trees that are finished. They are skipped, so you can stop and carry on later. Clear it to start over.")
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
        .description("Land at the tree. If off, it stays up in the air above it.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Integer> minDurability = sgFlight.add(new IntSetting.Builder()
        .name("min-durability")
        .description("Swap to another elytra below this, or land and stop if you have none.")
        .defaultValue(60).range(10, 400).sliderRange(10, 200)
        .build()
    );

    // Roof

    private final Setting<Boolean> digRoof;

    private final Setting<Integer> roofMinY = sgRoof.add(new IntSetting.Builder()
        .name("roof-min-height")
        .description("Never break anything lower than this, so it can't dig up bases or the ground.")
        .defaultValue(100).range(-64, 319).sliderRange(60, 319)
        .build()
    );

    private final Setting<Integer> roofThickness = sgRoof.add(new IntSetting.Builder()
        .name("max-thickness")
        .description("Thickest roof to dig through. Anything thicker counts as ground.")
        .defaultValue(10).range(1, 64).sliderRange(1, 20)
        .build()
    );

    private final Setting<Integer> holeSearch = sgRoof.add(new IntSetting.Builder()
        .name("hole-search")
        .description("How many blocks around the tree to look for a hole or a thinner spot.")
        .defaultValue(6).range(0, 12).sliderRange(0, 12)
        .build()
    );

    private final Deque<Known> route = new ArrayDeque<>();
    private final Set<Integer> skipped = new TreeSet<>();
    private final Set<BlockPos> stuckBlocks = new HashSet<>();

    private State state = State.Fly;
    private int ticks, stateTick, finishedTrees;
    private int openSentTick, takeoffTicks, nextSwapTick;
    private double landX, landZ, holdY;
    private int groundY;
    private int walkedTo;
    private boolean throughRoof, overWater, roofWarned;

    // The block being broken
    private BlockPos mining;
    private int mineEnd;

    // Progress check
    private double checkX, checkY, checkZ;
    private int checkTick;

    // What we changed in ElytraFly, to put back
    private boolean keysHeld, efSaved, efPrevActive, efPrevFireworks, efPrevAutopilot;
    private double efPrevHorizontal, efPrevVertical;
    private ElytraFlightModes efPrevMode;

    protected TreeTrip(String name, String description, boolean digByDefault) {
        super(TreeFinderAddon.CATEGORY, name, description);
        digRoof = sgRoof.add(new BoolSetting.Builder()
            .name("dig-roof")
            .description("Break through a roof to get down to the tree, and again to get back on top. Needs a good pickaxe.")
            .defaultValue(digByDefault)
            .build()
        );
    }

    /** Runs every tick after landing at a tree. Call treeDone, skip or stopSafely to move on. */
    protected abstract void atTree(Known tree, int ticksHere);

    /** A new trip starts. */
    protected void onStart() {}

    /** The trip is over and we are on the ground. */
    protected abstract void printResult(int finished);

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
        for (Class<? extends Module> other : List.of(TreeFinder.class, TreeHomes.class, TreeVisit.class)) {
            Module m = Modules.get().get(other);
            if (m == this || !m.isActive()) continue;
            error("Turn %s off first, they would fight over the controls.", m.name);
            toggle();
            return;
        }

        route.clear();
        skipped.clear();
        stuckBlocks.clear();
        mining = null;
        ticks = finishedTrees = takeoffTicks = nextSwapTick = 0;
        openSentTick = -100;
        roofWarned = false;
        walkedTo = 0;
        onStart();

        Set<Integer> finished = doneNumbers();
        List<Known> todo = new ArrayList<>();
        for (String line : trees.get()) {
            Known k = SearchPath.parse(line);
            if (k == null) {
                if (!line.isBlank()) warning("Can't read tree '%s'. Write it as: number x z", line);
            } else if (!finished.contains(k.number())) todo.add(k);
        }
        if (todo.isEmpty()) {
            info("Every tree is done. Clear the 'done' setting to start over.");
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
        release();
        route.clear();
    }

    @EventHandler
    private void onGameLeft(GameLeftEvent event) {
        if (isActive()) toggle();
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
            case AtTree -> stay();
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
        double x = tree.x() + 0.5, z = tree.z() + 0.5;
        double y = mc.player.getY(), dist = distance(x, z);
        boolean low = y < cruiseY.get() - 2;

        if (dist < 0.7 && !low) {
            startDescent(tree);
            return;
        }

        if (low && digRoof.get()) {
            BlockPos above = inTheWay(true, 0.7);
            if (above != null && above.getY() >= roofMinY.get() && canDig(above)) {
                ef.verticalSpeed.set(Math.min(efPrevVertical, 0.5));
                keys(false, true, false);
                mine(above);
                resetProgress();
                return;
            }
        }

        steer(ef, x, z, dist);
        // Go up first, then along; if something is in the way up, move along to get out from under it.
        boolean blockedUp = low && ticks - checkTick > 40;
        boolean forward = y > cruiseY.get() - (digRoof.get() ? 4 : 30) || blockedUp;
        ef.verticalSpeed.set(efPrevVertical);
        keys(forward && dist > 0.5, low, y > cruiseY.get() + 6);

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
            arrive();
            return;
        }
        keys(false, false, false);
        if (!mc.world.getChunkManager().isChunkLoaded(tree.x() >> 4, tree.z() >> 4)) {
            if (ticks % 200 == 0) info("Waiting for the chunks at tree %s to load.", tree.number());
            resetProgress();
            return;
        }

        int x = tree.x(), z = tree.z();
        RoofScan.Column spot = column(x, z);
        boolean roofHere = spot.hasRoof();
        if (digRoof.get() && spot.hasRoof() || spot.land() == RoofScan.LAVA) {
            // Take a hole or a thin spot close by if that is quicker, and stay away from bedrock and lava
            double best = cost(spot);
            int r = holeSearch.get();
            for (int dx = -r; dx <= r; dx++) {
                for (int dz = -r; dz <= r; dz++) {
                    if (!mc.world.getChunkManager().isChunkLoaded((tree.x() + dx) >> 4, (tree.z() + dz) >> 4)) continue;
                    RoofScan.Column c = column(tree.x() + dx, tree.z() + dz);
                    double cost = cost(c) + Math.hypot(dx, dz) * 0.5;
                    if (cost < best) {
                        best = cost;
                        spot = c;
                        x = tree.x() + dx;
                        z = tree.z() + dz;
                    }
                }
            }
        }
        if (spot.land() == RoofScan.AIR) { skip(tree, "there is no ground there"); return; }
        if (spot.land() == RoofScan.LAVA) { skip(tree, "there is lava at that spot"); return; }
        if (spot.blocked()) { skip(tree, "the roof there can't be broken"); return; }

        landX = x + 0.5;
        landZ = z + 0.5;
        groundY = spot.landY();
        throughRoof = roofHere || spot.hasRoof(); // also when using a hole that is already there, to clear its edges
        overWater = spot.land() == RoofScan.WATER;
        if (spot.dig() > 0) info("Roof above tree %s, digging through %s blocks.", tree.number(), spot.dig());
        go(State.Descend);
    }

    private static double cost(RoofScan.Column c) {
        if (c.blocked() || c.land() == RoofScan.LAVA || c.land() == RoofScan.AIR) return 10000;
        return c.dig() * 2 + (c.land() == RoofScan.WATER ? 10 : 0);
    }

    private RoofScan.Column column(int x, int z) {
        BlockPos.Mutable pos = new BlockPos.Mutable();
        // With digging off, nothing counts as a roof and it lands on the highest block
        return RoofScan.scan(y -> kind(pos.set(x, y, z)), mc.world.getTopY(Heightmap.Type.MOTION_BLOCKING, x, z), mc.world.getBottomY(),
            digRoof.get() ? roofMinY.get() : Integer.MAX_VALUE, roofThickness.get());
    }

    private int kind(BlockPos pos) {
        BlockState s = mc.world.getBlockState(pos);
        if (!s.getCollisionShape(mc.world, pos).isEmpty()) return canDig(pos) ? RoofScan.SOLID : RoofScan.UNBREAKABLE;
        if (s.getFluidState().isIn(FluidTags.LAVA)) return RoofScan.LAVA;
        return s.getFluidState().isEmpty() ? RoofScan.AIR : RoofScan.WATER;
    }

    /** Straight down onto the tree, through the roof if there is one, slower towards whatever is next below. */
    private void descend() {
        Known tree = route.peek();
        if (tree == null) { go(State.Finish); return; }

        boolean down = mc.player.isOnGround() || mc.player.isTouchingWater();
        // On the roof, or held up just above it
        BlockPos below = inTheWay(false, down ? 0.6 : ticks - checkTick > 20 ? 1.6 : 0.2);
        if (below != null && throughRoof && below.getY() >= roofMinY.get() && below.getY() > groundY + 1) {
            if (!canDig(below)) { skip(tree, "couldn't break the roof"); return; }
            if (mc.player.isGliding()) {
                takeOverElytraFly();
                keys(false, false, false);
            } else release();
            mine(below);
            checkY = mc.player.getY();
            checkTick = Math.max(checkTick, ticks - 21);
            return;
        }
        if (down) {
            release();
            arrive();
            return;
        }
        if (!mc.player.isGliding()) {
            if (mc.player.getVelocity().y < 0 && ticks - openSentTick > 10) openElytra();
            return;
        }

        ElytraFly ef = takeOverElytraFly();
        double above = mc.player.getY() - groundY, dist = distance(landX, landZ);
        // Can't take off from water, so stay just above it
        if (overWater && above < 1.5) {
            arrive();
            return;
        }
        steer(ef, landX, landZ, dist);
        // ElytraFly goes down half of vertical-speed a tick
        ef.verticalSpeed.set(Math.min(efPrevVertical, Math.max(0.3, spaceBelow() / 4)));
        // Line up with the hole before going down
        boolean lined = dist < 0.7;
        keys(dist > 0.2, false, lined);

        if (!lined && moved() || Math.abs(mc.player.getY() - checkY) > 0.5) resetProgress();
        else if (ticks - checkTick > 100) {
            if (above < 8) arrive(); // standing on something odd, or held up just above it
            else skip(tree, "couldn't get down to it");
        }
    }

    private void arrive() {
        holdY = mc.player.getY();
        go(State.AtTree);
    }

    /** Free blocks under us, up to 40. */
    private double spaceBelow() {
        BlockPos feet = mc.player.getBlockPos();
        int i = 1;
        while (i < 40 && kind(feet.down(i)) == RoofScan.AIR) i++;
        return mc.player.getY() - (feet.getY() - i + 1);
    }

    // ---------------------------------------------------------------- Digging

    /** The closest solid block right above our head or below our feet, or null. */
    private BlockPos inTheWay(boolean up, double reach) {
        Box box = mc.player.getBoundingBox();
        int from = MathHelper.floor(up ? box.maxY + 0.001 : box.minY - 0.001);
        int to = MathHelper.floor(up ? box.maxY + reach : box.minY - reach);
        BlockPos best = null;
        for (int y = from; up ? y <= to : y >= to; y += up ? 1 : -1) {
            double bestDist = Double.MAX_VALUE;
            for (int x = MathHelper.floor(box.minX + 0.001); x <= MathHelper.floor(box.maxX - 0.001); x++) {
                for (int z = MathHelper.floor(box.minZ + 0.001); z <= MathHelper.floor(box.maxZ - 0.001); z++) {
                    BlockPos pos = new BlockPos(x, y, z);
                    if (mc.world.getBlockState(pos).getCollisionShape(mc.world, pos).isEmpty()) continue;
                    // Finish the block we started, then the closest one
                    double d = pos.equals(mining) ? -1 : distance(x + 0.5, z + 0.5);
                    if (d < bestDist) { bestDist = d; best = pos; }
                }
            }
            if (best != null) return best;
        }
        return null;
    }

    /** Not bedrock, not a chest or shulker, and not one that already refused to break. */
    private boolean canDig(BlockPos pos) {
        return BlockUtils.canBreak(pos) && !mc.world.getBlockState(pos).hasBlockEntity() && !stuckBlocks.contains(pos);
    }

    private void mine(BlockPos pos) {
        BlockState block = mc.world.getBlockState(pos);
        if (!holdBestTool(block)) return; // moving it into the hotbar

        if (!pos.equals(mining)) {
            float perTick = block.calcBlockBreakingDelta(mc.player, mc.world, pos);
            double need = perTick <= 0 ? Double.MAX_VALUE : 1 / perTick;
            // Coming back up it breaks in the air, which is 5 times slower. Don't go down if we couldn't get out again.
            if (need * (mc.player.isOnGround() ? 5 : 1) > 2400) {
                error("Breaking the roof (%s) would take minutes. Get a diamond or netherite pickaxe, then turn this on again.", block.getBlock().getName().getString());
                stopSafely();
                return;
            }
            mining = pos;
            mineEnd = ticks + (int) (need * 2) + 200;
        } else if (ticks > mineEnd) {
            warning("The block at %s %s %s won't break.", pos.getX(), pos.getY(), pos.getZ());
            stuckBlocks.add(pos);
            mining = null;
            return;
        }
        Rotations.rotate(Rotations.getYaw(pos), Rotations.getPitch(pos));
        BlockUtils.breakBlock(pos, true);
    }

    /** Selects the fastest tool. False while it is being moved to the hotbar. */
    private boolean holdBestTool(BlockState block) {
        if (ticks < nextSwapTick) return false;
        int selected = mc.player.getInventory().getSelectedSlot(), best = selected;
        double bestSpeed = BlockUtils.getBreakDelta(selected, block);
        for (int slot = 0; slot < 36; slot++) {
            ItemStack stack = mc.player.getInventory().getStack(slot);
            if (stack.isEmpty() || stack.isDamageable() && durability(stack) <= 10) continue;
            double speed = BlockUtils.getBreakDelta(slot, block);
            if (speed > bestSpeed * 1.01) { bestSpeed = speed; best = slot; }
        }
        if (best == selected) return true;
        mining = null; // a new tool means a new time
        nextSwapTick = ticks + 5;
        if (best < 9) InvUtils.swap(best, false);
        else InvUtils.move().from(best).toHotbar(selected);
        return false;
    }

    // ---------------------------------------------------------------- At the tree

    private void stay() {
        Known tree = route.peek();
        if (tree == null) { go(State.Finish); return; }
        if (stayPut()) atTree(tree, ticks - stateTick);
    }

    protected final void skip(Known tree, String why) {
        warning("Skipping tree %s: %s.", tree.number(), why);
        skipped.add(tree.number());
        next();
    }

    /** Remembers the tree as finished and moves on. */
    protected final void treeDone(Known tree) {
        finishedTrees++;
        Set<Integer> finished = doneNumbers();
        finished.add(tree.number());
        StringBuilder text = new StringBuilder();
        for (int n : finished) text.append(text.isEmpty() ? "" : " ").append(n);
        done.set(text.toString());
        next();
    }

    /** Walks the last few blocks if we came down beside the tree. True while walking. Only tried once per tree, in case we fall off something. */
    protected final boolean walkToTree(Known tree, int ticksHere) {
        double x = tree.x() + 0.5, z = tree.z() + 0.5;
        if (walkedTo == tree.number()) return false;
        if (ticksHere > 100 || distance(x, z) < 0.8 || !land.get()) {
            walkedTo = tree.number();
            return false;
        }
        if (mc.player.isGliding() || mc.player.isTouchingWater()) return false;
        mc.player.setYaw((float) Math.toDegrees(Math.atan2(z - mc.player.getZ(), x - mc.player.getX())) - 90f);
        if (mc.player.isOnGround()) holdY = mc.player.getY();
        keys(true, mc.player.horizontalCollision && mc.player.isOnGround(), false);
        return true;
    }

    protected final int treesLeft() { return route.size(); }

    private void next() {
        mining = null;
        route.poll();
        go(State.Fly);
        if (route.peek() != null) info("Next is tree %s, %s left.", route.peek().number(), route.size());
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
        if (route.peek() != null) walkedTo = route.peek().number(); // fell off, don't walk there again
        go(State.Fly);
        return false;
    }

    private Set<Integer> doneNumbers() {
        Set<Integer> out = new TreeSet<>();
        for (String s : done.get().split("\\D+")) if (!s.isEmpty() && s.length() < 9) out.add(Integer.parseInt(s));
        return out;
    }

    // ---------------------------------------------------------------- Ending

    protected final void stopSafely() {
        route.clear();
        go(State.Finish);
    }

    /** Comes down where we are, then prints the result and turns off. */
    private void finish() {
        if (mc.player.isOnGround() || mc.player.isTouchingWater()) {
            release();
            printResult(finishedTrees);
            if (!skipped.isEmpty()) warning("Skipped trees: %s. Turn the module on again to retry them.", skipped);
            toggle();
            return;
        }
        if (!mc.player.isGliding()) {
            if (mc.player.getVelocity().y < 0 && ticks - openSentTick > 10) openElytra();
            return;
        }
        ElytraFly ef = takeOverElytraFly();
        ef.verticalSpeed.set(Math.min(efPrevVertical, Math.max(0.3, spaceBelow() / 4)));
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
        // A roof close above our head leaves no room to jump
        if (digRoof.get() && mc.player.isOnGround()) {
            BlockPos above = inTheWay(true, 1.5);
            if (above != null && above.getY() >= roofMinY.get() && canDig(above)) {
                mine(above);
                takeoffTicks = 0;
                return;
            }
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

    private double distance(double x, double z) {
        return Math.hypot(x - mc.player.getX(), z - mc.player.getZ());
    }

    /** Looks at the target and slows down close to it, so it doesn't shoot past. */
    private void steer(ElytraFly ef, double x, double z, double dist) {
        double dx = x - mc.player.getX(), dz = z - mc.player.getZ();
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
        return tree == null ? null : "tree " + tree.number() + ", " + route.size() + " left";
    }
}
