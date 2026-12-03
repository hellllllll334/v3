package com.sky.builder.modules;

import com.sky.builder.LitematicaBridge;
import com.sky.builder.Schematic;
import com.sky.builder.SkyBuilderAddon;
import it.unimi.dsi.fastutil.longs.Long2IntOpenHashMap;
import meteordevelopment.meteorclient.events.entity.player.ClipAtLedgeEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.pathing.PathManagers;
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
import net.minecraft.block.*;
import net.minecraft.block.enums.BlockHalf;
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
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.MathHelper;
import net.minecraft.util.math.Vec3d;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;

/**
 * Litematica-style printer that refills from shulker boxes stored in a chest.
 *
 * Built to be lag free:
 *  - the schematic is loaded on a background thread
 *  - the initial world scan is spread over ticks (capped checks per tick)
 *  - each tick only looks at blocks within reach (hash lookup, no full scans)
 *  - placements and inventory clicks per tick are capped
 *  - blocks that were just placed are not re-sent while the server confirms them
 *
 * Refills are batched: blocks whose item has run out are skipped while everything
 * else gets built, then one trip to the chest unpacks several shulkers at once.
 */
public class SkyBuilder extends Module {
    private enum State { LOADING, SCANNING, BUILDING, GOTO_CHEST, OPEN_CHEST, PLACE_BOX, OPEN_BOX, LOOT_BOX, BREAK_BOX, COLLECT, RETURN_CHEST, DEPOSIT, DONE, STUCK }
    public enum Travel { Hover, Walk, Elytra }
    public enum Pick { First, Best }
    private enum Flight { NONE, TAKEOFF, CRUISE, LAND }

    private static final int SKIP = Integer.MAX_VALUE;
    private static final int WAIT = 0, READY = 1, END = 2;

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

    private final Setting<Integer> maxDistance = sgGeneral.add(new IntSetting.Builder()
        .name("max-distance")
        .description("Refuse to start (and never travel) if the build is further away than this. Stops it flying off to 0,0 when the origin is wrong.")
        .defaultValue(1000).range(50, 100000).sliderRange(100, 5000)
        .build());

    private final Setting<Boolean> debug = sgGeneral.add(new BoolSetting.Builder()
        .name("debug-messages")
        .description("Say in chat what it's doing at each step (useful when something gets stuck).")
        .defaultValue(true)
        .build());

    private final Setting<Boolean> strict = sgGeneral.add(new BoolSetting.Builder()
        .name("strict-states")
        .description("Only count a block as done if its rotation and state match exactly.")
        .defaultValue(false)
        .build());

    private final Setting<Boolean> usePrinter = sgPlace.add(new BoolSetting.Builder()
        .name("use-dino-printer")
        .description("Let Dino Printer place the blocks (it prints the Litematica placement); Sky Builder does the flying, shulker refills and skipping. Turned on while building, off during refills.")
        .defaultValue(true)
        .build());

    private final Setting<String> printerName = sgPlace.add(new StringSetting.Builder()
        .name("printer-module")
        .description("Meteor module name of the printer. If it isn't found, the first module with 'printer' in its name is used.")
        .defaultValue("dino-printer")
        .visible(usePrinter::get)
        .build());

    private final Setting<Boolean> nearestFirst = sgGeneral.add(new BoolSetting.Builder()
        .name("nearest-first")
        .description("Go to the closest unfinished block (that you have the item for) instead of following the schematic's order. Still respects bottom-up.")
        .defaultValue(true)
        .build());

    private final Setting<Boolean> bottomUp = sgGeneral.add(new BoolSetting.Builder()
        .name("bottom-up")
        .description("Build strictly one layer at a time from the bottom. When a layer needs blocks you don't have, it gets the shulkers with those blocks before moving up.")
        .defaultValue(true)
        .build());

