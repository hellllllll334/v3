package com.sky.builder.modules;

import com.sky.builder.SkyBuilderAddon;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.pathing.PathManagers;
import meteordevelopment.meteorclient.settings.*;
import meteordevelopment.meteorclient.systems.friends.Friends;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.utils.player.ChatUtils;
import meteordevelopment.meteorclient.utils.player.FindItemResult;
import meteordevelopment.meteorclient.utils.player.InvUtils;
import meteordevelopment.meteorclient.utils.player.Rotations;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.entity.effect.StatusEffects;
import net.minecraft.entity.player.PlayerEntity;
import net.minecraft.item.Item;
import net.minecraft.item.Items;
import net.minecraft.util.Hand;
import net.minecraft.util.math.MathHelper;
import net.minecraft.util.math.Vec3d;

import java.util.*;

/**
 * CrystalBot: an automatic crystal PvP "brain" that drives Meteor's own combat modules.
 *
 * It picks a target, walks or pearls to them, turns on Crystal Aura / Surround / Auto Trap
 * when close, keeps a safe distance, strafes, eats gapples when low and can pearl away
 * (or log out) when it is about to lose. Meteor modules do the actual crystal placing and
 * breaking, so tune Crystal Aura itself for damage, speed and anti-cheat.
 */
public class CrystalBot extends Module {
    public enum State { IDLE, CHASE, FIGHT, HEAL, ESCAPE }
    public enum Priority { CLOSEST, LOWEST_HEALTH, LEAST_ARMOR }
    public enum Panic { NOTHING, PEARL_AWAY, DISCONNECT }

    private final SettingGroup sgTarget = settings.getDefaultGroup();
    private final SettingGroup sgMove = settings.createGroup("Movement");
    private final SettingGroup sgFight = settings.createGroup("Fight");
    private final SettingGroup sgSurvive = settings.createGroup("Survival");
    private final SettingGroup sgModules = settings.createGroup("Meteor Modules");

    // Targeting
    private final Setting<Double> targetRange = sgTarget.add(new DoubleSetting.Builder()
        .name("target-range").description("How far away to look for players to fight.")
        .defaultValue(48).min(5).sliderRange(10, 128).build());
    private final Setting<Priority> priority = sgTarget.add(new EnumSetting.Builder<Priority>()
        .name("priority").description("Who to go for when several players are around.")
        .defaultValue(Priority.CLOSEST).build());
    private final Setting<Boolean> ignoreNaked = sgTarget.add(new BoolSetting.Builder()
        .name("ignore-naked").description("Don't attack players with no armor (new spawns).")
        .defaultValue(false).build());
    private final Setting<Boolean> stickyTarget = sgTarget.add(new BoolSetting.Builder()
        .name("sticky-target").description("Keep the same target until they die or leave range.")
        .defaultValue(true).build());
    private final Setting<Boolean> ezMessage = sgTarget.add(new BoolSetting.Builder()
        .name("kill-message").description("Say something in chat after a kill.")
        .defaultValue(false).build());
    private final Setting<String> ezText = sgTarget.add(new StringSetting.Builder()
        .name("kill-text").description("{name} is replaced with the player you killed.")
        .defaultValue("gg {name}, Sky Client on top").visible(ezMessage::get).build());

    // Movement
    private final Setting<Boolean> chase = sgMove.add(new BoolSetting.Builder()
        .name("chase").description("Walk towards the target when they're out of fighting range.")
        .defaultValue(true).build());
    private final Setting<Boolean> usePathing = sgMove.add(new BoolSetting.Builder()
        .name("use-baritone").description("Use Baritone to path to the target if it's installed, otherwise walk straight.")
        .defaultValue(true).visible(chase::get).build());
    private final Setting<Boolean> sprint = sgMove.add(new BoolSetting.Builder()
        .name("sprint").description("Sprint while chasing.")
        .defaultValue(true).visible(chase::get).build());
    private final Setting<Boolean> pearlChase = sgMove.add(new BoolSetting.Builder()
        .name("pearl-to-target").description("Throw ender pearls to close long gaps.")
        .defaultValue(true).build());
    private final Setting<Double> pearlMin = sgMove.add(new DoubleSetting.Builder()
        .name("pearl-min-distance").description("Only pearl when the target is further than this.")
        .defaultValue(18).min(8).sliderRange(8, 40).visible(pearlChase::get).build());
    private final Setting<Double> pearlMax = sgMove.add(new DoubleSetting.Builder()
        .name("pearl-max-distance").description("Don't pearl at targets further than this.")
        .defaultValue(40).min(10).sliderRange(10, 60).visible(pearlChase::get).build());

