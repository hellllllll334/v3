package com.sky.builder.modules;

import com.sky.builder.LitematicaBridge;
import com.sky.builder.Schematic;
import com.sky.builder.SkyBuilderAddon;
import it.unimi.dsi.fastutil.longs.Long2IntOpenHashMap;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.pathing.PathManagers;
import meteordevelopment.meteorclient.settings.*;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.utils.Utils;
import meteordevelopment.meteorclient.utils.player.FindItemResult;
import meteordevelopment.meteorclient.utils.player.InvUtils;
import meteordevelopment.meteorclient.utils.player.Rotations;
import meteordevelopment.meteorclient.utils.world.BlockUtils;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.block.*;
import net.minecraft.block.enums.SlabType;
import net.minecraft.entity.Entity;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.entity.ItemEntity;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.network.packet.c2s.play.ClientCommandC2SPacket;
import net.minecraft.registry.Registries;
import net.minecraft.screen.GenericContainerScreenHandler;
import net.minecraft.screen.ScreenHandler;
import net.minecraft.screen.ShulkerBoxScreenHandler;
import net.minecraft.state.property.Properties;
import net.minecraft.util.BlockMirror;
import net.minecraft.util.BlockRotation;
import net.minecraft.util.Hand;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.MathHelper;
import net.minecraft.util.math.Vec3d;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

/**
 * Litematica-style printer that refills from shulker boxes stored in a chest.
 *
 * Built to be lag free:
 *  - the schematic is loaded on a background thread
 *  - the initial world scan is spread over ticks (capped checks per tick)
 *  - each tick only looks at blocks within reach (hash lookup, no full scans)
 *  - placements and inventory clicks per tick are capped
 *  - blocks that were just placed are not re-sent while the server confirms them
 */
public class SkyBuilder extends Module {
    private enum State { LOADING, SCANNING, BUILDING, GOTO_CHEST, OPEN_CHEST, PLACE_BOX, OPEN_BOX, LOOT_BOX, BREAK_BOX, COLLECT, RETURN_CHEST, DEPOSIT, DONE, STUCK }
    public enum Travel { Walk, Elytra }
    private enum Flight { NONE, TAKEOFF, CRUISE, LAND }

    private final SettingGroup sgGeneral = settings.getDefaultGroup();
    private final SettingGroup sgPlace = settings.createGroup("Placing");
    private final SettingGroup sgTravel = settings.createGroup("Travel");
    private final SettingGroup sgRefill = settings.createGroup("Refill");

    // General
    private final Setting<Boolean> useLitematica = sgGeneral.add(new BoolSetting.Builder()
        .name("use-litematica-placement")
        .description("Build the placement already loaded in Litematica (the selected one, or the first enabled one), with its origin, rotation and mirror. Falls back to the settings below if Litematica has none.")
        .defaultValue(true)
        .build());

    private final Setting<String> file = sgGeneral.add(new StringSetting.Builder()
        .name("schematic")
        .description("File in .minecraft/schematics: .litematic, .schem, .schm or .nbt (extension optional). Used when no Litematica placement is loaded.")
        .defaultValue("christmas.litematic")
        .build());

    private final Setting<Boolean> originAtPlayer = sgGeneral.add(new BoolSetting.Builder()
        .name("origin-at-player")
        .description("Build with the schematic origin where you are standing when you turn it on.")
        .defaultValue(false)
        .build());

    private final Setting<BlockPos> origin = sgGeneral.add(new BlockPosSetting.Builder()
        .name("origin")
        .description("World position of the schematic origin (same as Litematica's placement origin).")
        .defaultValue(BlockPos.ORIGIN)
        .visible(() -> !originAtPlayer.get())
        .build());

    private final Setting<Boolean> strict = sgGeneral.add(new BoolSetting.Builder()
        .name("strict-states")
        .description("Only count a block as done if its rotation and state match exactly.")
        .defaultValue(false)
        .build());

    private final Setting<Integer> scanPerTick = sgGeneral.add(new IntSetting.Builder()
        .name("scan-per-tick")
        .description("Blocks checked per tick in the start-up scan that finds what's already built.")
        .defaultValue(4096).range(256, 32768).sliderRange(256, 16384)
        .build());

    // Placing
    private final Setting<Double> range = sgPlace.add(new DoubleSetting.Builder()
        .name("range")
        .description("Place reach.")
        .defaultValue(4.5).range(1, 6).sliderRange(1, 6)
        .build());

    private final Setting<Integer> placesPerTick = sgPlace.add(new IntSetting.Builder()
        .name("blocks-per-tick")
        .description("Max blocks placed each tick when rotate is off. Lower = safer on 6b6t.")
        .defaultValue(2).range(1, 8).sliderRange(1, 8)
        .build());

    private final Setting<Boolean> rotate = sgPlace.add(new BoolSetting.Builder()
        .name("rotate")
        .description("Look at blocks when placing (1 block per tick). Facing blocks always rotate.")
        .defaultValue(true)
        .build());

    private final Setting<Boolean> airPlace = sgPlace.add(new BoolSetting.Builder()
        .name("air-place")
        .description("Place blocks with nothing next to them. Usually doesn't work on 6b6t.")
        .defaultValue(false)
        .build());

