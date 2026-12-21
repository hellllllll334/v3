package com.sky.treefinder.commands;

import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.sky.treefinder.TreeScanner;
import meteordevelopment.meteorclient.commands.Command;
import meteordevelopment.meteorclient.utils.Utils;
import net.minecraft.command.CommandSource;
import net.minecraft.entity.Entity;
import net.minecraft.entity.decoration.DisplayEntity;
import net.minecraft.world.chunk.Chunk;

import java.util.ArrayList;
import java.util.List;

/** .treescan - shows what the detector sees in the loaded chunks, to tune it next to a real tree. */
public class TreeScanCommand extends Command {
    public TreeScanCommand() {
        super("treescan", "Shows what the Christmas tree detector sees around you.");
    }

    @Override
    public void build(LiteralArgumentBuilder<CommandSource> builder) {
        builder.executes(c -> {
            if (mc.world == null || mc.player == null) return SINGLE_SUCCESS;

            TreeScanner scanner = new TreeScanner();
            List<Chunk> loaded = new ArrayList<>();
            for (Chunk chunk : Utils.chunks()) {
                loaded.add(chunk);
                scanner.scan(chunk);
            }
            TreeScanner.Stats best = null;
            for (Chunk chunk : loaded) {
                TreeScanner.Stats s = scanner.around(chunk.getPos().x, chunk.getPos().z);
                if (best == null || s.decor > best.decor) best = s;
            }

            int displays = 0;
            for (Entity e : mc.world.getEntities()) if (e instanceof DisplayEntity) displays++;

            if (best == null || best.decor == 0) info("No decorated leaves in %s loaded chunks. Display entities: %s.", loaded.size(), displays);
            else info("Best spot: %s %s %s. Leaves %s, decorations %s, height %s. Display entities nearby: %s.",
                best.x(), best.y(), best.z(), best.leaves, best.decor, best.height(), displays);
            return SINGLE_SUCCESS;
        });
    }
}