    // Fight
    private final Setting<Double> fightRange = sgFight.add(new DoubleSetting.Builder()
        .name("fight-range").description("Stop chasing and start crystalling at this distance.")
        .defaultValue(5.5).min(2).sliderRange(3, 8).build());
    private final Setting<Double> minDistance = sgFight.add(new DoubleSetting.Builder()
        .name("min-distance").description("Back off if the target gets closer than this (crystals hurt you too).")
        .defaultValue(2.5).min(0).sliderRange(0, 5).build());
    private final Setting<Boolean> strafe = sgFight.add(new BoolSetting.Builder()
        .name("strafe").description("Strafe side to side while fighting so you're harder to hit. Turns Surround off.")
        .defaultValue(false).build());
    private final Setting<Integer> strafeTicks = sgFight.add(new IntSetting.Builder()
        .name("strafe-switch-ticks").description("How often to change strafe direction.")
        .defaultValue(12).min(4).sliderRange(4, 40).visible(strafe::get).build());
    private final Setting<Boolean> lookAtTarget = sgFight.add(new BoolSetting.Builder()
        .name("look-at-target").description("Turn to face the target.")
        .defaultValue(true).build());

    // Survival
    private final Setting<Boolean> autoGap = sgSurvive.add(new BoolSetting.Builder()
        .name("eat-gapples").description("Eat enchanted golden apples when low.")
        .defaultValue(true).build());
    private final Setting<Double> gapHealth = sgSurvive.add(new DoubleSetting.Builder()
        .name("gapple-health").description("Eat when health + absorption is at or below this.")
        .defaultValue(14).min(1).sliderRange(1, 36).visible(autoGap::get).build());
    private final Setting<Boolean> normalGaps = sgSurvive.add(new BoolSetting.Builder()
        .name("use-normal-gapples").description("Fall back to normal golden apples if you're out of god apples.")
        .defaultValue(true).visible(autoGap::get).build());
    private final Setting<Integer> gapSlot = sgSurvive.add(new IntSetting.Builder()
        .name("gapple-hotbar-slot").description("Hotbar slot to move gapples into if they're only in your inventory.")
        .defaultValue(8).range(1, 9).sliderRange(1, 9).visible(autoGap::get).build());
    private final Setting<Panic> panic = sgSurvive.add(new EnumSetting.Builder<Panic>()
        .name("panic-action").description("What to do when you're out of totems and about to die.")
        .defaultValue(Panic.PEARL_AWAY).build());
    private final Setting<Double> panicHealth = sgSurvive.add(new DoubleSetting.Builder()
        .name("panic-health").description("Health + absorption to panic at (only with no totems left).")
        .defaultValue(8).min(1).sliderRange(1, 20).visible(() -> panic.get() != Panic.NOTHING).build());
    private final Setting<Integer> minTotems = sgSurvive.add(new IntSetting.Builder()
        .name("min-totems-to-chase").description("Don't start new fights with fewer totems than this.")
        .defaultValue(1).min(0).sliderRange(0, 10).build());