    private final Setting<Integer> hotbarSlot = sgPlace.add(new IntSetting.Builder()
        .name("hotbar-slot")
        .description("Hotbar slot used for blocks pulled from the inventory.")
        .defaultValue(9).range(1, 9).sliderRange(1, 9)
        .build());

    // Travel
    private final Setting<Boolean> walk = sgTravel.add(new BoolSetting.Builder()
        .name("auto-travel")
        .description("Move to the next part of the build / the supply chest by itself.")
        .defaultValue(true)
        .build());

    private final Setting<Travel> travel = sgTravel.add(new EnumSetting.Builder<Travel>()
        .name("travel-mode")
        .description("Walk = Baritone only. Elytra = fly long trips (needs an elytra on and rockets), walk short ones.")
        .defaultValue(Travel.Elytra)
        .build());

    private final Setting<Integer> elytraMinDistance = sgTravel.add(new IntSetting.Builder()
        .name("elytra-min-distance")
        .description("Only fly when the trip is at least this many blocks (horizontal). Shorter trips are walked.")
        .defaultValue(40).range(10, 500).sliderRange(10, 200)
        .visible(() -> travel.get() == Travel.Elytra)
        .build());

    private final Setting<Integer> cruiseHeight = sgTravel.add(new IntSetting.Builder()
        .name("cruise-height")
        .description("How far above the start/target to fly, so it clears the build and terrain.")
        .defaultValue(15).range(3, 80).sliderRange(3, 60)
        .visible(() -> travel.get() == Travel.Elytra)
        .build());

    private final Setting<Integer> rocketDelay = sgTravel.add(new IntSetting.Builder()
        .name("rocket-delay")
        .description("Minimum ticks between rockets.")
        .defaultValue(30).range(10, 200).sliderRange(10, 100)
        .visible(() -> travel.get() == Travel.Elytra)
        .build());

    private final Setting<Integer> minDurability = sgTravel.add(new IntSetting.Builder()
        .name("min-elytra-durability")
        .description("Don't take off with less durability than this (walks instead).")
        .defaultValue(20).range(1, 200).sliderRange(1, 100)
        .visible(() -> travel.get() == Travel.Elytra)
        .build());

    private final Setting<Boolean> autoMend = sgTravel.add(new BoolSetting.Builder()
        .name("auto-mend")
        .description("When the elytra gets low, stop and throw XP bottles at your feet to mend it (needs Mending).")
        .defaultValue(true)
        .visible(() -> travel.get() == Travel.Elytra)
        .build());

    private final Setting<Integer> mendBelow = sgTravel.add(new IntSetting.Builder()
        .name("mend-below")
        .description("Start mending when elytra durability drops below this.")
        .defaultValue(150).range(10, 431).sliderRange(10, 431)
        .visible(() -> travel.get() == Travel.Elytra && autoMend.get())
        .build());

    // Refill
    private final Setting<BlockPos> chest = sgRefill.add(new BlockPosSetting.Builder()
        .name("supply-chest")
        .description("Chest holding the shulker boxes.")
        .defaultValue(BlockPos.ORIGIN)
        .build());

    private final Setting<Integer> keepFree = sgRefill.add(new IntSetting.Builder()
        .name("keep-free-slots")
        .description("Inventory slots to leave empty when unpacking.")
        .defaultValue(2).range(1, 10).sliderRange(1, 10)
        .build());

    private final Setting<Integer> clicksPerTick = sgRefill.add(new IntSetting.Builder()
        .name("clicks-per-tick")
        .description("Inventory clicks per tick when moving items. Lower = less chance of being kicked.")
        .defaultValue(3).range(1, 10).sliderRange(1, 10)
        .build());

    private final Setting<Integer> rocketReserve = sgRefill.add(new IntSetting.Builder()
        .name("rocket-reserve")
        .description("On each refill, also top up firework rockets to this many (elytra mode).")
        .defaultValue(64).range(0, 576).sliderRange(0, 192)
        .visible(() -> travel.get() == Travel.Elytra)
        .build());

    private final Setting<Integer> xpReserve = sgRefill.add(new IntSetting.Builder()
        .name("xp-reserve")
        .description("On each refill, also top up XP bottles to this many (auto-mend).")
        .defaultValue(64).range(0, 576).sliderRange(0, 192)
        .visible(() -> travel.get() == Travel.Elytra && autoMend.get())
        .build());

    // ---------------- runtime ----------------
    private State state = State.LOADING;
    private Schematic schem;
    private BlockPos base;
    private final Long2IntOpenHashMap index = new Long2IntOpenHashMap();
    private boolean[] done;
    private int[] retryAt;       // tick before which a block isn't re-sent
    private int cursor, placed, ticks, stateTicks, cursorStuck, pass, scanIdx;
    private Item missing;
    private int failedRefills;
    private boolean movedThisTick;

    private final Map<Item, Integer> needed = new HashMap<>();
    private BlockPos boxPos;
    private boolean pathing;
    private BlockPos goal;
    private final BlockPos.Mutable mpos = new BlockPos.Mutable();

    // elytra
    private Flight flight = Flight.NONE;
    private BlockPos flyTarget;
    private int flyTicks, rocketCd, cruiseY, elytraBlockedUntil;
    private boolean warnedNoRockets, mending;