    private final Setting<Boolean> repairBroken = sgGeneral.add(new BoolSetting.Builder()
        .name("fix-broken-blocks")
        .description("Re-check finished blocks near you every second and replace any that were broken (griefers, creepers).")
        .defaultValue(true)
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

    private final Setting<Boolean> breakWrong = sgPlace.add(new BoolSetting.Builder()
        .name("break-wrong-blocks")
        .description("Mine blocks that are in the way of the build (wrong block where the schematic wants something else). Never touches the supply chest.")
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
        .description("Hover = take off once and use Meteor's ElytraFly to fly to every spot and hover there while placing (needs an elytra on). Walk = Baritone only. Elytra = Sky Builder's own elytra flight for long trips (rockets), walk short ones.")
        .defaultValue(Travel.Hover)
        .build());

    private final Setting<Boolean> noHoles = sgTravel.add(new BoolSetting.Builder()
        .name("baritone-no-drops")
        .description("While Sky Builder runs, stop Baritone dropping more than 1 block (so it doesn't walk into holes it can't climb out of). Your Baritone setting is put back afterwards.")
        .defaultValue(true)
        .build());

    private final Setting<Boolean> edgeGuard = sgTravel.add(new BoolSetting.Builder()
        .name("edge-guard")
        .description("While Baritone walks for Sky Builder, check the ground ahead before each step and stop at any drop of 3+ blocks (unbuilt floors, holes, the edge of tall parts).")
        .defaultValue(true)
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
        .description("Chest, barrel or ender chest holding the shulker boxes. If left at 0,0,0, look at the chest when you turn the module on and it's set for you.")
        .defaultValue(BlockPos.ORIGIN)
        .build());

    private final Setting<Boolean> useAllFirst = sgRefill.add(new BoolSetting.Builder()
        .name("use-everything-first")
        .description("Place every block you're carrying before going to the chest (keeps building the layers above while a lower one waits for blocks). Off = finish each layer before moving up.")
        .defaultValue(true)
        .build());

    private final Setting<Boolean> chestFirst = sgRefill.add(new BoolSetting.Builder()
        .name("start-at-chest")
        .description("On start, go to the supply chest first, unpack a shulker, then build with whatever was in it.")
        .defaultValue(true)
        .build());

    private final Setting<Pick> pickMode = sgRefill.add(new EnumSetting.Builder<Pick>()
        .name("shulker-pick")
        .description("First = take the first shulker in the chest that has any block the build uses, and place what's in it. Best = take the shulker that covers the most of what's still needed.")
        .defaultValue(Pick.First)
        .build());

    private final Setting<Integer> maxBoxes = sgRefill.add(new IntSetting.Builder()
        .name("shulkers-per-trip")
        .description("Most shulkers to unpack on one trip to the chest. More = fewer trips.")
        .defaultValue(1).range(1, 27).sliderRange(1, 10)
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
    private int[] retryAt;       // tick before which a block isn't re-sent (SKIP = skipped this pass)
    private int cursor, placed, ticks, stateTicks, cursorStuck, pass, scanIdx;
    private int failedRefills, boxesThisTrip, shulkersBefore, lastPathTick, lastWarnTick = -10000;
    private boolean movedThisTick, brokeThisTick;
    private int maxSchematicY, recheckAt, sweepY = Integer.MIN_VALUE; // sweepY: layer being built (schematic y)
    private final List<ItemStack> personalBoxes = new ArrayList<>(); // shulkers you carried before the trip: never deposited
    private ItemStack takenBox = ItemStack.EMPTY;
    private boolean warnedChestFull;
    private final Set<BlockPos> badSpots = new HashSet<>();
    private final Set<Item> buildItems = new HashSet<>();
    private int lootTaken;
    private BlockPos lastSaidGoal;

    private final Map<Item, Integer> needed = new HashMap<>();
    private final Map<Item, Integer> invCache = new HashMap<>();
    private final Set<Item> missingItems = new LinkedHashSet<>();  // ran out this sweep
    private final Set<Item> refillFor = new LinkedHashSet<>();     // what the current trip is for
    private final Set<Item> unavailable = new LinkedHashSet<>();   // not in any shulker in the chest
    private BlockPos boxPos;
    private boolean pathing;
    private BlockPos goal, standFor, standSpot;
    private final BlockPos.Mutable mpos = new BlockPos.Mutable();

    // elytra
    private Flight flight = Flight.NONE;
    private BlockPos flyTarget;
    private int flyTicks, rocketCd, cruiseY, elytraBlockedUntil;
    private boolean warnedNoRockets, mending, efOurs, keysHeld, efSaved, efPrevFireworks, efPrevAutopilot;
    private ElytraFlightModes efPrevMode;
    private Boolean efUserOn;          // was ElytraFly on before this flight (put back afterwards)
    private boolean efBroken;          // ElytraFly isn't getting anywhere on this server: glide instead
    private double efBestHoriz, efBestY;
    private int efProgressTick;
    private Vec3d lastPos;
    private int pathFails, openSentTick = -100;
    private boolean trapBlocked, hoverBroken;
    private Vec3d hoverPoint;
    private int hoverTakeoffTicks;
    private Object savedFreeLook;
    private int placedAtPass;
    private int stillTicks, unstuckTries, escapeY = Integer.MIN_VALUE;
    private Object savedFallHeight, savedParkour;

    private record Placement(BlockPos neighbour, Direction face, Vec3d hit) {}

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

        // Supply chest not set: use the container you're looking at
        if (chest.get().equals(BlockPos.ORIGIN) && mc.crosshairTarget != null
            && mc.crosshairTarget.getType() == HitResult.Type.BLOCK && mc.crosshairTarget instanceof BlockHitResult bhr) {
            Block b = mc.world.getBlockState(bhr.getBlockPos()).getBlock();
            if (b instanceof ChestBlock || b instanceof BarrelBlock || b instanceof EnderChestBlock) {
                chest.set(bhr.getBlockPos());
                info("Supply chest set to %s.", bhr.getBlockPos().toShortString());
            }
        }
        if (chest.get().equals(BlockPos.ORIGIN)) {
            warning("No supply chest set. It will build with what you carry. Look at your chest and re-enable to set it.");
        }

        allowBaritoneSnow();
        if (noHoles.get()) limitBaritoneFalls();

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
            if (!originAtPlayer.get() && origin.get().equals(BlockPos.ORIGIN)) {
                error("No Litematica placement found and origin is 0, 0, 0. Load and place the schematic in Litematica, or set origin / turn on origin-at-player.");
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
            if (!isActive() || mc.player == null) return;
            if (err != null) {
                Throwable cause = err;
                while (cause.getCause() != null) cause = cause.getCause();
                error("Couldn't read schematic: %s", cause.getMessage());
                toggle();
                return;
            }
            if (s.size == 0) {
                error("The schematic has no placeable blocks.");
                toggle();
                return;
            }
            setup(s);
        }));
    }

    @Override
    public void onDeactivate() {
        hoverPoint = null;
        restorePrinter();
        efRelease();
        efRestoreUser();
        if (mc.player != null) stopPath(); else stopBaritone();
        restoreBaritoneFalls();
        flight = Flight.NONE; // vanilla gliding takes over, the player keeps control
        schem = null;
        index.clear();
    }

    private void reset() {
        state = State.LOADING;
        schem = null;
        index.clear();
        cursor = placed = ticks = stateTicks = cursorStuck = pass = failedRefills = scanIdx = boxesThisTrip = 0;
        lastPathTick = 0;
        recheckAt = 0;
        lastWarnTick = -10000;
        missingItems.clear();
        refillFor.clear();
        unavailable.clear();
        needed.clear();
        boxPos = null;
        pathing = false;
        goal = standFor = standSpot = null;
        flight = Flight.NONE;
        flyTarget = null;
        elytraBlockedUntil = 0;
        warnedNoRockets = mending = false;
        efBroken = false;
        hoverBroken = false;
        hoverPoint = null;
        hoverTakeoffTicks = 0;
    }

    private void setup(Schematic s) {
        schem = s;
        done = new boolean[s.size];
        retryAt = new int[s.size];
        index.defaultReturnValue(-1);
        index.ensureCapacity(s.size);
        int maxY = 0;
        for (int i = 0; i < s.size; i++) {
            index.put(BlockPos.asLong(base.getX() + s.x[i], base.getY() + s.y[i], base.getZ() + s.z[i]), i);
            maxY = Math.max(maxY, s.y[i]);
        }
        maxSchematicY = maxY;
        buildItems.clear();
        buildItems.addAll(Arrays.asList(s.item));
        info("Loaded %s: %d blocks at %s. Scanning what's already built...", s.name, s.size, base.toShortString());
        setState(State.SCANNING);
    }

    @Override
    public String getInfoString() {
        if (schem == null) return state.name().toLowerCase();
        int pct = (int) (100L * placed / Math.max(1, schem.size));
        String s = placed + "/" + schem.size + " (" + pct + "%) " + state.name().toLowerCase().replace('_', ' ');
        return flight != Flight.NONE ? s + " (flying)" : s;
    }

    private void setState(State s) {
        if (debug.get() && s != state) info("[debug] %s -> %s", state.name().toLowerCase().replace('_', ' '), s.name().toLowerCase().replace('_', ' '));
        state = s;
        stateTicks = 0;
    }

    // ====================================================================
    @EventHandler
    private void onTick(TickEvent.Pre event) {
        if (mc.player == null || mc.world == null || schem == null) return;
        ticks++;
        movedThisTick = false;
        brokeThisTick = false;
        invCache.clear();

        // While flying, the elytra controller has full control
        if (tickElytra()) return;
        if (tickHover()) return;
        // Dino Printer places while we build here; off during refills, flights and mending
        setPrinter(state == State.BUILDING && flight == Flight.NONE && !mending);
        tickUnstuck();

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
            case STUCK -> tickStuck();
            default -> {}
        }

        // Safety: never hang in a refill step forever (but don't cut off a long trip)
        boolean refillStep = state != State.BUILDING && state != State.SCANNING && state != State.DONE
            && state != State.STUCK && state != State.LOADING;
        if (refillStep && stateTicks > 400 && !isTravelling()) onRefillTimeout();
    }

    private void onRefillTimeout() {
        String what = switch (state) {
            case GOTO_CHEST, RETURN_CHEST -> "walking to the supply chest";
            case OPEN_CHEST, DEPOSIT -> "using the supply chest";
            case PLACE_BOX -> "placing the shulker";
            case OPEN_BOX, LOOT_BOX -> "unpacking the shulker";
            case BREAK_BOX, COLLECT -> "picking the shulker back up";
            default -> state.name().toLowerCase();
        };
        warning("Refill timed out while %s.", what);
        if (mc.currentScreen != null) mc.player.closeHandledScreen();
        stopPath();
        boolean boxOut = boxPos != null && mc.world.getBlockState(boxPos).getBlock() instanceof ShulkerBoxBlock;
        switch (state) {
            // Never leave a shulker sitting on the ground
            case PLACE_BOX, OPEN_BOX, LOOT_BOX -> {
                if (boxOut) toBreakBox();
                else if (shulkerCount() > 0) setState(State.RETURN_CHEST);
                else finishTrip();
            }
            case BREAK_BOX -> {
                error("Couldn't break the shulker at %s. Pick it up yourself, then toggle the module.", boxPos.toShortString());
                setState(State.STUCK);
            }
            case COLLECT -> setState(State.RETURN_CHEST);
            default -> finishTrip();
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
            double far = Math.sqrt(mc.player.getBlockPos().getSquaredDistance(base));
            if (far > maxDistance.get()) {
                error("The build is at %s, %d blocks away (max-distance is %d). Wrong origin? Check the Litematica placement or the origin setting.",
                    base.toShortString(), (int) far, maxDistance.get());
                toggle();
                return;
            }
            info("Scan done: %d/%d blocks already built.", placed, schem.size);
            setState(State.BUILDING);
            if (chestFirst.get() && placed < schem.size && !chest.get().equals(BlockPos.ORIGIN)) {
                refillFor.clear();
                info("Going to the supply chest first...");
                beginTrip();
            }
        }
    }

    // ============================ BUILDING ===============================
    private void tickBuild() {
        if (mc.currentScreen != null) return;

        if (tickMend()) return;
        if (escapeBox()) return;
        trapBlocked = false;

        Vec3d eye = mc.player.getEyePos();
        double r = range.get();
        int ri = (int) Math.ceil(r);
        int bx = mc.player.getBlockX(), by = (int) Math.floor(eye.y), bz = mc.player.getBlockZ();
        int budget = rotate.get() ? 1 : placesPerTick.get();
        boolean placedAny = false;
        boolean recheck = repairBroken.get() && ticks % 20 == 0;
        waitingOnPrinter.clear();

        // Only blocks within reach: (2r+1)^3 hash lookups, cheap every tick.
        // Collect what's left in reach, then place the closest first.
        reachList.clear();
        for (int dy = -ri; dy <= ri; dy++) {
            for (int dx = -ri; dx <= ri; dx++) {
                for (int dz = -ri; dz <= ri; dz++) {
                    int i = index.get(BlockPos.asLong(bx + dx, by + dy, bz + dz));
                    if (i < 0) continue;
                    mpos.set(bx + dx, by + dy, bz + dz);

                    if (done[i]) {
                        if (!recheck) continue;
                        if (matches(mc.world.getBlockState(mpos), schem.state[i])) continue;
                        done[i] = false;  // it was broken: build it again
                        placed--;
                        retryAt[i] = 0;
                    }
                    if (retryAt[i] > ticks) continue;
                    // Bottom-up: nothing above the layer being built
                    if (bottomUp.get() && sweepY != Integer.MIN_VALUE && schem.y[i] > sweepY) continue;
                    double dist = eye.squaredDistanceTo(mpos.getX() + 0.5, mpos.getY() + 0.5, mpos.getZ() + 0.5);
                    if (dist > r * r) continue;
                    if (matches(mc.world.getBlockState(mpos), schem.state[i])) { markDone(i); continue; }
                    reachList.add(((long) (dist * 1024) << 32) | i); // sortable: distance first, block index in the low bits
                }
            }
        }
        reachList.sort(null);

        for (int k = 0; k < reachList.size() && budget > 0; k++) {
            int i = (int) reachList.getLong(k);
            BlockPos pos = worldPos(i);
            BlockState ws = mc.world.getBlockState(pos);
            if (printerOn()) {
                // Dino Printer places these; just remember what we're waiting for
                if (invCount(schem.item[i]) > 0) waitingOnPrinter.add(i);
                continue;
            }
            if (tryPlace(i, pos, ws)) {
                retryAt[i] = ticks + 6;
                budget--;
                placedAny = true;
            }
        }

        // Printer has blocks to place here: stay while it keeps placing, move on once it stops
        if (!waitingOnPrinter.isEmpty()) {
            if (placed != printerSeen) { printerSeen = placed; printerWaitStart = ticks; }
            if (ticks - printerWaitStart < 60) { stopPath(); waitingOnPrinter.clear(); return; }
            for (int k = 0; k < waitingOnPrinter.size(); k++) retryAt[waitingOnPrinter.getInt(k)] = ticks + 20 * 60;
            if (debug.get()) info("[debug] printer stopped placing %d blocks here, moving on", waitingOnPrinter.size());
            waitingOnPrinter.clear();
            nearCache = -1;
        }

        int status = advanceCursor();
        if (status == END) {
            if (!missingItems.isEmpty()) {
                // Everything we have items for is built (or out of reach): go get the rest
                cursor = 0;
                startRefill();
                return;
            }
            if (finishPass()) return;
            return;
        }

        if (placedAny) { cursorStuck = 0; return; }
        // Cursor hasn't reached an unfinished, loaded block yet (check cap hit / chunk not loaded)
        if (status != READY) return;

        // Nothing to place around us: go to the closest unfinished block (or the next in order)
        int near = nearestFirst.get() ? nearestTarget() : -1;
        int c = near >= 0 ? near : cursor;
        BlockPos target = worldPos(c);
        double d = eye.squaredDistanceTo(Vec3d.ofCenter(target));
        if (d > (r - 0.5) * (r - 0.5)) {
            // Can't get to it (walled in, no path, hover blocked): skip it for 5 minutes
            if (c != travelFor) { travelFor = c; travelStart = ticks; }
            int limit = 20 * 15 + (int) (Math.sqrt(d) * 3);
            if (ticks - travelStart > limit) {
                if (debug.get()) info("[debug] can't reach %s, skipping it for now", target.toShortString());
                retryAt[c] = ticks + 20 * 60 * 5;
                travelFor = -1;
                nearCache = -1;
                stopPath();
                return;
            }
            if (walk.get()) pathToBuild(target);
            return;
        }
        travelFor = -1;
        // That block would box you in from here: go stand somewhere else to place it
        if (trapBlocked && walk.get()) {
            BlockPos spot = findStandSpot(target, mc.player.getBlockPos());
            if (spot != null) {
                standFor = target;
                standSpot = spot;
                pathTo(spot);
                return;
            }
        }
        stopPath();

        // In reach but can't be placed (no support / entity in the way)
        if (++cursorStuck > 40) {
            if (debug.get()) info("[debug] can't place %s, skipping it for now", target.toShortString());
            retryAt[c] = c == cursor ? SKIP : ticks + 20 * 60 * 5; // skip until next pass / for 5 minutes
            nearCache = -1;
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
        // Only give up after 3 passes in a row that placed nothing (big builds need many passes)
        if (placed > placedAtPass) pass = 0;
        placedAtPass = placed;
        if (++pass > 3) {
            if (!unavailable.isEmpty() && !chest.get().equals(BlockPos.ORIGIN)) {
                warning("Everything else is built. Waiting for %s: put it in a shulker in the supply chest. Checking the chest again in 60s.", names(unavailable));
                recheckAt = ticks + 20 * 60;
                setState(State.STUCK);
                stopPath();
                return true;
            }
            String extra = unavailable.isEmpty() ? "" : " Not in any shulker in the chest: " + names(unavailable) + ".";
            warning("%d blocks couldn't be placed (nothing to place against, blocked, or no items).%s If the bottom layer floats in the air, turn on air-place or build a first block by hand. Toggle the module to retry.", left, extra);
            setState(State.STUCK);
            stopPath();
            return true;
        }
        // Retry skipped blocks
        for (int i = 0; i < schem.size; i++) if (retryAt[i] == SKIP) retryAt[i] = 0;
        cursor = 0;
        return false;
    }

    /** WAIT: still searching / travelling. READY: cursor is on a placeable block. END: reached the end of the list. */
    private int advanceCursor() {
        // Checks a capped number of blocks per tick so huge builds stay smooth
        int checks = 0;
        if (cursor == 0) sweepY = Integer.MIN_VALUE;
        while (cursor < schem.size) {
            if (checks++ >= 4096) return WAIT;
            int c = cursor;
            if (done[c] || retryAt[c] == SKIP) { cursor++; continue; }
            if (bottomUp.get()) {
                if (sweepY == Integer.MIN_VALUE) sweepY = schem.y[c];
                else if (schem.y[c] > sweepY) {
                    // Reached the next layer: if this one is missing blocks, fetch them first
                    if (!missingItems.isEmpty() && !useAllFirst.get()) return END;
                    sweepY = schem.y[c];
                    if (debug.get()) info("[debug] layer done, building y=%d", base.getY() + sweepY);
                }
            }
            BlockPos p = worldPos(c);
            if (!mc.world.isChunkLoaded(p.getX() >> 4, p.getZ() >> 4)) {
                // Unloaded: travel towards it so it loads, but don't treat it as missing
                if (walk.get()) pathToBuild(p);
                return WAIT;
            }
            if (matches(mc.world.getBlockState(p), schem.state[c])) { markDone(c); cursor++; continue; }
            Item it = schem.item[c];
            if (unavailable.contains(it)) { cursor++; continue; }
            if (invCount(it) <= 0) { missingItems.add(it); cursor++; continue; }
            // Nothing next to it to place against yet: come back once a neighbour is built
            if (!airPlace.get() && !hasSupport(p)) { cursor++; continue; }
            return READY;
        }
        return END;
    }

    private boolean hasSupport(BlockPos p) {
        for (Direction d : Direction.values()) {
            BlockPos n = p.offset(d);
            BlockState ns = mc.world.getBlockState(n);
            if (!ns.isAir() && !ns.isReplaceable() && ns.getFluidState().isEmpty()) return true;
        }
        return false;
    }

    private int nearCache = -1, nearTick = -100, travelFor = -1, travelStart;
    private Boolean printerWasOn;
    private Module printerMod;
    private boolean printerWarned;
    private int printerSeen = -1, printerWaitStart;
    private final it.unimi.dsi.fastutil.ints.IntArrayList waitingOnPrinter = new it.unimi.dsi.fastutil.ints.IntArrayList();
    private final it.unimi.dsi.fastutil.longs.LongArrayList reachList = new it.unimi.dsi.fastutil.longs.LongArrayList();

    /** Closest unfinished block we can place right now, searching outward up to 24 blocks. -1 if none. */
    private int nearestTarget() {
        if (ticks - nearTick < 10 && nearCache >= 0 && !done[nearCache] && retryAt[nearCache] <= ticks) return nearCache;
        nearTick = ticks;
        nearCache = -1;
        BlockPos me = mc.player.getBlockPos();
        int ceil = bottomUp.get() && sweepY != Integer.MIN_VALUE ? sweepY : Integer.MAX_VALUE;
        BlockPos.Mutable p = new BlockPos.Mutable();
        for (int rad = 1; rad <= 24; rad++) {
            int best = -1;
            double bestD = Double.MAX_VALUE;
            for (int dx = -rad; dx <= rad; dx++) for (int dy = -rad; dy <= rad; dy++) for (int dz = -rad; dz <= rad; dz++) {
                if (Math.max(Math.abs(dx), Math.max(Math.abs(dy), Math.abs(dz))) != rad) continue; // this shell only
                int i = index.get(BlockPos.asLong(me.getX() + dx, me.getY() + dy, me.getZ() + dz));
                if (i < 0 || done[i] || retryAt[i] > ticks) continue;
                if (schem.y[i] > ceil) continue;
                Item it = schem.item[i];
                if (unavailable.contains(it) || invCount(it) <= 0) continue;
                p.set(me.getX() + dx, me.getY() + dy, me.getZ() + dz);
                if (!mc.world.isChunkLoaded(p.getX() >> 4, p.getZ() >> 4)) continue;
                if (matches(mc.world.getBlockState(p), schem.state[i])) { markDone(i); continue; }
                if (!airPlace.get() && !hasSupport(p)) continue;
                double d = dx * dx + dy * dy + dz * dz;
                if (d < bestD) { bestD = d; best = i; }
            }
            if (best >= 0) { nearCache = best; return best; }
        }
        return -1;
    }

    private Module printer() {
        if (printerMod != null) return printerMod;
        Module m = Modules.get().get(printerName.get());
        if (m == null) {
            for (Module x : Modules.get().getAll()) {
                String n = x.name.toLowerCase();
                if (x != this && n.contains("printer") && n.contains("dino")) { m = x; break; }
            }
        }
        if (m == null) {
            for (Module x : Modules.get().getAll()) {
                if (x != this && x.name.toLowerCase().contains("printer")) { m = x; break; }
            }
        }
        if (m != null && printerMod == null) info("Using printer module '%s'.", m.name);
        printerMod = m;
        return m;
    }

    private boolean printerOn() {
        return usePrinter.get() && printerMod != null && printerMod.isActive() && printerWasOn != null;
    }

    private void setPrinter(boolean on) {
        if (!usePrinter.get()) return;
        Module m = printer();
        if (m == null) {
            if (on && !printerWarned) {
                warning("Couldn't find Dino Printer (set printer-module to its name). Placing blocks myself.");
                printerWarned = true;
            }
            return;
        }
        if (printerWasOn == null) printerWasOn = m.isActive();
        if (m.isActive() != on) m.toggle();
    }

    private void restorePrinter() {
        if (printerMod != null && printerWasOn != null && printerMod.isActive() != printerWasOn) printerMod.toggle();
        printerWasOn = null;
        printerMod = null;
        printerWarned = false;
    }

    private int invCount(Item item) {
        return invCache.computeIfAbsent(item, k -> InvUtils.find(k).count());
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

    // ============================ PLACING ================================
    private boolean tryPlace(int i, BlockPos pos, BlockState world) {
        BlockState target = schem.state[i];
        Item item = schem.item[i];
        if (pos.equals(chest.get())) return false;

        boolean secondSlab = Schematic.isDoubleSlab(target) && world.getBlock() == target.getBlock();

        // Wrong block in the way
        if (!secondSlab && !world.isReplaceable()) {
            boolean snow = world.getBlock() instanceof SnowBlock || world.getBlock() instanceof PowderSnowBlock;
            if ((breakWrong.get() || snow) && !brokeThisTick && BlockUtils.canBreak(pos, world)) {
                FindItemResult tool = InvUtils.findFastestTool(world);
                if (tool.found() && tool.isHotbar()) InvUtils.swap(tool.slot(), false);
                BlockUtils.breakBlock(pos, true);
                brokeThisTick = true;
                return true;
            }
            return false;
        }

        FindItemResult hot = InvUtils.findInHotbar(item);
        if (!hot.found()) {
            // At most one inventory move per tick (they all target the same hotbar slot)
            if (!movedThisTick && invCount(item) > 0) {
                FindItemResult inv = InvUtils.find(item);
                if (inv.found()) {
                    InvUtils.move().from(inv.slot()).toHotbar(hotbarSlot.get() - 1);
                    movedThisTick = true;
                    invCache.clear();
                }
            }
            return false;
        }

        // Second half of a double slab: click the existing slab
        if (secondSlab) {
            boolean bottom = world.get(SlabBlock.TYPE) == SlabType.BOTTOM;
            Direction side = bottom ? Direction.UP : Direction.DOWN;
            Vec3d hit = Vec3d.ofCenter(pos).add(0, bottom ? 0.5 : -0.5, 0);
            use(hot, new BlockHitResult(hit, side, pos, false), Rotations.getYaw(hit), Rotations.getPitch(hit), rotate.get());
            return true;
        }

        if (!BlockUtils.canPlaceBlock(pos, true, target.getBlock())) return false;
        if (wouldTrap(pos)) { trapBlocked = true; return false; } // would wall you in: place it from somewhere else

        Placement pl = findPlacement(pos, target);
        if (pl == null) {
            if (!airPlace.get()) return false;
            pl = new Placement(pos, Direction.UP, Vec3d.ofCenter(pos));
        }

        BlockHitResult bhr = new BlockHitResult(pl.hit(), pl.face(), pl.neighbour(), false);
        if (target.contains(Properties.HORIZONTAL_FACING)) {
            use(hot, bhr, yawFor(target), Rotations.getPitch(pl.hit()), true);
        } else {
            use(hot, bhr, Rotations.getYaw(pl.hit()), Rotations.getPitch(pl.hit()), rotate.get());
        }
        return true;
    }

    /** Swaps to the item and clicks, optionally looking first. */
    private void use(FindItemResult hot, BlockHitResult bhr, double yaw, double pitch, boolean look) {
        Hand hand = hot.isOffhand() ? Hand.OFF_HAND : Hand.MAIN_HAND;
        int slot = hot.slot();
        Runnable click = () -> {
            if (hand == Hand.MAIN_HAND) InvUtils.swap(slot, false);
            BlockUtils.interact(bhr, hand, true);
        };
        if (look) Rotations.rotate(yaw, pitch, 50, click);
        else click.run();
    }

    /**
     * Picks the neighbour to click so the block comes out right:
     * top/bottom slabs and upside-down stairs click the matching half,
     * logs and pillars click along their axis.
     */
    private Placement findPlacement(BlockPos pos, BlockState target) {
        Direction.Axis axis = target.contains(Properties.AXIS) ? target.get(Properties.AXIS) : null;
        int half = 0; // 1 = top, -1 = bottom
        if (target.getBlock() instanceof SlabBlock) {
            SlabType t = target.get(SlabBlock.TYPE);
            half = t == SlabType.TOP ? 1 : t == SlabType.BOTTOM ? -1 : 0;
        } else if (target.contains(Properties.BLOCK_HALF) && !(target.getBlock() instanceof TrapdoorBlock)) {
            half = target.get(Properties.BLOCK_HALF) == BlockHalf.TOP ? 1 : -1;
        }

        Placement p = findPlacement(pos, axis, half);
        // No neighbour along the log's axis: place it anyway (wrong axis beats a hole)
        if (p == null && axis != null) p = findPlacement(pos, null, half);
        return p;
    }

    private Placement findPlacement(BlockPos pos, Direction.Axis axis, int half) {
        Vec3d eye = mc.player.getEyePos();
        double r = range.get();
        Placement best = null;
        double bestScore = -Double.MAX_VALUE;

        for (Direction d : Direction.values()) {
            if (axis != null && d.getAxis() != axis) continue;
            if (half == 1 && d == Direction.DOWN) continue;  // top of the block below = bottom half
            if (half == -1 && d == Direction.UP) continue;   // bottom of the block above = top half

            BlockPos n = pos.offset(d);
            BlockState ns = mc.world.getBlockState(n);
            if (ns.isAir() || ns.isReplaceable() || !ns.getFluidState().isEmpty() || BlockUtils.isClickable(ns.getBlock())) continue;

            Vec3d hit = Vec3d.ofCenter(pos).add(d.getOffsetX() * 0.5, d.getOffsetY() * 0.5, d.getOffsetZ() * 0.5);
            if (d.getAxis() != Direction.Axis.Y && half != 0) hit = hit.add(0, half * 0.25, 0);
            if (eye.squaredDistanceTo(hit) > r * r) continue;

            // The clicked face points back at us (d's opposite); prefer faces we can actually see
            Vec3d toEye = eye.subtract(hit);
            double visible = -(toEye.x * d.getOffsetX() + toEye.y * d.getOffsetY() + toEye.z * d.getOffsetZ());
            double score = (visible > 0 ? 1000 : 0) - toEye.lengthSquared();
            if (score > bestScore) {
                bestScore = score;
                best = new Placement(n, d.getOpposite(), hit);
            }
        }
        return best;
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
        return flight != Flight.NONE || (pathing && PathManagers.get().isPathing())
            || (hovering() && hoverPoint != null && hoverPoint.squaredDistanceTo(mc.player.getX(), mc.player.getY(), mc.player.getZ()) > 2.25);
    }

    // ============================ HOVER ==================================
    private boolean hovering() {
        return travel.get() == Travel.Hover && !hoverBroken && wearingElytra() && walk.get();
    }

    /** Fly to a point 'up' blocks above pos and hover there. */
    private void hoverTo(BlockPos pos, double up) {
        Vec3d p = new Vec3d(pos.getX() + 0.5, pos.getY() + up, pos.getZ() + 0.5);
        for (int i = 0; i < 5 && !free(BlockPos.ofFloored(p)); i++) p = p.add(0, 1, 0); // not inside a real block
        if (horizontalDist(pos) > maxDistance.get() + 100) return;
        if (debug.get() && (hoverPoint == null || hoverPoint.squaredDistanceTo(p) > 9)) {
            info("[debug] hovering to %s", BlockPos.ofFloored(p).toShortString());
        }
        hoverPoint = p;
    }

    /** Runs the hover. Returns true while taking off (other steps wait). */
    private boolean tickHover() {
        if (hoverPoint == null) return false;
        if (!hovering()) { hoverPoint = null; efRelease(); efRestoreUser(); return false; }
        ElytraFly ef = Modules.get().get(ElytraFly.class);
        if (ef == null) {
            warning("Hover needs Meteor's ElytraFly module, walking instead.");
            hoverBroken = true;
            return false;
        }
        if (efUserOn == null) efUserOn = ef.isActive();

        if (!mc.player.isGliding()) {
            // Take off: normal jump, open the elytra once falling
            if (keysHeld) { mc.options.forwardKey.setPressed(false); mc.options.jumpKey.setPressed(false); mc.options.sneakKey.setPressed(false); keysHeld = false; }
            if (++hoverTakeoffTicks > 140) {
                warning("Can't take off to hover (roof above you?), walking instead.");
                hoverBroken = true;
                hoverPoint = null;
                efRelease();
                efRestoreUser();
                return false;
            }
            if (mc.player.isOnGround()) {
                if (hoverTakeoffTicks % 10 == 1) mc.player.jump();
            } else if (mc.player.getVelocity().y < 0 && ticks - openSentTick > 10) {
                mc.getNetworkHandler().sendPacket(new ClientCommandC2SPacket(mc.player, ClientCommandC2SPacket.Mode.START_FALL_FLYING));
                openSentTick = ticks;
            }
            return true;
        }
        hoverTakeoffTicks = 0;
        efTakeOver();

        double dx = hoverPoint.x - mc.player.getX(), dz = hoverPoint.z - mc.player.getZ();
        double dy = hoverPoint.y - mc.player.getY();
        double horiz = Math.sqrt(dx * dx + dz * dz);
        // Far away: travel a few blocks higher so it comes in from above, not through the build
        double wantDy = dy + (horiz > 4 ? Math.min(horiz, 6) : 0);
        if (horiz > 0.3) mc.player.setYaw((float) (MathHelper.atan2(dz, dx) * 180 / Math.PI) - 90f);
        mc.player.setPitch(0);
        mc.options.forwardKey.setPressed(horiz > 1.0);
        mc.options.jumpKey.setPressed(wantDy > 0.6);
        mc.options.sneakKey.setPressed(wantDy < -0.6);
        keysHeld = true;
        return false;
    }

    /** Walks to a spot that can reach the block instead of into the block's own space. */
    private void pathToBuild(BlockPos target) {
        if (hovering()) { hoverTo(target, 2); return; }
        boolean far = travel.get() == Travel.Elytra && horizontalDist(target) >= elytraMinDistance.get();
        if (flight != Flight.NONE || far) { pathTo(target); return; }
        if (!target.equals(standFor)) {
            standFor = target;
            standSpot = findStandSpot(target);
        }
        pathTo(standSpot != null ? standSpot : target);
    }

    private BlockPos findStandSpot(BlockPos target) {
        return findStandSpot(target, null);
    }

    /** Somewhere to stand that reaches the block, preferably on top of the layer (block just below your feet). */
    private BlockPos findStandSpot(BlockPos target, BlockPos notHere) {
        double reach = range.get() - 0.5;
        BlockPos best = null;
        double bestD = Double.MAX_VALUE;
        BlockPos.Mutable p = new BlockPos.Mutable();
        for (int dy = -3; dy <= 2; dy++) {
            for (int dx = -3; dx <= 3; dx++) {
                for (int dz = -3; dz <= 3; dz++) {
                    p.set(target.getX() + dx, target.getY() + dy, target.getZ() + dz);
                    double ex = p.getX() + 0.5 - (target.getX() + 0.5);
                    double ey = p.getY() + 1.62 - (target.getY() + 0.5);
                    double ez = p.getZ() + 0.5 - (target.getZ() + 0.5);
                    double dd = ex * ex + ey * ey + ez * ez;
                    if (dd > reach * reach || dd < 2) continue;
                    if (notHere != null && p.equals(notHere)) continue;
                    if (!standable(p)) continue;
                    // Prefer standing one block up, on top of what's built, so the layer goes in below/next to
                    // your feet and never walls you in; avoid pits and covered spots
                    double fromMe = mc.player.squaredDistanceTo(p.getX() + 0.5, p.getY(), p.getZ() + 0.5)
                        + 6 * Math.abs(dy - 1) + (mc.world.isSkyVisible(p.up()) ? 0 : 20);
                    if (fromMe < bestD) { bestD = fromMe; best = p.toImmutable(); }
                }
            }
        }
        return best;
    }

    private boolean free(BlockPos p) {
        BlockState st = mc.world.getBlockState(p);
        return st.getCollisionShape(mc.world, p).isEmpty() && st.getFluidState().isEmpty();
    }

    /** Ways out of where you stand: open sides, or a 1-block step up. 'ignore' counts as filled. */
    private int exits(BlockPos ignore) {
        BlockPos feet = mc.player.getBlockPos();
        int n = 0;
        for (Direction d : Direction.Type.HORIZONTAL) {
            BlockPos f = feet.offset(d), h = f.up();
            boolean fFree = !f.equals(ignore) && free(f), hFree = !h.equals(ignore) && free(h);
            if (fFree && hFree) { n++; continue; }
            // Step up onto f: needs room above it and above your head
            BlockPos h2 = h.up();
            if (!fFree && hFree && !h2.equals(ignore) && free(h2) && free(feet.up(2))) n++;
        }
        return n;
    }

    /** True if placing at pos (next to your feet or head) would leave you with no way out. */
    private boolean wouldTrap(BlockPos pos) {
        BlockPos feet = mc.player.getBlockPos();
        int dy = pos.getY() - feet.getY();
        if (dy < 0 || dy > 2) return false;
        if (Math.abs(pos.getX() - feet.getX()) + Math.abs(pos.getZ() - feet.getZ()) > 1) return false;
        return exits(pos) == 0;
    }

    /** Already boxed in (screenshot case): break out toward where we're headed. */
    private boolean escapeBox() {
        if (!mc.player.isOnGround() || exits(null) > 0) return false;
        BlockPos feet = mc.player.getBlockPos();
        BlockPos toward = standSpot != null ? standSpot : cursor < schem.size ? worldPos(cursor) : feet.north();
        Direction best = null;
        double bestD = Double.MAX_VALUE;
        for (Direction d : Direction.Type.HORIZONTAL) {
            BlockPos f = feet.offset(d);
            if (f.equals(chest.get()) || f.up().equals(chest.get())) continue;
            if (!BlockUtils.canBreak(f) && !free(f)) continue;
            if (!BlockUtils.canBreak(f.up()) && !free(f.up())) continue;
            double dd = f.getSquaredDistance(toward);
            if (dd < bestD) { bestD = dd; best = d; }
        }
        if (best == null) return false;
        if (ticks - lastWarnTick > 100) { warning("Boxed in, breaking out."); lastWarnTick = ticks; }
        BlockPos out = free(feet.offset(best).up()) ? feet.offset(best) : feet.offset(best).up();
        if (!brokeThisTick) {
            FindItemResult tool = InvUtils.findFastestTool(mc.world.getBlockState(out));
            if (tool.found() && tool.isHotbar()) InvUtils.swap(tool.slot(), false);
            BlockUtils.breakBlock(out, true);
            brokeThisTick = true;
        }
        return true;
    }

    private boolean standable(BlockPos p) {
        if (!passable(p) || !passable(p.up())) return false;
        BlockPos below = p.down();
        BlockState b = mc.world.getBlockState(below);
        return !(b.getBlock() instanceof PowderSnowBlock) && !b.getCollisionShape(mc.world, below).isEmpty() && b.getFluidState().isEmpty();
    }

    private boolean passable(BlockPos p) {
        int i = index.get(p.asLong());
        if (i >= 0 && !done[i]) return false; // a block still has to go here
        BlockState s = mc.world.getBlockState(p);
        if (s.getBlock() instanceof PowderSnowBlock) return false; // you sink and get stuck
        return s.getCollisionShape(mc.world, p).isEmpty() && s.getFluidState().isEmpty();
    }

    private void pathTo(BlockPos pos) {
        if (hovering()) { hoverTo(pos, pos.equals(chest.get()) ? 1.5 : 1); return; }
        // Already flying: retarget if the destination moved a lot
        if (flight != Flight.NONE) {
            if (flight != Flight.LAND && horizontalDist(pos) > 8 && !pos.equals(flyTarget)) flyTarget = pos;
            return;
        }

        if (horizontalDist(pos) > maxDistance.get() + 100) {
            if (ticks - lastWarnTick > 200) {
                error("Not travelling to %s: it's %d blocks away, over max-distance.", pos.toShortString(), (int) horizontalDist(pos));
                lastWarnTick = ticks;
            }
            return;
        }

        if (canFly() && horizontalDist(pos) >= elytraMinDistance.get()) {
            if (debug.get()) info("[debug] flying to %s (%d blocks)", pos.toShortString(), (int) horizontalDist(pos));
            stopBaritone();
            startFlight(pos);
            return;
        }

        if (pos.equals(goal)) {
            if (pathing && PathManagers.get().isPathing()) return;
            if (ticks - lastPathTick < 40) return; // path failed or ended: don't spam Baritone
            // Baritone keeps giving up on this spot (e.g. landed somewhere it can't walk out of): fly
            if (++pathFails >= 3 && canFly()) {
                if (debug.get()) info("[debug] can't walk to %s, flying there", pos.toShortString());
                pathFails = 0;
                stopBaritone();
                startFlight(pos);
                return;
            }
        } else pathFails = 0;
        if ("none".equals(PathManagers.get().getName())) {
            if (canFly() && horizontalDist(pos) > 3) { startFlight(pos); return; }
            if (ticks - lastWarnTick > 400) {
                warning("Install Baritone so the builder can walk, or move closer yourself.");
                lastWarnTick = ticks;
            }
            return;
        }
        if (debug.get() && !pos.equals(lastSaidGoal)) {
            info("[debug] walking to %s (%d blocks)", pos.toShortString(), (int) horizontalDist(pos));
            lastSaidGoal = pos;
        }
        PathManagers.get().moveTo(pos, false);
        pathing = true;
        goal = pos;
        lastPathTick = ticks;
    }

    /** Lets Baritone mine snow in its way even with #allowBreak false (its allowBreakAnyway list). */
    private Object baritoneSetting(String name) throws Exception {
        Object settings = Class.forName("baritone.api.BaritoneAPI").getMethod("getSettings").invoke(null);
        return settings.getClass().getField(name).get(settings);
    }

    // Baritone's maxFallHeightNoWater: how far it will drop onto solid ground
    private void limitBaritoneFalls() {
        try {
            Object setting = baritoneSetting("maxFallHeightNoWater");
            java.lang.reflect.Field value = setting.getClass().getField("value");
            if (savedFallHeight == null) savedFallHeight = value.get(setting);
            value.set(setting, 1);
        } catch (Throwable ignored) {}
        try {
            // Turn the camera when Baritone walks (Baritone's freeLook only turns you server-side)
            Object setting = baritoneSetting("freeLook");
            java.lang.reflect.Field value = setting.getClass().getField("value");
            if (savedFreeLook == null) savedFreeLook = value.get(setting);
            value.set(setting, false);
        } catch (Throwable ignored) {}
        try {
            // No parkour jumps over gaps in the build
            Object setting = baritoneSetting("allowParkour");
            java.lang.reflect.Field value = setting.getClass().getField("value");
            if (savedParkour == null) savedParkour = value.get(setting);
            value.set(setting, false);
        } catch (Throwable ignored) {}
    }

    private void restoreBaritoneFalls() {
        try {
            if (savedFallHeight != null) {
                Object setting = baritoneSetting("maxFallHeightNoWater");
                setting.getClass().getField("value").set(setting, savedFallHeight);
            }
            if (savedFreeLook != null) {
                Object setting = baritoneSetting("freeLook");
                setting.getClass().getField("value").set(setting, savedFreeLook);
            }
            if (savedParkour != null) {
                Object setting = baritoneSetting("allowParkour");
                setting.getClass().getField("value").set(setting, savedParkour);
            }
        } catch (Throwable ignored) {}
        savedFallHeight = null;
        savedParkour = null;
        savedFreeLook = null;
    }

    /**
     * Edge guard: before each step on the ground, look at the block you're about to step onto.
     * If there are 2+ empty blocks under it (an unbuilt floor, a hole, the edge of the build),
     * clip at the ledge like sneaking does, so you never walk off it.
     */
    @EventHandler
    private void onClipAtLedge(ClipAtLedgeEvent event) {
        if (!edgeGuard.get() || schem == null || mc.player == null || mc.world == null) return;
        if (flight != Flight.NONE || !mc.player.isOnGround()) return;
        if (!(pathing && PathManagers.get().isPathing())) return; // never when you're walking yourself
        Vec3d v = mc.player.getVelocity();
        double len = Math.sqrt(v.x * v.x + v.z * v.z);
        if (len < 1.0E-3) return;
        BlockPos ahead = BlockPos.ofFloored(mc.player.getX() + v.x / len * 0.6, mc.player.getY() + 0.01, mc.player.getZ() + v.z / len * 0.6);
        if (dropBelow(ahead) >= 3) event.setClip(true);
    }

    private int dropBelow(BlockPos feet) {
        int drop = 0;
        for (int i = 1; i <= 3; i++) {
            BlockPos p = feet.down(i);
            BlockState st = mc.world.getBlockState(p);
            if (!st.getCollisionShape(mc.world, p).isEmpty() || !st.getFluidState().isEmpty()) break;
            drop++;
        }
        return drop;
    }

    @SuppressWarnings("unchecked")
    private void allowBaritoneSnow() {
        try {
            Object settings = Class.forName("baritone.api.BaritoneAPI").getMethod("getSettings").invoke(null);
            Object setting = settings.getClass().getField("allowBreakAnyway").get(settings);
            java.lang.reflect.Field value = setting.getClass().getField("value");
            List<Block> list = new ArrayList<>((List<Block>) value.get(setting));
            boolean changed = false;
            for (Block b : new Block[]{Blocks.SNOW, Blocks.POWDER_SNOW}) {
                if (!list.contains(b)) { list.add(b); changed = true; }
            }
            if (changed) value.set(setting, list);
        } catch (Throwable ignored) {
            // Baritone not installed or a different version: the snow clearing below still works
        }
    }

    /** Breaks one snow layer / powder snow block around your feet and head, toward where you're walking. */
    private boolean clearSnowNearby() {
        BlockPos me = mc.player.getBlockPos();
        BlockPos best = null;
        double bestD = Double.MAX_VALUE;
        for (int dx = -1; dx <= 1; dx++) for (int dz = -1; dz <= 1; dz++) for (int dy = 0; dy <= 1; dy++) {
            BlockPos p = me.add(dx, dy, dz);
            Block b = mc.world.getBlockState(p).getBlock();
            if (!(b instanceof SnowBlock) && !(b instanceof PowderSnowBlock)) continue;
            int i = index.get(p.asLong());
            if (i >= 0 && done[i]) continue; // part of the build (a snow layer you wanted)
            double d = goal != null ? p.getSquaredDistance(goal) : 0;
            if (d < bestD) { bestD = d; best = p; }
        }
        if (best == null) return false;
        FindItemResult shovel = InvUtils.findFastestTool(mc.world.getBlockState(best));
        if (shovel.found() && shovel.isHotbar()) InvUtils.swap(shovel.slot(), false);
        BlockUtils.breakBlock(best, true);
        return true;
    }

    // Baritone stuck (snow, powder snow, a block edge): clear snow, jump, then re-path, then try flying
    private void tickUnstuck() {
        boolean walking = pathing && PathManagers.get().isPathing();
        Vec3d pos = new Vec3d(mc.player.getX(), mc.player.getY(), mc.player.getZ());
        if (!walking || lastPos == null || pos.squaredDistanceTo(lastPos) > 0.04) {
            if (!walking) unstuckTries = 0;
            lastPos = pos;
            stillTicks = 0;
            return;
        }
        ++stillTicks;
        if (stillTicks >= 10 && !brokeThisTick && clearSnowNearby()) { brokeThisTick = true; return; }
        if (stillTicks < 40) return;
        stillTicks = 0;
        unstuckTries++;
        mc.player.jump();
        if (unstuckTries >= 2 && goal != null) {
            BlockPos g = goal;
            stopBaritone();
            if (unstuckTries >= 4 && canFly()) {
                info("Stuck walking, flying instead.");
                startFlight(g);
                escapeY = mc.player.getBlockY() + 5; // climb out of the hole before heading off
                unstuckTries = 0;
            } else {
                pathTo(g);
            }
        }
    }

    private void stopBaritone() {
        if (pathing) PathManagers.get().stop();
        pathing = false;
        goal = null;
    }

    private void stopPath() {
        stopBaritone();
        // Hovering: stay where we are
        if (hoverPoint != null && mc.player.isGliding()) hoverPoint = new Vec3d(mc.player.getX(), mc.player.getY(), mc.player.getZ());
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
            if (ticks - lastWarnTick > 400) { warning("Travel mode is Elytra but you aren't wearing one, walking instead."); lastWarnTick = ticks; }
            return false;
        }
        if (elytraDurability() <= minDurability.get()) {
            if (ticks - lastWarnTick > 400) { warning("Elytra durability too low to fly, walking instead."); lastWarnTick = ticks; }
            return false;
        }
        return !mc.player.isTouchingWater() && !mc.player.isInLava();
    }

    private void startFlight(BlockPos target) {
        // ElytraFly left on makes you hover; it's only switched on for the cruise
        ElytraFly ef = Modules.get().get(ElytraFly.class);
        if (ef != null && efUserOn == null) efUserOn = ef.isActive();
        efRelease();
        efBestHoriz = Double.MAX_VALUE;
        efBestY = -Double.MAX_VALUE;
        efProgressTick = ticks;
        flyTarget = target;
        flight = Flight.TAKEOFF;
        flyTicks = 0;
        rocketCd = 0;
        cruiseY = Math.max(target.getY(), (int) mc.player.getY()) + cruiseHeight.get();
        // Keep cruising above the build so we don't fly into it
        if (schem != null) cruiseY = Math.max(cruiseY, base.getY() + maxSchematicY + 4);
    }

    /** Runs the flight. Returns true while it has control of the player. */
    private boolean tickElytra() {
        if (flight == Flight.NONE) return false;
        if (flight != Flight.CRUISE) efRelease(); // takeoff and landing are plain elytra
        flyTicks++;
        if (rocketCd > 0) rocketCd--;

        if (mc.currentScreen != null) mc.player.closeHandledScreen();

        boolean gliding = mc.player.isGliding();

        if (flight == Flight.TAKEOFF) {
            if (!wearingElytra()) { endFlight(false); return false; }
            if (gliding) {
                if (!efUsable()) fireRocket();
                flight = Flight.CRUISE;
                return true;
            }
            // Normal jump, then open the elytra once we start falling (what the vanilla client does).
            // Wait for the server to confirm before sending again: a second packet would close it.
            if (mc.player.isOnGround()) {
                if (flyTicks % 10 == 1) mc.player.jump();
            } else if (mc.player.getVelocity().y < 0 && ticks - openSentTick > 10) {
                mc.getNetworkHandler().sendPacket(new ClientCommandC2SPacket(mc.player, ClientCommandC2SPacket.Mode.START_FALL_FLYING));
                openSentTick = ticks;
            }
            if (flyTicks > 100) {
                warning("Elytra takeoff failed (roof above you?), walking for a while.");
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
            if (ticks - openSentTick > 10 && mc.player.getVelocity().y < 0 && wearingElytra()) {
                openSentTick = ticks;
                mc.getNetworkHandler().sendPacket(new ClientCommandC2SPacket(mc.player, ClientCommandC2SPacket.Mode.START_FALL_FLYING));
            }
            if (flyTicks > 20 * 240) { endFlight(true); return false; }
            return true;
        }

        double dx = flyTarget.getX() + 0.5 - mc.player.getX();
        double dz = flyTarget.getZ() + 0.5 - mc.player.getZ();
        double horiz = Math.sqrt(dx * dx + dz * dz);
        double height = mc.player.getY() - flyTarget.getY();
        float yaw = (float) (MathHelper.atan2(dz, dx) * 180 / Math.PI) - 90f;
        Vec3d vel = mc.player.getVelocity();

        if (flight == Flight.CRUISE) {
            // Start descending once the target is within a comfortable glide
            boolean climbing = escapeY != Integer.MIN_VALUE && mc.player.getY() < escapeY;
            if (!climbing) escapeY = Integer.MIN_VALUE;
            boolean ef = efUsable();
            double landAt = ef ? 3 : Math.max(10, height * 1.5); // ElytraFly can hover right over the spot
            if (!climbing && (horiz < landAt || elytraDurability() <= 5 || flyTicks > 20 * 180)) {
                flight = Flight.LAND;
                efRelease();
            } else if (ef) {
                // Meteor ElytraFly does the flying; we hold the keys and point it at the target
                efTakeOver();
                double y = mc.player.getY();
                if (horiz < efBestHoriz - 1 || y > efBestY + 1) {
                    efBestHoriz = Math.min(efBestHoriz, horiz);
                    efBestY = Math.max(efBestY, y);
                    efProgressTick = ticks;
                } else if (ticks - efProgressTick > 80) {
                    warning("ElytraFly isn't moving, gliding instead.");
                    efBroken = true;
                    efRelease();
                    flight = Flight.LAND;
                    return true;
                }
                mc.player.setYaw(yaw);
                mc.player.setPitch(0);
                mc.options.forwardKey.setPressed(true);
                mc.options.jumpKey.setPressed(y < cruiseY - 2);
                mc.options.sneakKey.setPressed(y > cruiseY + 4);
                keysHeld = true;
                return true;
            } else {
                double y = mc.player.getY();
                float pitch;
                if (y < cruiseY - 2) pitch = -30f;      // climb
                else if (y > cruiseY + 4) pitch = 15f;  // drop back down
                else pitch = 0f;

                double speed = vel.horizontalLength();
                if ((y < cruiseY - 2 || speed < 0.9) && rocketCd <= 0) fireRocket();

                mc.player.setYaw(yaw);
                mc.player.setPitch(pitch);
                return true;
            }
        }

        // Right above the target and low: cancel the glide and drop the last bit (idea from the
        // Elytra Control mod). Sending START_FALL_FLYING while gliding makes the server stop it.
        if (horiz < 2.5 && height >= -0.5 && height <= 2 && vel.y > -0.5) {
            mc.player.stopGliding();
            mc.getNetworkHandler().sendPacket(new ClientCommandC2SPacket(mc.player, ClientCommandC2SPacket.Mode.START_FALL_FLYING));
            if (debug.get()) info("[debug] landed at %s", mc.player.getBlockPos().toShortString());
            endFlight(false);
            return false;
        }

        // LAND: glide at the target without rockets. Gliding only resets fall damage while
        // sinking slower than 0.5 blocks/tick, so pull up whenever we drop faster than that.
        float pitch = (float) Math.toDegrees(Math.atan2(Math.max(height, 0), Math.max(horiz, 0.1)));
        pitch = MathHelper.clamp(pitch, 10f, 40f);
        if (vel.y < -0.45) pitch = -8f;
        if (horiz < 2 && height > 3) pitch = vel.y < -0.45 ? -8f : 25f; // overhead: spiral down gently
        mc.player.setYaw(yaw);
        mc.player.setPitch(pitch);
        return true;
    }

    private boolean efUsable() {
        return false; // Sky Builder flies with its own elytra autopilot only
    }

    /**
     * Turns on Meteor's ElytraFly for the cruise: no fireworks (its own firework autopilot is switched off too),
     * and Vanilla mode if it was in Pitch40/Bounce, since those steer by themselves. Everything is put back afterwards.
     */
    private void efTakeOver() {
        ElytraFly ef = Modules.get().get(ElytraFly.class);
        if (!efSaved) {
            efPrevFireworks = ef.useFireworks.get();
            efPrevAutopilot = ef.autoPilot.get();
            efPrevMode = ef.flightMode.get();
            efSaved = true;
            if (efPrevFireworks) ef.useFireworks.set(false);
            if (efPrevAutopilot) ef.autoPilot.set(false);
            if (efPrevMode != ElytraFlightModes.Vanilla) ef.flightMode.set(ElytraFlightModes.Vanilla);
        }
        if (!ef.isActive()) ef.toggle();
        efOurs = true;
    }

    private void efRestoreUser() {
        if (efUserOn == null) return;
        ElytraFly ef = Modules.get().get(ElytraFly.class);
        if (ef != null && ef.isActive() != efUserOn) ef.toggle();
        efUserOn = null;
    }

    /** Lets go of the movement keys and turns ElytraFly back off if we turned it on. */
    private void efRelease() {
        if (keysHeld) {
            mc.options.forwardKey.setPressed(false);
            mc.options.jumpKey.setPressed(false);
            mc.options.sneakKey.setPressed(false);
            keysHeld = false;
        }
        ElytraFly ef = (efOurs || efSaved || efUserOn != null) ? Modules.get().get(ElytraFly.class) : null;
        if (efOurs || efUserOn != null) {
            if (ef != null && ef.isActive()) ef.toggle();
            efOurs = false;
        }
        if (efSaved) {
            if (ef != null) {
                if (ef.useFireworks.get() != efPrevFireworks) ef.useFireworks.set(efPrevFireworks);
                if (ef.autoPilot.get() != efPrevAutopilot) ef.autoPilot.set(efPrevAutopilot);
                if (ef.flightMode.get() != efPrevMode) ef.flightMode.set(efPrevMode);
            }
            efSaved = false;
        }
    }

    private void endFlight(boolean blockElytra) {
        efRelease();
        efRestoreUser();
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
        warnedNoRockets = false;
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
            if (ticks - lastWarnTick > 200) {
                warning("Out of %s and no supply chest is set. Give me the items, or set supply-chest.", names(missingItems));
                lastWarnTick = ticks;
            }
            missingItems.clear();
            return;
        }
        refillFor.clear();
        refillFor.addAll(missingItems);
        missingItems.clear();
        info("Refilling: out of %s.", names(refillFor));
        beginTrip();
    }

    private void beginTrip() {
        computeNeeded();
        boxesThisTrip = 0;
        warnedChestFull = false;
        badSpots.clear();
        personalBoxes.clear();
        for (int i = 0; i < 36; i++) {
            ItemStack st = mc.player.getInventory().getStack(i);
            if (Utils.isShulker(st.getItem())) personalBoxes.add(st.copy());
        }
        stopPath();
        setState(State.GOTO_CHEST);
    }

    // Everything the rest of the build needs, minus what we carry (only done on refill, not every tick)
    private void computeNeeded() {
        needed.clear();
        for (int i = 0; i < schem.size; i++) {
            if (!done[i]) needed.merge(schem.item[i], Schematic.isDoubleSlab(schem.state[i]) ? 2 : 1, Integer::sum);
        }
        for (Map.Entry<Item, Integer> e : needed.entrySet()) {
            e.setValue(Math.max(0, e.getValue() - InvUtils.find(e.getKey()).count()));
        }
        // Flight supplies
        if (travel.get() == Travel.Elytra) {
            if (!efUsable()) topUp(Items.FIREWORK_ROCKET, rocketReserve.get());
            if (autoMend.get()) topUp(Items.EXPERIENCE_BOTTLE, xpReserve.get());
        }
        needed.values().removeIf(v -> v <= 0);
    }

    private void topUp(Item item, int reserve) {
        int want = reserve - InvUtils.find(item).count();
        if (want > 0) needed.merge(item, want, Integer::sum);
    }

    private boolean stillNeeded() {
        for (int v : needed.values()) if (v > 0) return true;
        return false;
    }

    /** Ends a refill trip and goes back to building. */
    private void finishTrip() {
        boolean got = refillFor.isEmpty();
        for (Item it : refillFor) {
            if (unavailable.contains(it) || InvUtils.find(it).count() > 0) { got = true; break; }
        }
        failedRefills = got ? 0 : failedRefills + 1;
        if (failedRefills >= 3) {
            error("Refilling failed 3 times in a row (out of %s). Check the chest, then toggle the module.", names(refillFor));
            setState(State.STUCK);
            return;
        }
        boxPos = null;
        cursor = 0;
        cursorStuck = 0;
        setState(State.BUILDING);
    }

    private boolean nearChest() {
        return mc.player.getEyePos().squaredDistanceTo(Vec3d.ofCenter(chest.get())) < 16;
    }

    private void openBlock(BlockPos pos) {
        Vec3d hit = Vec3d.ofCenter(pos).add(0, 0.5, 0);
        BlockHitResult bhr = new BlockHitResult(hit, Direction.UP, pos, false);
        Rotations.rotate(Rotations.getYaw(hit), Rotations.getPitch(hit), 60, () -> BlockUtils.interact(bhr, Hand.MAIN_HAND, true));
    }

    // Waiting for items that weren't in the chest: look again every minute
    private void tickStuck() {
        if (recheckAt <= 0 || ticks < recheckAt) return;
        recheckAt = 0;
        unavailable.clear();
        pass = 0;
        failedRefills = 0;
        for (int i = 0; i < schem.size; i++) if (retryAt[i] == SKIP) retryAt[i] = 0;
        cursor = 0;
        setState(State.BUILDING);
    }

    private boolean isContainer(BlockPos pos) {
        Block b = mc.world.getBlockState(pos).getBlock();
        return b instanceof ChestBlock || b instanceof BarrelBlock || b instanceof EnderChestBlock;
    }

    private boolean checkChestBlock() {
        BlockPos c = chest.get();
        if (!mc.world.isChunkLoaded(c.getX() >> 4, c.getZ() >> 4) || isContainer(c)) return true;
        error("supply-chest %s is %s, not a chest. Fix the coordinates (or look at the chest and re-enable with supply-chest at 0,0,0).",
            c.toShortString(), Registries.BLOCK.getId(mc.world.getBlockState(c).getBlock()).getPath());
        if (mc.currentScreen != null) mc.player.closeHandledScreen();
        stopPath();
        setState(State.STUCK);
        return false;
    }

    private void tickGotoChest() {
        if (!checkChestBlock()) return;
        if (!nearChest()) {
            pathTo(chest.get());
            if (stateTicks > 0 && stateTicks % 200 == 0 && !isTravelling()) {
                warning("Can't get to the supply chest at %s (%d blocks away). Walk closer, or check Baritone / the coordinates.",
                    chest.get().toShortString(), (int) Math.sqrt(mc.player.getBlockPos().getSquaredDistance(chest.get())));
            }
            return;
        }
        stopPath();
        if (chestHandler() == null) openBlock(chest.get());
        setState(state == State.RETURN_CHEST ? State.DEPOSIT : State.OPEN_CHEST);
    }

    /** Waits for the chest screen, re-clicking it. Returns the handler once open and synced, else null. */
    private ScreenHandler waitForChest() {
        ScreenHandler h = chestHandler();
        if (h == null) {
            if (!checkChestBlock()) return null;
            if (stateTicks % 20 == 0) openBlock(chest.get());
            if (stateTicks == 120) {
                error("Couldn't open the supply chest at %s. Make sure there's no block on top of it and you can reach it.", chest.get().toShortString());
                setState(State.STUCK);
            }
            return null;
        }
        return stateTicks < 6 ? null : h; // let the slots sync
    }

    private ScreenHandler chestHandler() {
        ScreenHandler h = mc.player.currentScreenHandler;
        return h instanceof GenericContainerScreenHandler ? h : null;
    }

    private int containerSlots(ScreenHandler h) {
        return ((GenericContainerScreenHandler) h).getRows() * 9;
    }

    /** Shift-clicks shulkers from our inventory into the open chest. Returns clicks used. */
    private int depositShulkers(ScreenHandler h) {
        int n = containerSlots(h);
        boolean space = false;
        for (int s = 0; s < n; s++) if (h.getSlot(s).getStack().isEmpty()) { space = true; break; }

        List<ItemStack> personal = new ArrayList<>(personalBoxes);
        int clicks = 0;
        for (int s = n; s < h.slots.size() && clicks < clicksPerTick.get(); s++) {
            ItemStack st = h.getSlot(s).getStack();
            if (!Utils.isShulker(st.getItem())) continue;
            if (removeMatch(personal, st)) continue; // one of yours: keep it
            if (!space) {
                if (!warnedChestFull) { warning("The supply chest is full, keeping the shulker in your inventory."); warnedChestFull = true; }
                return 0;
            }
            InvUtils.shiftClick().slotId(s);
            clicks++;
        }
        return clicks;
    }

    private static boolean removeMatch(List<ItemStack> list, ItemStack st) {
        for (int i = 0; i < list.size(); i++) {
            if (ItemStack.areItemsAndComponentsEqual(list.get(i), st)) { list.remove(i); return true; }
        }
        return false;
    }

    private void tickOpenChest() {
        ScreenHandler h = waitForChest();
        if (h == null) return;

        // Put back any shulkers still in our inventory first
        if (depositShulkers(h) > 0) return;

        if (freeSlots() <= keepFree.get()) {
            warning("Inventory is full, can't unpack a shulker. Clear some slots.");
            mc.player.closeHandledScreen();
            finishTrip();
            return;
        }

        int n = containerSlots(h);
        Set<Item> inChest = new HashSet<>();

        // Loose items in the chest (not in a shulker): take what we need straight out
        int clicks = 0;
        for (int s = 0; s < n && clicks < clicksPerTick.get(); s++) {
            ItemStack st = h.getSlot(s).getStack();
            if (st.isEmpty() || Utils.isShulker(st.getItem())) continue;
            inChest.add(st.getItem());
            Integer need = needed.get(st.getItem());
            if (need == null || need <= 0 || freeSlots() <= keepFree.get()) continue;
            Item it = st.getItem();
            int count = st.getCount();
            InvUtils.shiftClick().slotId(s);
            needed.put(it, need - count);
            clicks++;
        }
        if (clicks > 0) return;
        if (refillFor.stream().anyMatch(it -> InvUtils.find(it).count() > 0)) refillFor.removeIf(it -> InvUtils.find(it).count() > 0);

        // Scan every shulker's contents and pick the best one
        int best = -1, bestScore = 0, boxes = 0, firstMissing = -1, firstAny = -1;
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
                inChest.add(c.getItem());
                Integer need = needed.get(c.getItem());
                if (need == null || need <= 0) continue;
                score += Math.min(need, c.getCount());
                if (refillFor.contains(c.getItem())) hasMissing = true;
            }
            if (score > 0 && firstAny < 0) firstAny = s;
            if (hasMissing && firstMissing < 0) firstMissing = s;
            if (hasMissing) score += 100000; // first grab the boxes with the blocks we ran out of
            if (score > bestScore) { bestScore = score; best = s; }
        }
        // First: the first box (in chest order) with something useful, preferring one with a block we ran out of
        if (pickMode.get() == Pick.First) best = firstMissing >= 0 ? firstMissing : firstAny;

        // Blocks we ran out of that no shulker has: skip them and build everything else
        if (boxesThisTrip == 0) {
            List<Item> none = new ArrayList<>();
            for (Item it : refillFor) if (!inChest.contains(it) && InvUtils.find(it).count() <= 0) none.add(it);
            if (!none.isEmpty()) {
                unavailable.addAll(none);
                for (Item it : none) needed.remove(it);
                warning("No shulker in the chest has %s (%d shulkers checked). Building the rest without it.", names(none), boxes);
            }
        }

        if (best < 0) {
            mc.player.closeHandledScreen();
            finishTrip();
            return;
        }

        takenBox = h.getSlot(best).getStack().copy();
        InvUtils.shiftClick().slotId(best);
        boxesThisTrip++;
        mc.player.closeHandledScreen();
        boxPos = null;
        setState(State.PLACE_BOX);
    }

    private int shulkerCount() {
        return InvUtils.find(st -> Utils.isShulker(st.getItem())).count();
    }

    private void tickPlaceBox() {
        if (stateTicks < 3) return;
        FindItemResult box = InvUtils.find(st -> Utils.isShulker(st.getItem()) && ItemStack.areItemsAndComponentsEqual(st, takenBox));
        if (!box.found()) {
            if (stateTicks > 20) finishTrip(); // the take didn't go through
            return;
        }
        if (!box.isHotbar()) {
            if (!movedThisTick) { InvUtils.move().from(box.slot()).toHotbar(hotbarSlot.get() - 1); movedThisTick = true; }
            return;
        }

        if (boxPos != null && mc.world.getBlockState(boxPos).getBlock() instanceof ShulkerBoxBlock) {
            setState(State.OPEN_BOX);
            return;
        }
        if (boxPos != null && stateTicks % 40 == 0) {
            if (debug.get()) info("[debug] shulker won't place at %s, trying another spot", boxPos.toShortString());
            badSpots.add(boxPos);
            boxPos = null;
        }
        if (boxPos == null) boxPos = findBoxSpot();
        if (boxPos == null) {
            error("No free spot next to you to place a shulker (needs a solid floor and 2 air blocks).");
            setState(State.RETURN_CHEST);
            return;
        }
        if (stateTicks % 5 == 0) {
            // Always on top of the floor block, so the box opens upwards into the free air
            Vec3d hit = Vec3d.ofCenter(boxPos).add(0, -0.5, 0);
            use(box, new BlockHitResult(hit, Direction.UP, boxPos.down(), false), Rotations.getYaw(hit), Rotations.getPitch(hit), true);
        }
    }

    private BlockPos findBoxSpot() {
        BlockPos me = mc.player.getBlockPos();
        for (int r = 1; r <= 3; r++) {
            for (int dx = -r; dx <= r; dx++) for (int dz = -r; dz <= r; dz++) for (int dy = -1; dy <= 1; dy++) {
                if (Math.max(Math.abs(dx), Math.abs(dz)) != r) continue; // ring at distance r
                BlockPos p = me.add(dx, dy, dz);
                if (badSpots.contains(p) || p.equals(chest.get()) || p.up().equals(chest.get()) || index.containsKey(p.asLong()) || index.containsKey(p.up().asLong())) continue;
                BlockState below = mc.world.getBlockState(p.down());
                if (mc.world.getBlockState(p).isAir() && mc.world.getBlockState(p.up()).isAir()
                    && below.isSolidBlock(mc.world, p.down()) && !BlockUtils.isClickable(below.getBlock())
                    && mc.player.getEyePos().squaredDistanceTo(Vec3d.ofCenter(p)) < 20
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
        if (!(h instanceof ShulkerBoxScreenHandler)) { toBreakBox(); return; }
        if (stateTicks < 4) return;

        int clicks = 0;
        for (int s = 0; s < 27 && clicks < clicksPerTick.get(); s++) {
            ItemStack st = h.getSlot(s).getStack();
            if (st.isEmpty()) continue;
            Integer need = needed.get(st.getItem());
            // First mode: take every block in the box the build uses, so it builds with what's in it
            boolean want = (need != null && need > 0) || (pickMode.get() == Pick.First && buildItems.contains(st.getItem()));
            if (!want) continue;
            if (freeSlots() <= keepFree.get()) {
                if (lootTaken == 0) warning("Inventory is full, couldn't take anything from the shulker. Clear some slots (keep-free-slots is %d).", keepFree.get());
                break;
            }
            // Read item/count before clicking: the click empties this stack client-side
            Item it = st.getItem();
            int count = st.getCount();
            InvUtils.shiftClick().slotId(s);
            needed.put(it, (need == null ? 0 : need) - count);
            clicks++;
            lootTaken++;
        }
        if (clicks == 0) {
            if (debug.get()) info("[debug] took %d stacks from the shulker", lootTaken);
            lootTaken = 0;
            mc.player.closeHandledScreen();
            toBreakBox();
        }
    }

    private void toBreakBox() {
        shulkersBefore = shulkerCount();
        setState(State.BREAK_BOX);
    }

    private static String itemName(Item item) {
        return item == null ? "?" : Registries.ITEM.getId(item).getPath();
    }

    private static String names(Collection<Item> items) {
        if (items.isEmpty()) return "nothing";
        String s = items.stream().limit(6).map(SkyBuilder::itemName).collect(Collectors.joining(", "));
        return items.size() > 6 ? s + " and " + (items.size() - 6) + " more" : s;
    }

    private int freeSlots() {
        int free = 0;
        for (int i = 0; i < 36; i++) if (mc.player.getInventory().getStack(i).isEmpty()) free++;
        return free;
    }

    private void tickBreakBox() {
        if (mc.currentScreen != null) { mc.player.closeHandledScreen(); return; }
        BlockState st = mc.world.getBlockState(boxPos);
        if (!(st.getBlock() instanceof ShulkerBoxBlock)) { setState(State.COLLECT); return; }
        FindItemResult tool = InvUtils.findFastestTool(st);
        if (tool.found() && tool.isHotbar()) InvUtils.swap(tool.slot(), false);
        BlockUtils.breakBlock(boxPos, true);
    }

    // Waits until the broken shulker is actually back in the inventory, so it's never left on the ground
    private void tickCollect() {
        if (shulkerCount() > shulkersBefore) {
            stopPath();
            setState(State.RETURN_CHEST);
            return;
        }
        ItemEntity drop = null;
        double bestD = 64;
        for (Entity e : mc.world.getEntities()) {
            if (e instanceof ItemEntity ie && Utils.isShulker(ie.getStack().getItem())) {
                double d = ie.squaredDistanceTo(Vec3d.ofCenter(boxPos));
                if (d < bestD) { bestD = d; drop = ie; }
            }
        }
        if (drop == null) {
            if (stateTicks > 40) {
                warning("Couldn't find the shulker after breaking it.");
                stopPath();
                setState(State.RETURN_CHEST);
            }
            return;
        }
        if (stateTicks > 200) {
            warning("Couldn't pick up the shulker at %s.", drop.getBlockPos().toShortString());
            stopPath();
            setState(State.RETURN_CHEST);
            return;
        }
        if (mc.player.squaredDistanceTo(drop) > 1) pathTo(drop.getBlockPos());
    }

    private void tickDeposit() {
        ScreenHandler h = waitForChest();
        if (h == null) return;

        if (depositShulkers(h) > 0) return;

        // Room for more and still short of something: grab the next box on the same trip
        if (boxesThisTrip < maxBoxes.get() && freeSlots() > keepFree.get() + 1 && stillNeeded()) {
            setState(State.OPEN_CHEST);
            return;
        }
        mc.player.closeHandledScreen();
        finishTrip();
    }
}