    // Which Meteor modules to drive
    private final Setting<Boolean> mCrystal = sgModules.add(new BoolSetting.Builder()
        .name("crystal-aura").description("Turn on Crystal Aura when fighting.").defaultValue(true).build());
    private final Setting<Boolean> mSurround = sgModules.add(new BoolSetting.Builder()
        .name("surround").description("Turn on Surround when standing still in a fight.").defaultValue(true).build());
    private final Setting<Boolean> mAutoTrap = sgModules.add(new BoolSetting.Builder()
        .name("auto-trap").description("Turn on Auto Trap when fighting.").defaultValue(false).build());
    private final Setting<Boolean> mAutoCity = sgModules.add(new BoolSetting.Builder()
        .name("auto-city").description("Turn on Auto City to break the target's surround.").defaultValue(false).build());
    private final Setting<Boolean> mTotem = sgModules.add(new BoolSetting.Builder()
        .name("auto-totem").description("Keep Auto Totem on the whole time.").defaultValue(true).build());
    private final Setting<Boolean> mArmor = sgModules.add(new BoolSetting.Builder()
        .name("auto-armor").description("Keep Auto Armor on the whole time.").defaultValue(true).build());
    private final Setting<Boolean> mRespawn = sgModules.add(new BoolSetting.Builder()
        .name("auto-respawn").description("Keep Auto Respawn on so it keeps going hands-free after a death.").defaultValue(true).build());
    private final Setting<Boolean> restore = sgModules.add(new BoolSetting.Builder()
        .name("restore-on-disable").description("Turn modules this bot switched on back off when you disable it.")
        .defaultValue(true).build());

    // Runtime
    private State state = State.IDLE;
    private PlayerEntity target;
    private String lastTargetName;
    private int lastTargetSeenTicks;
    private boolean keysHeld, eating, pathing;
    private int pearlCooldown, pathTimer, strafeTimer, eatTicks, panicCooldown;
    private boolean strafeLeft;
    private final Set<Module> enabledByUs = new HashSet<>();
    private final Set<String> warnedMissing = new HashSet<>();

    public CrystalBot() {
        super(SkyBuilderAddon.PVP, "crystal-bot", "Fights for you: targets, chases, pearls, crystals with Meteor's modules, eats and escapes.");
    }

    @Override
    public void onActivate() {
        state = State.IDLE;
        target = null;
        lastTargetName = null;
        pearlCooldown = pathTimer = strafeTimer = eatTicks = panicCooldown = 0;
        enabledByUs.clear();
        warnedMissing.clear();
        if (mTotem.get()) enable("auto-totem");
        if (mArmor.get()) enable("auto-armor");
        if (mRespawn.get()) enable("auto-respawn");
        info("CrystalBot on. Totems: %d, crystals: %d, obsidian: %d, gapples: %d.",
            count(Items.TOTEM_OF_UNDYING), count(Items.END_CRYSTAL), count(Items.OBSIDIAN), count(Items.ENCHANTED_GOLDEN_APPLE));
        if (count(Items.END_CRYSTAL) == 0) warning("You have no end crystals!");
        if (count(Items.OBSIDIAN) == 0) warning("You have no obsidian, Crystal Aura can't place its own bases.");
    }

    @Override
    public void onDeactivate() {
        releaseKeys();
        stopEating();
        stopPathing();
        if (restore.get()) {
            for (Module m : enabledByUs) if (m.isActive()) m.toggle();
        }
        enabledByUs.clear();
        target = null;
    }

    @Override
    public String getInfoString() {
        if (target == null) return state.name();
        return state.name() + " " + target.getName().getString();
    }