    public SkyBuilder() {
        super(SkyBuilderAddon.CATEGORY, "sky-builder", "Prints Litematica schematics and refills from shulkers in a chest.");
    }

    @Override
    public void onActivate() {
        reset();
        if (mc.player == null || mc.world == null) {
            error("Join a world first.");
            toggle();
            return;
        }

        Path path = null;
        BlockMirror mirror = BlockMirror.NONE;
        BlockRotation rotation = BlockRotation.NONE;

        if (useLitematica.get() && LitematicaBridge.isInstalled()) {
            try {
                LitematicaBridge.Placement p = LitematicaBridge.current();
                if (p != null && Files.exists(p.file())) {
                    path = p.file();
                    base = p.origin();
                    mirror = p.mirror();
                    rotation = p.rotation();
                    info("Using Litematica placement '%s' at %s (rotation %s, mirror %s).",
                        p.name(), base.toShortString(), rotation, mirror);
                } else {
                    warning("No saved Litematica placement is loaded, using the schematic setting instead.");
                }
            } catch (Throwable t) {
                warning("Couldn't read Litematica's placement (%s), using the schematic setting instead.", t.getClass().getSimpleName());
            }
        }

        if (path == null) {
            Path dir = mc.runDirectory.toPath().resolve("schematics");
            path = dir.resolve(file.get());
            // Allow "christmas" without an extension: try .litematic, .schem, .schm, .nbt
            if (!Files.exists(path)) {
                for (String ext : Schematic.EXTENSIONS) {
                    Path p = dir.resolve(file.get() + ext);
                    if (Files.exists(p)) { path = p; break; }
                }
            }
            if (!Files.exists(path)) {
                error("Schematic not found: %s", path);
                toggle();
                return;
            }
            base = originAtPlayer.get() ? mc.player.getBlockPos() : origin.get();
        }

        info("Loading %s...", path.getFileName());
        final Path fPath = path;
        final BlockMirror fMirror = mirror;
        final BlockRotation fRotation = rotation;
        CompletableFuture.supplyAsync(() -> {
            try { return Schematic.load(fPath, fMirror, fRotation); }
            catch (Exception e) { throw new RuntimeException(e); }
        }).whenComplete((s, err) -> mc.execute(() -> {
            if (!isActive()) return;
            if (err != null) {
                Throwable cause = err.getCause() != null ? err.getCause() : err;
                error("Couldn't read schematic: %s", cause.getMessage());
                toggle();
                return;
            }
            setup(s);
        }));
    }

    @Override
    public void onDeactivate() {
        stopPath();
        flight = Flight.NONE; // vanilla gliding takes over, the player keeps control
        schem = null;
        index.clear();
    }

    private void reset() {
        state = State.LOADING;
        schem = null;
        index.clear();
        cursor = placed = ticks = stateTicks = cursorStuck = pass = failedRefills = scanIdx = 0;
        missing = null;
        boxPos = null;
        pathing = false;
        goal = null;
        flight = Flight.NONE;
        flyTarget = null;
        elytraBlockedUntil = 0;
        warnedNoRockets = mending = false;
    }

    private void setup(Schematic s) {
        schem = s;
        done = new boolean[s.size];
        retryAt = new int[s.size];
        index.defaultReturnValue(-1);
        index.ensureCapacity(s.size);
        for (int i = 0; i < s.size; i++) {
            index.put(BlockPos.asLong(base.getX() + s.x[i], base.getY() + s.y[i], base.getZ() + s.z[i]), i);
        }
        info("Loaded %s: %d blocks at %s. Scanning what's already built...", s.name, s.size, base.toShortString());
        setState(State.SCANNING);
    }

    @Override
    public String getInfoString() {
        if (schem == null) return state.name().toLowerCase();
        String s = placed + "/" + schem.size + " " + state.name().toLowerCase();
        return flight != Flight.NONE ? s + " (flying)" : s;
    }

    private void setState(State s) {
        state = s;
        stateTicks = 0;
    }

    // ====================================================================
    @EventHandler
    private void onTick(TickEvent.Pre event) {
        if (mc.player == null || mc.world == null || schem == null) return;
        ticks++;
        movedThisTick = false;

        // While flying, the elytra controller has full control
        if (tickElytra()) return;

        stateTicks++;

        switch (state) {
            case SCANNING -> tickScan();
            case BUILDING -> tickBuild();
            case GOTO_CHEST, RETURN_CHEST -> tickGotoChest();
            case OPEN_CHEST -> tickOpenChest();
            case PLACE_BOX -> tickPlaceBox();
            case OPEN_BOX -> tickOpenBox();
            case LOOT_BOX -> tickLootBox();
            case BREAK_BOX -> tickBreakBox();
            case COLLECT -> tickCollect();
            case DEPOSIT -> tickDeposit();
            default -> {}
        }

        // Safety: never hang in a refill step forever (but don't cut off a long walk)
        boolean refillStep = state != State.BUILDING && state != State.SCANNING && state != State.DONE
            && state != State.STUCK && state != State.LOADING;
        if (refillStep && stateTicks > 400 && !isTravelling()) {
            warning("Refill step %s timed out, going back to building.", state);
            if (mc.currentScreen != null) mc.player.closeHandledScreen();
            stopPath();
            setState(State.BUILDING);
        }
    }

