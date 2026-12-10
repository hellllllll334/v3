package com.sky.builder.commands;

import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.sky.builder.PanelClient;
import com.sky.builder.modules.PanelLink;
import meteordevelopment.meteorclient.commands.Command;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.utils.player.ChatUtils;
import net.minecraft.block.BarrelBlock;
import net.minecraft.block.Block;
import net.minecraft.block.ChestBlock;
import net.minecraft.block.ShulkerBoxBlock;
import net.minecraft.command.CommandSource;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;

/**
 * .panel refill     - the chest you're looking at becomes the panel's refill chest
 * .panel elytra     - ... the elytra chest
 * .panel placement  - send your Litematica placement now
 * .panel come       - every bot comes to you
 */
public class PanelCommand extends Command {
    public PanelCommand() {
        super("panel", "Send coords to your 6b6t Builder Panel: .panel refill, .panel elytra, .panel placement, .panel come");
    }

    @Override
    public void build(LiteralArgumentBuilder<CommandSource> builder) {
        builder.then(literal("refill").executes(c -> { chest("refill"); return SINGLE_SUCCESS; }));
        builder.then(literal("elytra").executes(c -> { chest("elytra"); return SINGLE_SUCCESS; }));
        builder.then(literal("placement").executes(c -> { placement(); return SINGLE_SUCCESS; }));
        builder.then(literal("come").executes(c -> { come(); return SINGLE_SUCCESS; }));
        builder.executes(c -> {
            tell("Look at a chest and type .panel refill or .panel elytra. Also: .panel placement (send your Litematica placement), .panel come (bring the bots to you).");
            return SINGLE_SUCCESS;
        });
    }

    private static int port() {
        PanelLink link = Modules.get().get(PanelLink.class);
        return link != null ? link.port() : 4050;
    }

    private void chest(String which) {
        HitResult hit = mc.crosshairTarget;
        if (mc.world == null || !(hit instanceof BlockHitResult bhr) || hit.getType() != HitResult.Type.BLOCK) {
            fail("Look at the " + which + " chest first (within reach), then type .panel " + which + ".");
            return;
        }
        BlockPos pos = bhr.getBlockPos();
        Block block = mc.world.getBlockState(pos).getBlock();
        if (!(block instanceof ChestBlock || block instanceof BarrelBlock || block instanceof ShulkerBoxBlock)) {
            fail("That's " + block.getName().getString() + ", not a chest or barrel.");
            return;
        }
        String json = "{\"type\":\"chest\",\"which\":\"" + which + "\",\"x\":" + pos.getX() + ",\"y\":" + pos.getY() + ",\"z\":" + pos.getZ() + "}";
        PanelClient.send(port(), json).whenComplete((reply, err) -> mc.execute(() -> answer(reply, err)));
    }

    private void placement() {
        String json;
        try { json = PanelLink.placementJson(); } catch (ReflectiveOperationException | RuntimeException e) { fail("Couldn't read Litematica: " + e.getMessage()); return; }
        if (json == null) { fail("No Litematica placement loaded (or its schematic was never saved to a file)."); return; }
        PanelClient.send(port(), json).whenComplete((reply, err) -> mc.execute(() -> {
            if (err == null && PanelClient.ok(reply) && reply.contains("\"same\":true")) tell("The panel already has this placement.");
            else answer(reply, err);
        }));
    }

    private void come() {
        PanelClient.post(port(), "/api/come", "{}").whenComplete((reply, err) -> mc.execute(() -> {
            if (err != null) { offline(); return; }
            String e = PanelClient.field(reply, "error");
            if (e != null) { fail(e); return; }
            int n = PanelClient.number(reply, "bots");
            tell(n > 0 ? "Sending " + n + " bot" + (n == 1 ? "" : "s") + " to you." : "No bots are in game right now.");
        }));
    }

    private void answer(String reply, Throwable err) {
        if (err != null) { offline(); return; }
        String e = PanelClient.field(reply, "error"), m = PanelClient.field(reply, "message");
        if (e != null) fail(e);
        else tell(m != null ? m : "Sent.");
    }

    private void offline() {
        fail("Can't reach the Builder Panel on port " + port() + ". Is it open? (change the port in the panel-link module)");
    }

    private static void tell(String msg) { ChatUtils.infoPrefix("Panel", "%s", msg); }
    private static void fail(String msg) { ChatUtils.errorPrefix("Panel", "%s", msg); }
}