    @EventHandler
    private void onTick(TickEvent.Pre event) {
        if (mc.player == null || mc.world == null) return;
        if (pearlCooldown > 0) pearlCooldown--;
        if (panicCooldown > 0) panicCooldown--;

        float hp = mc.player.getHealth() + mc.player.getAbsorptionAmount();
        int totems = count(Items.TOTEM_OF_UNDYING);

        checkKill();
        pickTarget(totems);

        // 1. Panic: no totems and about to die
        if (panic.get() != Panic.NOTHING && totems == 0 && hp <= panicHealth.get() && target != null) {
            setState(State.ESCAPE);
            doPanic();
            return;
        }

        // 2. Heal
        if (eating || (autoGap.get() && hp <= gapHealth.get() && !needsNoGap() && findGap() != null)) {
            setState(State.HEAL);
            releaseKeys();
            stopPathing();
            setModule("crystal-aura", false); // it would swap hotbar slots mid-bite
            if (mSurround.get()) setModule("surround", true);
            eat();
            return;
        }

        if (target == null) {
            setState(State.IDLE);
            releaseKeys();
            stopPathing();
            fightModules(false);
            return;
        }

        double dist = mc.player.distanceTo(target);
        if (lookAtTarget.get()) faceTarget();

        if (dist > fightRange.get()) {
            // 3. Chase
            setState(State.CHASE);
            fightModules(false);
            if (mCrystal.get()) setModule("crystal-aura", dist < 12); // hit them as they come in
            if (pearlChase.get() && dist >= pearlMin.get() && dist <= pearlMax.get() && pearlCooldown == 0) {
                Vec3d aim = new Vec3d(target.getX(), target.getY(), target.getZ());
                if (throwPearl(Rotations.getYaw(aim), pitchFor(aim))) pearlCooldown = 60;
            }
            if (chase.get()) walkTo();
            else releaseKeys();
        } else {
            // 4. Fight
            setState(State.FIGHT);
            stopPathing();
            fightModules(true);
            fightMovement(dist);
        }
    }

    // ---------------------------------------------------------------- targeting

    private void pickTarget(int totems) {
        if (target != null && valid(target) && stickyTarget.get()) return;
        if (target != null && !valid(target)) target = null;

        // Don't start a new fight under-geared, but finish the current one.
        if (target == null && totems < minTotems.get()) return;

        PlayerEntity best = null;
        double bestScore = Double.MAX_VALUE;
        for (PlayerEntity p : mc.world.getPlayers()) {
            if (!valid(p)) continue;
            double score = switch (priority.get()) {
                case CLOSEST -> mc.player.squaredDistanceTo(p);
                case LOWEST_HEALTH -> p.getHealth() + p.getAbsorptionAmount();
                case LEAST_ARMOR -> p.getArmor();
            };
            if (score < bestScore) { bestScore = score; best = p; }
        }
        if (best != null && best != target) {
            target = best;
            info("Target: %s (%.0f blocks).", best.getName().getString(), mc.player.distanceTo(best));
        }
    }

    private boolean valid(PlayerEntity p) {
        if (p == mc.player || p.isRemoved() || p.isDead() || p.getHealth() <= 0) return false;
        if (p.isCreative() || p.isSpectator()) return false;
        if (Friends.get().isFriend(p)) return false;
        if (ignoreNaked.get() && p.getArmor() == 0) return false;
        return mc.player.distanceTo(p) <= targetRange.get();
    }

    private void checkKill() {
        if (target != null) {
            lastTargetName = target.getName().getString();
            lastTargetSeenTicks = 0;
            boolean close = mc.player.distanceTo(target) < 12;
            if ((target.isDead() || target.getHealth() <= 0) && close) {
                info("Killed %s!", lastTargetName);
                if (ezMessage.get()) ChatUtils.sendPlayerMsg(ezText.get().replace("{name}", lastTargetName));
                target = null;
                lastTargetName = null;
            }
        }
    }

    // ---------------------------------------------------------------- movement

    private void faceTarget() {
        // Only body yaw while walking; Crystal Aura does its own rotations for placing.
        mc.player.setYaw((float) Rotations.getYaw(target));
    }

    private void walkTo() {
        boolean canPath = usePathing.get() && !"none".equals(PathManagers.get().getName());
        if (canPath) {
            releaseKeys();
            if (--pathTimer <= 0 || !PathManagers.get().isPathing()) {
                PathManagers.get().moveTo(target.getBlockPos(), false);
                pathing = true;
                pathTimer = 20;
            }
            return;
        }
        mc.player.setYaw((float) Rotations.getYaw(target));
        mc.options.forwardKey.setPressed(true);
        mc.options.backKey.setPressed(false);
        mc.options.leftKey.setPressed(false);
        mc.options.rightKey.setPressed(false);
        mc.options.sprintKey.setPressed(sprint.get());
        if (sprint.get()) mc.player.setSprinting(true);
        mc.options.jumpKey.setPressed(mc.player.horizontalCollision && mc.player.isOnGround());
        keysHeld = true;
    }