    // ============================ SCANNING ===============================
    // Finds blocks that are already built, spread over ticks so it never lags
    private void tickScan() {
        int budget = scanPerTick.get();
        while (scanIdx < schem.size && budget-- > 0) {
            int i = scanIdx++;
            mpos.set(base.getX() + schem.x[i], base.getY() + schem.y[i], base.getZ() + schem.z[i]);
            if (!mc.world.isChunkLoaded(mpos.getX() >> 4, mpos.getZ() >> 4)) continue;
            if (matches(mc.world.getBlockState(mpos), schem.state[i])) markDone(i);
        }
        if (scanIdx >= schem.size) {
            info("Scan done: %d/%d blocks already built.", placed, schem.size);
            setState(State.BUILDING);
        }
    }

    // ============================ BUILDING ===============================
    private void tickBuild() {
        if (mc.currentScreen != null) return;
        missing = null;

        if (tickMend()) return;

        Vec3d eye = mc.player.getEyePos();
        double r = range.get();
        int ri = (int) Math.ceil(r);
        int bx = mc.player.getBlockX(), by = (int) Math.floor(eye.y), bz = mc.player.getBlockZ();
        int budget = rotate.get() ? 1 : placesPerTick.get();
        boolean placedAny = false;

        // Only blocks within reach: (2r+1)^3 hash lookups, cheap every tick
        for (int dy = -ri; dy <= ri && budget > 0; dy++) {
            for (int dx = -ri; dx <= ri && budget > 0; dx++) {
                for (int dz = -ri; dz <= ri && budget > 0; dz++) {
                    int i = index.get(BlockPos.asLong(bx + dx, by + dy, bz + dz));
                    if (i < 0 || done[i] || retryAt[i] > ticks) continue;
                    mpos.set(bx + dx, by + dy, bz + dz);
                    if (eye.squaredDistanceTo(mpos.getX() + 0.5, mpos.getY() + 0.5, mpos.getZ() + 0.5) > r * r) continue;

                    BlockState ws = mc.world.getBlockState(mpos);
                    if (matches(ws, schem.state[i])) { markDone(i); continue; }
                    if (tryPlace(i, mpos.toImmutable(), ws)) {
                        retryAt[i] = ticks + 6;
                        budget--;
                        placedAny = true;
                    }
                }
            }
        }

        boolean ready = advanceCursor();
        if (cursor >= schem.size) {
            if (finishPass()) return;
            ready = advanceCursor(); // new pass starts at 0, skip finished blocks again
            if (cursor >= schem.size) return;
        }

        if (placedAny) { cursorStuck = 0; return; }
        // Cursor hasn't reached an unfinished, loaded block yet (check cap hit / chunk not loaded)
        if (!ready) return;

        // Nothing to place around us: deal with the next unfinished block
        int c = cursor;
        Item item = schem.item[c];
        if (InvUtils.find(item).count() <= 0) {
            missing = item;
            startRefill();
            return;
        }

        BlockPos target = worldPos(c);
        double d = eye.squaredDistanceTo(Vec3d.ofCenter(target));
        if (d > (r - 0.5) * (r - 0.5)) {
            if (walk.get()) pathTo(target);
            return;
        }
        stopPath();

        // In reach but can't be placed (no support / entity in the way)
        if (++cursorStuck > 40) {
            retryAt[c] = Integer.MAX_VALUE; // skip until next pass
            cursorStuck = 0;
        }
    }

    private boolean finishPass() {
        int left = 0;
        for (int i = 0; i < schem.size; i++) if (!done[i]) left++;
        if (left == 0) {
            info("Build finished! %d blocks.", schem.size);
            setState(State.DONE);
            stopPath();
            toggle();
            return true;
        }
        if (++pass > 3) {
            warning("%d blocks couldn't be placed (nothing to place against or blocked).", left);
            setState(State.STUCK);
            stopPath();
            return true;
        }
        // Retry skipped blocks
        for (int i = 0; i < schem.size; i++) if (retryAt[i] == Integer.MAX_VALUE) retryAt[i] = 0;
        cursor = 0;
        return false;
    }

    /** Returns true when the cursor is on an unfinished block in a loaded chunk. */
    private boolean advanceCursor() {
        // Checks a few blocks per tick so huge builds stay smooth
        int checks = 0;
        while (cursor < schem.size && checks++ < 64) {
            if (done[cursor] || retryAt[cursor] == Integer.MAX_VALUE) { cursor++; continue; }
            BlockPos p = worldPos(cursor);
            if (!mc.world.isChunkLoaded(p.getX() >> 4, p.getZ() >> 4)) {
                // Unloaded: travel towards it so it loads, but don't treat it as missing
                if (walk.get()) pathTo(p);
                return false;
            }
            if (matches(mc.world.getBlockState(p), schem.state[cursor])) { markDone(cursor); cursor++; continue; }
            return true;
        }
        return false;
    }

    private void markDone(int i) {
        if (!done[i]) { done[i] = true; placed++; }
    }

    private BlockPos worldPos(int i) {
        return new BlockPos(base.getX() + schem.x[i], base.getY() + schem.y[i], base.getZ() + schem.z[i]);
    }

