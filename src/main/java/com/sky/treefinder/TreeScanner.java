package com.sky.treefinder;

import it.unimi.dsi.fastutil.longs.Long2ObjectOpenHashMap;
import it.unimi.dsi.fastutil.longs.LongOpenHashSet;
import net.minecraft.block.Block;
import net.minecraft.block.BlockState;
import net.minecraft.block.LeavesBlock;
import net.minecraft.registry.Registries;
import net.minecraft.util.math.ChunkPos;
import net.minecraft.world.chunk.Chunk;
import net.minecraft.world.chunk.ChunkSection;

import java.util.IdentityHashMap;
import java.util.Map;

/**
 * Looks for decorated trees in chunk data: lights, baubles and heads sitting in or next to leaves.
 * Wild trees have none of those, so a few dozen of them stacked up a tall tree stands out.
 */
public final class TreeScanner {
    private static final byte OTHER = 0, FOLIAGE = 1, DECOR = 2;

    /** What one chunk (or a 3x3 of chunks) holds. */
    public static final class Stats {
        public int leaves, decor, minY = Integer.MAX_VALUE, maxY = Integer.MIN_VALUE;
        private long sumX, sumY, sumZ;

        void add(Stats o) {
            leaves += o.leaves;
            decor += o.decor;
            minY = Math.min(minY, o.minY);
            maxY = Math.max(maxY, o.maxY);
            sumX += o.sumX;
            sumY += o.sumY;
            sumZ += o.sumZ;
        }

        public int height() { return decor == 0 ? 0 : maxY - minY + 1; }
        public int x() { return (int) Math.floorDiv(sumX, Math.max(1, decor)); }
        public int y() { return (int) Math.floorDiv(sumY, Math.max(1, decor)); }
        public int z() { return (int) Math.floorDiv(sumZ, Math.max(1, decor)); }
    }

    private final Map<Block, Byte> kinds = new IdentityHashMap<>();
    private final Long2ObjectOpenHashMap<Stats> stats = new Long2ObjectOpenHashMap<>();
    private final LongOpenHashSet scanned = new LongOpenHashSet();

    public void clear() {
        stats.clear();
        scanned.clear();
    }

    public int scannedCount() { return scanned.size(); }

    public boolean isScanned(int chunkX, int chunkZ) { return scanned.contains(ChunkPos.toLong(chunkX, chunkZ)); }

    /** Scans a chunk and returns the totals for the 3x3 chunks around it, or null if it has no decorations. */
    public Stats scan(Chunk chunk) {
        ChunkPos pos = chunk.getPos();
        long key = ChunkPos.toLong(pos.x, pos.z);
        scanned.add(key);

        Stats s = scanChunk(chunk);
        if (s.decor == 0) {
            stats.remove(key);
            return null;
        }
        stats.put(key, s);
        return around(pos.x, pos.z);
    }

    public Stats around(int chunkX, int chunkZ) {
        Stats sum = new Stats();
        for (int dx = -1; dx <= 1; dx++) {
            for (int dz = -1; dz <= 1; dz++) {
                Stats o = stats.get(ChunkPos.toLong(chunkX + dx, chunkZ + dz));
                if (o != null) sum.add(o);
            }
        }
        return sum;
    }

    private Stats scanChunk(Chunk chunk) {
        Stats s = new Stats();
        ChunkSection[] sections = chunk.getSectionArray();
        boolean[] leafy = new boolean[sections.length];
        boolean any = false;
        for (int i = 0; i < sections.length; i++) {
            leafy[i] = !sections[i].isEmpty() && sections[i].hasAny(st -> kind(st) == FOLIAGE);
            any |= leafy[i];
        }
        if (!any) return s;

        int baseX = chunk.getPos().getStartX(), baseZ = chunk.getPos().getStartZ(), bottom = chunk.getBottomY();
        for (int i = 0; i < sections.length; i++) {
            boolean near = leafy[i] || (i > 0 && leafy[i - 1]) || (i + 1 < sections.length && leafy[i + 1]);
            if (!near || sections[i].isEmpty()) continue;
            boolean hasDecor = sections[i].hasAny(st -> kind(st) == DECOR);
            if (!hasDecor && !leafy[i]) continue;

            for (int y = 0; y < 16; y++) {
                for (int z = 0; z < 16; z++) {
                    for (int x = 0; x < 16; x++) {
                        byte k = kind(sections[i].getBlockState(x, y, z));
                        if (k == FOLIAGE) s.leaves++;
                        else if (k == DECOR && touchesFoliage(sections, x, i * 16 + y, z)) {
                            int wy = bottom + i * 16 + y;
                            s.decor++;
                            s.minY = Math.min(s.minY, wy);
                            s.maxY = Math.max(s.maxY, wy);
                            s.sumX += baseX + x;
                            s.sumY += wy;
                            s.sumZ += baseZ + z;
                        }
                    }
                }
            }
        }
        return s;
    }

    /** Leaves within 2 blocks along any axis. Doesn't look into the next chunk. */
    private boolean touchesFoliage(ChunkSection[] sections, int x, int y, int z) {
        for (int d = 1; d <= 2; d++) {
            if (foliageAt(sections, x + d, y, z) || foliageAt(sections, x - d, y, z)
                || foliageAt(sections, x, y + d, z) || foliageAt(sections, x, y - d, z)
                || foliageAt(sections, x, y, z + d) || foliageAt(sections, x, y, z - d)) return true;
        }
        return false;
    }

    private boolean foliageAt(ChunkSection[] sections, int x, int y, int z) {
        if (x < 0 || x > 15 || z < 0 || z > 15 || y < 0 || y >= sections.length * 16) return false;
        return kind(sections[y >> 4].getBlockState(x, y & 15, z)) == FOLIAGE;
    }

    private byte kind(BlockState state) {
        Block block = state.getBlock();
        Byte k = kinds.get(block);
        if (k == null) {
            k = classify(block, Registries.BLOCK.getId(block).getPath());
            kinds.put(block, k);
        }
        return k;
    }

    private static byte classify(Block block, String id) {
        if (block instanceof LeavesBlock) return FOLIAGE;
        switch (id) {
            case "green_wool", "green_concrete", "green_concrete_powder", "green_terracotta" -> { return FOLIAGE; }
            case "end_rod", "glowstone", "shroomlight", "redstone_lamp", "beacon", "jack_o_lantern",
                 "gold_block", "raw_gold_block", "redstone_block", "diamond_block", "emerald_block", "lapis_block" -> { return DECOR; }
            default -> { }
        }
        if (id.endsWith("lantern") || id.endsWith("_froglight") || id.endsWith("candle") || id.endsWith("copper_bulb")
            || id.endsWith("_wool") || id.endsWith("_concrete") || id.endsWith("_glazed_terracotta") || id.endsWith("shulker_box")
            || id.endsWith("_stained_glass") || id.endsWith("_stained_glass_pane")
            || id.endsWith("_head") || id.endsWith("_skull")) return DECOR;
        return OTHER;
    }
}