    private void fightMovement(double dist) {
        boolean tooClose = dist < minDistance.get();
        boolean moving = tooClose || strafe.get();
        mc.options.forwardKey.setPressed(false);
        mc.options.sprintKey.setPressed(false);
        mc.options.jumpKey.setPressed(false);
        mc.options.backKey.setPressed(tooClose);

        if (strafe.get()) {
            if (++strafeTimer >= strafeTicks.get()) { strafeTimer = 0; strafeLeft = !strafeLeft; }
            mc.options.leftKey.setPressed(strafeLeft);
            mc.options.rightKey.setPressed(!strafeLeft);
        } else {
            mc.options.leftKey.setPressed(false);
            mc.options.rightKey.setPressed(false);
        }
        keysHeld = true;

        // Surround only makes sense when standing still.
        if (mSurround.get()) setModule("surround", !moving && mc.player.isOnGround());
    }

    private void releaseKeys() {
        if (!keysHeld) return;
        mc.options.forwardKey.setPressed(false);
        mc.options.backKey.setPressed(false);
        mc.options.leftKey.setPressed(false);
        mc.options.rightKey.setPressed(false);
        mc.options.jumpKey.setPressed(false);
        mc.options.sprintKey.setPressed(false);
        keysHeld = false;
    }

    private void stopPathing() {
        if (pathing) {
            PathManagers.get().stop();
            pathing = false;
        }
    }

    // ---------------------------------------------------------------- pearls

    /** Simulates a pearl throw and returns the flattest pitch that lands near the target. */
    private float pitchFor(Vec3d aim) {
        Vec3d eye = mc.player.getEyePos();
        double dx = aim.x - eye.x, dz = aim.z - eye.z;
        double want = Math.sqrt(dx * dx + dz * dz);
        double targetY = aim.y;
        float best = -30;
        double bestErr = Double.MAX_VALUE;
        for (float pitch = 30; pitch >= -89; pitch -= 0.5f) {
            double rad = Math.toRadians(pitch);
            double vh = 1.5 * Math.cos(rad), vy = -1.5 * Math.sin(rad);
            double h = 0, y = eye.y - 0.1;
            for (int t = 0; t < 200; t++) {
                h += vh; y += vy;
                vh *= 0.99; vy *= 0.99; vy -= 0.03;
                if (vy < 0 && y <= targetY) break;
            }
            double err = Math.abs(h - want);
            if (err < 1.0) return pitch;
            if (err < bestErr) { bestErr = err; best = pitch; }
        }
        return best;
    }

    private boolean throwPearl(double yaw, float pitch) {
        FindItemResult pearl = InvUtils.findInHotbar(Items.ENDER_PEARL);
        if (!pearl.found()) {
            FindItemResult inv = InvUtils.find(Items.ENDER_PEARL);
            if (!inv.found()) return false;
            InvUtils.move().from(inv.slot()).toHotbar(gapSlot.get() - 1);
            return false; // throw next time once it's in the hotbar
        }
        Hand hand = pearl.isOffhand() ? Hand.OFF_HAND : Hand.MAIN_HAND;
        Rotations.rotate(yaw, pitch, 100, () -> {
            if (hand == Hand.MAIN_HAND) InvUtils.swap(pearl.slot(), true);
            mc.interactionManager.interactItem(mc.player, hand);
            if (hand == Hand.MAIN_HAND) InvUtils.swapBack();
        });
        return true;
    }

    // ---------------------------------------------------------------- healing

    private boolean needsNoGap() {
        // Already eating effects up: absorption is high and regen is ticking.
        return mc.player.hasStatusEffect(StatusEffects.REGENERATION) && mc.player.getAbsorptionAmount() >= 8;
    }