    private boolean matches(BlockState world, BlockState target) {
        if (strict.get()) return world == target;
        if (world.getBlock() != target.getBlock()) return false;
        if (target.getBlock() instanceof SlabBlock) return world.get(SlabBlock.TYPE) == target.get(SlabBlock.TYPE);
        return true;
    }

    private boolean tryPlace(int i, BlockPos pos, BlockState world) {
        BlockState target = schem.state[i];
        Item item = schem.item[i];

        FindItemResult hot = InvUtils.findInHotbar(item);
        if (!hot.found()) {
            FindItemResult inv = InvUtils.find(item);
            // At most one inventory move per tick (they all target the same hotbar slot)
            if (inv.found()) {
                if (!movedThisTick) {
                    InvUtils.move().from(inv.slot()).toHotbar(hotbarSlot.get() - 1);
                    movedThisTick = true;
                }
            } else missing = item;
            return false;
        }

        // Second half of a double slab: click the existing slab
        if (Schematic.isDoubleSlab(target) && world.getBlock() == target.getBlock()) {
            boolean bottom = world.get(SlabBlock.TYPE) == SlabType.BOTTOM;
            Direction side = bottom ? Direction.UP : Direction.DOWN;
            Vec3d hit = Vec3d.ofCenter(pos).add(0, bottom ? 0.5 : -0.5, 0);
            InvUtils.swap(hot.slot(), false);
            BlockUtils.interact(new BlockHitResult(hit, side, pos, false), Hand.MAIN_HAND, true);
            return true;
        }

        if (!world.isReplaceable()) return false; // wrong block in the way, leave it
        if (!airPlace.get() && BlockUtils.getPlaceSide(pos) == null) return false;

        if (target.contains(Properties.HORIZONTAL_FACING)) {
            double yaw = yawFor(target);
            Rotations.rotate(yaw, 0, 60, () -> BlockUtils.place(pos, hot, false, 0, true, true, false));
            return true;
        }
        return BlockUtils.place(pos, hot, rotate.get(), 50, true, true, false);
    }

    // Look direction that makes the block face the right way (best effort)
    private double yawFor(BlockState st) {
        Direction f = st.get(Properties.HORIZONTAL_FACING);
        Block b = st.getBlock();
        boolean sameAsPlayer = b instanceof StairsBlock || b instanceof DoorBlock
            || b instanceof FenceGateBlock || b instanceof BedBlock;
        Direction look = sameAsPlayer ? f : f.getOpposite();
        return switch (look) {
            case SOUTH -> 0;
            case WEST -> 90;
            case NORTH -> 180;
            default -> -90; // EAST
        };
    }

    // ============================ TRAVEL =================================
    private boolean isTravelling() {
        return flight != Flight.NONE || (pathing && PathManagers.get().isPathing());
    }

    private void pathTo(BlockPos pos) {
        // Already flying: retarget if the destination moved a lot
        if (flight != Flight.NONE) {
            if (flight != Flight.LAND && horizontalDist(pos) > 8 && !pos.equals(flyTarget)) flyTarget = pos;
            return;
        }

        if (canFly() && horizontalDist(pos) >= elytraMinDistance.get()) {
            stopBaritone();
            startFlight(pos);
            return;
        }

        if (pathing && PathManagers.get().isPathing() && pos.equals(goal)) return;
        if ("none".equals(PathManagers.get().getName())) {
            if (stateTicks % 200 == 1) warning("Install Baritone so the builder can walk, or move closer yourself.");
            return;
        }
        PathManagers.get().moveTo(pos, false);
        pathing = true;
        goal = pos;
    }

    private void stopBaritone() {
        if (pathing) PathManagers.get().stop();
        pathing = false;
        goal = null;
    }

    private void stopPath() {
        stopBaritone();
        // Never cut the elytra mid-air: land where we are instead
        if (flight == Flight.TAKEOFF || flight == Flight.CRUISE) {
            flyTarget = mc.player.getBlockPos();
            flight = Flight.LAND;
        }
    }

    private double horizontalDist(BlockPos pos) {
        double dx = pos.getX() + 0.5 - mc.player.getX(), dz = pos.getZ() + 0.5 - mc.player.getZ();
        return Math.sqrt(dx * dx + dz * dz);
    }

    // ============================ ELYTRA =================================
    private ItemStack chestStack() {
        return mc.player.getEquippedStack(EquipmentSlot.CHEST);
    }

    private boolean wearingElytra() {
        return chestStack().getItem() == Items.ELYTRA;
    }

    private int elytraDurability() {
        ItemStack s = chestStack();
        return s.getMaxDamage() - s.getDamage();
    }

    private boolean canFly() {
        if (travel.get() != Travel.Elytra || !walk.get()) return false;
        if (ticks < elytraBlockedUntil) return false;
        if (!wearingElytra()) {
            if (stateTicks % 400 == 1) warning("Travel mode is Elytra but you aren't wearing one, walking instead.");
            return false;
        }
        if (elytraDurability() <= minDurability.get()) {
            if (stateTicks % 400 == 1) warning("Elytra durability too low to fly, walking instead.");
            return false;
        }
        if (mc.player.isTouchingWater() || mc.player.isInLava()) return false;
        return true;
    }