    private Item findGap() {
        if (count(Items.ENCHANTED_GOLDEN_APPLE) > 0) return Items.ENCHANTED_GOLDEN_APPLE;
        if (normalGaps.get() && count(Items.GOLDEN_APPLE) > 0) return Items.GOLDEN_APPLE;
        return null;
    }

    private void eat() {
        if (!eating) {
            Item gap = findGap();
            if (gap == null) { stopEating(); return; }
            FindItemResult hot = InvUtils.findInHotbar(gap);
            if (!hot.found()) {
                FindItemResult inv = InvUtils.find(gap);
                if (inv.found()) InvUtils.move().from(inv.slot()).toHotbar(gapSlot.get() - 1);
                return;
            }
            if (!hot.isOffhand()) InvUtils.swap(hot.slot(), true);
            eating = true;
            eatTicks = 0;
        }
        mc.options.useKey.setPressed(true);
        if (!mc.player.isUsingItem() && eatTicks == 0) {
            Hand hand = mc.player.getOffHandStack().isOf(Items.ENCHANTED_GOLDEN_APPLE) || mc.player.getOffHandStack().isOf(Items.GOLDEN_APPLE)
                ? Hand.OFF_HAND : Hand.MAIN_HAND;
            mc.interactionManager.interactItem(mc.player, hand);
        }
        eatTicks++;
        // Gapples take 32 ticks; give up after 45 in case we got interrupted.
        if ((eatTicks > 5 && !mc.player.isUsingItem()) || eatTicks > 45) stopEating();
    }

    private void stopEating() {
        if (!eating) return;
        mc.options.useKey.setPressed(false);
        InvUtils.swapBack();
        eating = false;
        eatTicks = 0;
    }

    // ---------------------------------------------------------------- panic

    private void doPanic() {
        fightModules(false);
        if (panic.get() == Panic.DISCONNECT) {
            warning("Out of totems at %.1f hp, logging out.", mc.player.getHealth() + mc.player.getAbsorptionAmount());
            mc.player.networkHandler.getConnection().disconnect(
                net.minecraft.text.Text.literal("[CrystalBot] Logged out: no totems left."));
            toggle();
            return;
        }
        if (panicCooldown > 0) return;
        double away = Rotations.getYaw(target) + 180;
        if (throwPearl(MathHelper.wrapDegrees(away), -25f)) {
            warning("Out of totems, pearling away from %s.", target.getName().getString());
            panicCooldown = 60;
            target = null;
        } else {
            // No pearls: run and eat what we can.
            mc.player.setYaw((float) away);
            mc.options.forwardKey.setPressed(true);
            mc.options.sprintKey.setPressed(true);
            mc.player.setSprinting(true);
            mc.options.jumpKey.setPressed(mc.player.horizontalCollision && mc.player.isOnGround());
            keysHeld = true;
        }
    }

    // ---------------------------------------------------------------- module control

    private void fightModules(boolean on) {
        if (mCrystal.get()) setModule("crystal-aura", on);
        if (mAutoTrap.get()) setModule("auto-trap", on);
        if (mAutoCity.get()) setModule("auto-city", on);
        if (!on && mSurround.get()) setModule("surround", false);
    }

    private void enable(String name) { setModule(name, true); }

    /** Turns a Meteor module on/off by name, only turning off ones we turned on ourselves. */
    private void setModule(String name, boolean on) {
        Module m = Modules.get().get(name);
        if (m == null) {
            if (warnedMissing.add(name)) warning("Couldn't find the Meteor module '%s', skipping it.", name);
            return;
        }
        if (on && !m.isActive()) {
            m.toggle();
            enabledByUs.add(m);
        } else if (!on && m.isActive() && enabledByUs.contains(m)) {
            m.toggle();
        }
    }

    private void setState(State s) {
        if (s != state) {
            if (state == State.HEAL && s != State.HEAL) stopEating();
            state = s;
        }
    }

    private int count(Item item) {
        int n = 0;
        var inv = mc.player.getInventory();
        for (int i = 0; i < inv.size(); i++) {
            if (inv.getStack(i).isOf(item)) n += inv.getStack(i).getCount();
        }
        return n;
    }
}