    private void startFlight(BlockPos target) {
        flyTarget = target;
        flight = Flight.TAKEOFF;
        flyTicks = 0;
        rocketCd = 0;
        cruiseY = Math.max(target.getY(), (int) mc.player.getY()) + cruiseHeight.get();
        // Keep cruising above the build so we don't fly into it
        if (schem != null) cruiseY = Math.max(cruiseY, base.getY() + maxSchematicY() + 4);
    }

    private int maxSchematicYCache = Integer.MIN_VALUE;

    private int maxSchematicY() {
        if (maxSchematicYCache == Integer.MIN_VALUE) {
            int m = 0;
            for (int i = 0; i < schem.size; i++) m = Math.max(m, schem.y[i]);
            maxSchematicYCache = m;
        }
        return maxSchematicYCache;
    }

    /** Runs the flight. Returns true while it has control of the player. */
    private boolean tickElytra() {
        if (flight == Flight.NONE) return false;
        flyTicks++;
        if (rocketCd > 0) rocketCd--;

        if (mc.currentScreen != null) mc.player.closeHandledScreen();

        boolean gliding = mc.player.isGliding();

        if (flight == Flight.TAKEOFF) {
            if (!wearingElytra()) { flight = Flight.NONE; return false; }
            if (gliding) {
                fireRocket();
                flight = Flight.CRUISE;
                return true;
            }
            if (mc.player.isOnGround()) {
                if (flyTicks % 10 == 1) mc.player.jump();
            } else if (mc.player.getVelocity().y < 0 && flyTicks % 3 == 0) {
                mc.getNetworkHandler().sendPacket(new ClientCommandC2SPacket(mc.player, ClientCommandC2SPacket.Mode.START_FALL_FLYING));
            }
            if (flyTicks > 100) {
                warning("Elytra takeoff failed, walking for a while.");
                endFlight(true);
                return false;
            }
            return true;
        }

        // CRUISE / LAND
        if (!gliding) {
            if (mc.player.isOnGround() || mc.player.isTouchingWater() || mc.player.isInLava()) {
                endFlight(false);
                return false;
            }
            // Falling without gliding (e.g. server reset it): redeploy
            if (flyTicks % 5 == 0 && wearingElytra()) {
                mc.getNetworkHandler().sendPacket(new ClientCommandC2SPacket(mc.player, ClientCommandC2SPacket.Mode.START_FALL_FLYING));
            }
            return true;
        }

        double dx = flyTarget.getX() + 0.5 - mc.player.getX();
        double dz = flyTarget.getZ() + 0.5 - mc.player.getZ();
        double horiz = Math.sqrt(dx * dx + dz * dz);
        double height = mc.player.getY() - flyTarget.getY();
        float yaw = (float) (MathHelper.atan2(dz, dx) * 180 / Math.PI) - 90f;

        if (flight == Flight.CRUISE) {
            // Start descending once the target is within a comfortable glide
            if (horiz < Math.max(8, height * 1.2) || elytraDurability() <= 5 || flyTicks > 20 * 180) {
                flight = Flight.LAND;
            } else {
                double y = mc.player.getY();
                float pitch;
                if (y < cruiseY - 2) pitch = -30f;      // climb
                else if (y > cruiseY + 4) pitch = 15f;  // drop back down
                else pitch = 0f;

                double speed = mc.player.getVelocity().horizontalLength();
                if ((y < cruiseY - 2 || speed < 0.9) && rocketCd <= 0) fireRocket();

                mc.player.setYaw(yaw);
                mc.player.setPitch(pitch);
                return true;
            }
        }

        // LAND: glide at the target, steep enough to reach it, no rockets
        float pitch = (float) Math.toDegrees(Math.atan2(Math.max(height, 0), Math.max(horiz, 0.1)));
        pitch = MathHelper.clamp(pitch, 20f, 60f);
        mc.player.setYaw(yaw);
        mc.player.setPitch(pitch);
        return true;
    }

    private void endFlight(boolean blockElytra) {
        flight = Flight.NONE;
        flyTarget = null;
        if (blockElytra) elytraBlockedUntil = ticks + 20 * 30;
        stateTicks = 0; // the step we were travelling for gets a fresh timeout
    }

    private void fireRocket() {
        FindItemResult hot = InvUtils.findInHotbar(Items.FIREWORK_ROCKET);
        if (!hot.found()) {
            FindItemResult inv = InvUtils.find(Items.FIREWORK_ROCKET);
            if (inv.found() && !movedThisTick) {
                InvUtils.move().from(inv.slot()).toHotbar(hotbarSlot.get() - 1);
                movedThisTick = true;
                rocketCd = 2; // fire once the move has synced
            } else if (!inv.found() && !warnedNoRockets) {
                warning("Out of firework rockets, gliding only.");
                warnedNoRockets = true;
            }
            return;
        }
        if (hot.isOffhand()) {
            mc.interactionManager.interactItem(mc.player, Hand.OFF_HAND);
        } else {
            InvUtils.swap(hot.slot(), true);
            mc.interactionManager.interactItem(mc.player, Hand.MAIN_HAND);
            InvUtils.swapBack();
        }
        rocketCd = rocketDelay.get();
    }

    // Mending: throw XP bottles at our feet while standing still (1 bottle every 3 ticks)
    private boolean tickMend() {
        if (travel.get() != Travel.Elytra || !autoMend.get() || !wearingElytra()) { mending = false; return false; }
        if (!mending && elytraDurability() < mendBelow.get() && mc.player.isOnGround()) {
            if (InvUtils.find(Items.EXPERIENCE_BOTTLE).found()) {
                mending = true;
                stopPath();
                info("Mending elytra with XP bottles...");
            }
        }
        if (!mending) return false;

        if (chestStack().getDamage() <= 0) { mending = false; info("Elytra mended."); return false; }

        FindItemResult xp = InvUtils.findInHotbar(Items.EXPERIENCE_BOTTLE);
        if (!xp.found()) {
            FindItemResult inv = InvUtils.find(Items.EXPERIENCE_BOTTLE);
            if (!inv.found()) { mending = false; return false; }
            if (!movedThisTick) {
                InvUtils.move().from(inv.slot()).toHotbar(hotbarSlot.get() - 1);
                movedThisTick = true;
            }
            return true;
        }
        if (ticks % 3 == 0) {
            Rotations.rotate(mc.player.getYaw(), 90, 70, () -> {
                if (xp.isOffhand()) {
                    mc.interactionManager.interactItem(mc.player, Hand.OFF_HAND);
                } else {
                    InvUtils.swap(xp.slot(), true);
                    mc.interactionManager.interactItem(mc.player, Hand.MAIN_HAND);
                    InvUtils.swapBack();
                }
            });
        }
        return true;
    }

    // ============================ REFILL =================================
    private void startRefill() {
        if (chest.get().equals(BlockPos.ORIGIN)) {
            if (stateTicks % 200 == 1) warning("Out of %s and no supply chest is set.", itemName(missing));
            return;
        }
        // Count what the rest of the build needs (only done on refill, not every tick)
        needed.clear();
        for (int i = cursor; i < schem.size; i++) {
            if (!done[i]) needed.merge(schem.item[i], 1, Integer::sum);
        }
        for (Map.Entry<Item, Integer> e : needed.entrySet()) {
            e.setValue(Math.max(0, e.getValue() - InvUtils.find(e.getKey()).count()));
        }
        // Flight supplies
        if (travel.get() == Travel.Elytra) {
            topUp(Items.FIREWORK_ROCKET, rocketReserve.get());
            if (autoMend.get()) topUp(Items.EXPERIENCE_BOTTLE, xpReserve.get());
        }
        needed.values().removeIf(v -> v <= 0);
        info("Refilling (out of %s)...", itemName(missing));
        stopPath();
        setState(State.GOTO_CHEST);
    }

    private void topUp(Item item, int reserve) {
        int want = reserve - InvUtils.find(item).count();
        if (want > 0) needed.merge(item, want, Integer::sum);
    }

    private boolean nearChest() {
        return mc.player.getEyePos().squaredDistanceTo(Vec3d.ofCenter(chest.get())) < 16;
    }

    private void openBlock(BlockPos pos) {
        BlockUtils.interact(new BlockHitResult(Vec3d.ofCenter(pos), Direction.UP, pos, false), Hand.MAIN_HAND, true);
    }

    private void tickGotoChest() {
        if (!nearChest()) { pathTo(chest.get()); return; }
        stopPath();
        openBlock(chest.get());
        setState(state == State.RETURN_CHEST ? State.DEPOSIT : State.OPEN_CHEST);
    }

    private ScreenHandler chestHandler() {
        ScreenHandler h = mc.player.currentScreenHandler;
        return h instanceof GenericContainerScreenHandler ? h : null;
    }

    private int containerSlots(ScreenHandler h) {
        return ((GenericContainerScreenHandler) h).getRows() * 9;
    }

    private void tickOpenChest() {
        ScreenHandler h = chestHandler();
        if (h == null) { if (stateTicks == 40) openBlock(chest.get()); return; }
        if (stateTicks < 6) return; // let the slots sync

        int clicks = 0;
        int n = containerSlots(h);

        // Put back any shulkers still in our inventory first
        for (int s = n; s < h.slots.size() && clicks < clicksPerTick.get(); s++) {
            if (Utils.isShulker(h.getSlot(s).getStack().getItem())) { InvUtils.shiftClick().slotId(s); clicks++; }
        }
        if (clicks > 0) return;

        // Scan every shulker's contents and pick the best one
        int best = -1, bestScore = 0, boxes = 0;
        ItemStack[] contents = new ItemStack[27];
        for (int s = 0; s < n; s++) {
            ItemStack st = h.getSlot(s).getStack();
            if (!Utils.isShulker(st.getItem())) continue;
            boxes++;
            Arrays.fill(contents, ItemStack.EMPTY);
            Utils.getItemsInContainerItem(st, contents);
            int score = 0;
            boolean hasMissing = false;
            for (ItemStack c : contents) {
                if (c == null || c.isEmpty()) continue;
                Integer need = needed.get(c.getItem());
                if (need != null) score += Math.min(need, c.getCount());
                if (c.getItem() == missing) hasMissing = true;
            }
            if (hasMissing) score += 100000; // always grab the box with the block we're stuck on
            if (score > bestScore) { bestScore = score; best = s; }
        }

        if (best < 0) {
            error("No shulker in the chest has %s (%d shulkers scanned). Refill the chest, then toggle the module.",
                itemName(missing), boxes);
            mc.player.closeHandledScreen();
            setState(State.STUCK);
            return;
        }

        InvUtils.shiftClick().slotId(best);
        mc.player.closeHandledScreen();
        setState(State.PLACE_BOX);
    }

    private void tickPlaceBox() {
        if (stateTicks < 3) return;
        FindItemResult box = InvUtils.find(st -> Utils.isShulker(st.getItem()));
        if (!box.found()) { setState(State.BUILDING); return; }
        if (!box.isHotbar()) { InvUtils.move().from(box.slot()).toHotbar(hotbarSlot.get() - 1); return; }

        if (boxPos == null || stateTicks % 20 == 0) boxPos = findBoxSpot();
        if (boxPos == null) { error("No free spot near the chest to place a shulker."); setState(State.STUCK); return; }

        if (mc.world.getBlockState(boxPos).getBlock() instanceof ShulkerBoxBlock) {
            setState(State.OPEN_BOX);
            return;
        }
        if (stateTicks % 5 == 0) BlockUtils.place(boxPos, box, true, 80, true, true, false);
    }

    private BlockPos findBoxSpot() {
        BlockPos me = mc.player.getBlockPos();
        for (int r = 1; r <= 2; r++) {
            for (int dx = -r; dx <= r; dx++) for (int dz = -r; dz <= r; dz++) for (int dy = -1; dy <= 1; dy++) {
                BlockPos p = me.add(dx, dy, dz);
                if (p.equals(chest.get()) || index.containsKey(p.asLong())) continue;
                if (dx == 0 && dz == 0) continue;
                if (mc.world.getBlockState(p).isAir() && mc.world.getBlockState(p.up()).isAir()
                    && mc.world.getBlockState(p.down()).isSolidBlock(mc.world, p.down())
                    && BlockUtils.canPlace(p, true)) return p;
            }
        }
        return null;
    }

    private void tickOpenBox() {
        if (mc.player.currentScreenHandler instanceof ShulkerBoxScreenHandler) { setState(State.LOOT_BOX); return; }
        if (stateTicks % 20 == 1) openBlock(boxPos);
    }

    private void tickLootBox() {
        ScreenHandler h = mc.player.currentScreenHandler;
        if (!(h instanceof ShulkerBoxScreenHandler)) { setState(State.BREAK_BOX); return; }
        if (stateTicks < 4) return;

        int clicks = 0;
        for (int s = 0; s < 27 && clicks < clicksPerTick.get(); s++) {
            ItemStack st = h.getSlot(s).getStack();
            if (st.isEmpty()) continue;
            Integer need = needed.get(st.getItem());
            if (need == null || need <= 0) continue;
            if (mc.player.getInventory().getEmptySlot() == -1 || freeSlots() <= keepFree.get()) break;
            // Read item/count before clicking: the click empties this stack client-side
            Item it = st.getItem();
            int count = st.getCount();
            InvUtils.shiftClick().slotId(s);
            needed.put(it, need - count);
            clicks++;
        }
        if (clicks == 0) {
            mc.player.closeHandledScreen();
            setState(State.BREAK_BOX);
        }
    }

    private static String itemName(Item item) {
        return item == null ? "?" : Registries.ITEM.getId(item).getPath();
    }

    private int freeSlots() {
        int free = 0;
        for (int i = 0; i < 36; i++) if (mc.player.getInventory().getStack(i).isEmpty()) free++;
        return free;
    }

    private void tickBreakBox() {
        BlockState st = mc.world.getBlockState(boxPos);
        if (!(st.getBlock() instanceof ShulkerBoxBlock)) { setState(State.COLLECT); return; }
        FindItemResult tool = InvUtils.findFastestTool(st);
        if (tool.found() && tool.isHotbar()) InvUtils.swap(tool.slot(), false);
        BlockUtils.breakBlock(boxPos, true);
    }

    private void tickCollect() {
        ItemEntity drop = null;
        for (Entity e : mc.world.getEntities()) {
            if (e instanceof ItemEntity ie && Utils.isShulker(ie.getStack().getItem())
                && ie.squaredDistanceTo(Vec3d.ofCenter(boxPos)) < 16) { drop = ie; break; }
        }
        if (drop == null || stateTicks > 100) {
            stopPath();
            boolean gotItem = missing == null || InvUtils.find(missing).found();
            failedRefills = gotItem ? 0 : failedRefills + 1;
            if (failedRefills >= 5) { error("Couldn't get %s after 5 tries.", itemName(missing)); setState(State.STUCK); return; }
            setState(State.RETURN_CHEST);
            return;
        }
        if (mc.player.squaredDistanceTo(drop) > 1) pathTo(drop.getBlockPos());
    }

    private void tickDeposit() {
        ScreenHandler h = chestHandler();
        if (h == null) { if (stateTicks == 40) openBlock(chest.get()); return; }
        if (stateTicks < 6) return;

        int n = containerSlots(h), clicks = 0;
        for (int s = n; s < h.slots.size() && clicks < clicksPerTick.get(); s++) {
            if (Utils.isShulker(h.getSlot(s).getStack().getItem())) { InvUtils.shiftClick().slotId(s); clicks++; }
        }
        if (clicks > 0) return;
        mc.player.closeHandledScreen();
        boxPos = null;
        cursorStuck = 0;
        setState(State.BUILDING);
    }
}
