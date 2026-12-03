package com.sky.builder;

import net.minecraft.block.Block;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.block.SlabBlock;
import net.minecraft.block.enums.BedPart;
import net.minecraft.block.enums.DoubleBlockHalf;
import net.minecraft.block.enums.SlabType;
import net.minecraft.item.Item;
import net.minecraft.item.Items;
import net.minecraft.nbt.NbtCompound;
import net.minecraft.nbt.NbtIo;
import net.minecraft.nbt.NbtList;
import net.minecraft.nbt.NbtSizeTracker;
import net.minecraft.registry.Registries;
import net.minecraft.state.property.Properties;
import net.minecraft.state.property.Property;
import net.minecraft.util.BlockMirror;
import net.minecraft.util.BlockRotation;
import net.minecraft.util.Identifier;

import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Reads a schematic into flat arrays. Runs on a background thread so the
 * game never freezes, even for huge schematics.
 *
 * Supported formats (detected from the file contents, not the extension):
 *  - Litematica .litematic
 *  - Sponge / WorldEdit .schem (v2 and v3), also when saved as .schm
 *  - Vanilla structure block .nbt
 */
public class Schematic {
    public static final String[] EXTENSIONS = {".litematic", ".schem", ".schm", ".nbt"};

    public final String name;
    public final int size;
    public final int[] x, y, z;      // positions relative to the schematic origin
    public final BlockState[] state;
    public final Item[] item;

    private Schematic(String name, Builder b) {
        this.name = name;
        this.size = b.pos.size();
        x = new int[size]; y = new int[size]; z = new int[size];
        state = b.states.toArray(new BlockState[0]);
        item = b.items.toArray(new Item[0]);
        for (int i = 0; i < size; i++) {
            int[] p = b.pos.get(i);
            x[i] = p[0]; y[i] = p[1]; z[i] = p[2];
        }
    }

    /** Collects blocks and applies the placement transform. */
    private static final class Builder {
        final List<int[]> pos = new ArrayList<>();
        final List<BlockState> states = new ArrayList<>();
        final List<Item> items = new ArrayList<>();
        final BlockMirror mirror;
        final BlockRotation rotation;

        Builder(BlockMirror mirror, BlockRotation rotation) {
            this.mirror = mirror;
            this.rotation = rotation;
        }

        void add(int bx, int by, int bz, BlockState st) {
            if (st == null || st.isAir()) return;
            if (mirror != BlockMirror.NONE) st = st.mirror(mirror);
            if (rotation != BlockRotation.NONE) st = st.rotate(rotation);
            Item it = itemFor(st);
            if (it == null) return;
            pos.add(transform(bx, by, bz, mirror, rotation));
            states.add(st);
            items.add(it);
        }
    }

    public static Schematic load(Path file) throws Exception {
        return load(file, BlockMirror.NONE, BlockRotation.NONE);
    }

    /** Loads with Litematica's placement transform: mirror first, then rotation, around the origin. */
    public static Schematic load(Path file, BlockMirror mirror, BlockRotation rotation) throws Exception {
        NbtCompound root;
        try (InputStream in = Files.newInputStream(file)) {
            root = NbtIo.readCompressed(in, NbtSizeTracker.ofUnlimitedBytes());
        }

        Builder b = new Builder(mirror, rotation);
        String fileName = file.getFileName().toString();
        String name;

        if (root.contains("Regions")) {
            loadLitematic(root, b);
            name = root.getCompoundOrEmpty("Metadata").getString("Name", fileName);
        } else if (isSponge(root)) {
            loadSponge(root, b);
            name = fileName;
        } else if (root.contains("blocks") && (root.contains("palette") || root.contains("palettes"))) {
            loadStructure(root, b);
            name = fileName;
        } else if (root.contains("Materials")) {
            throw new IllegalArgumentException("old MCEdit .schematic files aren't supported, re-save it as .schem or .litematic");
        } else {
            throw new IllegalArgumentException("unknown schematic format");
        }

        Schematic schem = new Schematic(name, b);
        schem.sortBottomUp();
        return schem;
    }

    // ------------------------------------------------------------ Litematica
    private static void loadLitematic(NbtCompound root, Builder b) {
        NbtCompound regions = root.getCompoundOrEmpty("Regions");
        for (String regionName : regions.getKeys()) {
            NbtCompound region = regions.getCompoundOrEmpty(regionName);
            NbtCompound p = region.getCompoundOrEmpty("Position");
            NbtCompound s = region.getCompoundOrEmpty("Size");
            int px = p.getInt("x", 0), py = p.getInt("y", 0), pz = p.getInt("z", 0);
            int sx = s.getInt("x", 0), sy = s.getInt("y", 0), sz = s.getInt("z", 0);
            int minX = px + (sx < 0 ? sx + 1 : 0);
            int minY = py + (sy < 0 ? sy + 1 : 0);
            int minZ = pz + (sz < 0 ? sz + 1 : 0);
            sx = Math.abs(sx); sy = Math.abs(sy); sz = Math.abs(sz);
            if (sx == 0 || sy == 0 || sz == 0) continue;

            NbtList paletteTag = region.getListOrEmpty("BlockStatePalette");
            BlockState[] palette = new BlockState[paletteTag.size()];
            for (int i = 0; i < palette.length; i++) {
                palette[i] = readState(paletteTag.getCompound(i).orElse(new NbtCompound()));
            }
            if (palette.length == 0) continue;

            long[] longs = region.getLongArray("BlockStates").orElse(new long[0]);
            int bits = Math.max(2, 32 - Integer.numberOfLeadingZeros(palette.length - 1));
            long mask = (1L << bits) - 1L;
            long volume = (long) sx * sy * sz;

            // Litematica packs values tightly; a value may span two longs
            for (long i = 0; i < volume; i++) {
                long startBit = i * bits;
                int li = (int) (startBit >>> 6);
                int off = (int) (startBit & 63);
                if (li >= longs.length) break;
                long v = longs[li] >>> off;
                if (off + bits > 64 && li + 1 < longs.length) v |= longs[li + 1] << (64 - off);
                int id = (int) (v & mask);
                if (id >= palette.length) continue;

                int lx = (int) (i % sx);
                int lz = (int) ((i / sx) % sz);
                int ly = (int) (i / ((long) sx * sz));
                b.add(minX + lx, minY + ly, minZ + lz, palette[id]);
            }
        }
    }

    // ------------------------------------------------------------ Sponge (.schem / .schm)
    private static boolean isSponge(NbtCompound root) {
        NbtCompound s = spongeRoot(root);
        return s.contains("Width") && s.contains("Length") && (s.contains("BlockData") || s.contains("Blocks"));
    }

    // v3 wraps everything in a "Schematic" compound, v2 doesn't
    private static NbtCompound spongeRoot(NbtCompound root) {
        return root.contains("Schematic") ? root.getCompoundOrEmpty("Schematic") : root;
    }

    private static void loadSponge(NbtCompound root, Builder b) {
        NbtCompound s = spongeRoot(root);
        int w = s.getInt("Width", 0) & 0xFFFF;   // stored as unsigned shorts
        int h = s.getInt("Height", 0) & 0xFFFF;
        int l = s.getInt("Length", 0) & 0xFFFF;
        if (w == 0 || h == 0 || l == 0) return;

        NbtCompound paletteTag;
        byte[] data;
        if (s.contains("Blocks")) {               // v3
            NbtCompound blocks = s.getCompoundOrEmpty("Blocks");
            paletteTag = blocks.getCompoundOrEmpty("Palette");
            data = blocks.getByteArray("Data").orElse(new byte[0]);
        } else {                                  // v2
            paletteTag = s.getCompoundOrEmpty("Palette");
            data = s.getByteArray("BlockData").orElse(new byte[0]);
        }

        Map<Integer, BlockState> palette = new HashMap<>();
        for (String key : paletteTag.getKeys()) {
            palette.put(paletteTag.getInt(key, 0), parseStateString(key));
        }

        // Block indices are varints, ordered x + z*W + y*W*L
        int idx = 0, i = 0;
        long volume = (long) w * h * l;
        while (i < data.length && idx < volume) {
            int value = 0, shift = 0;
            byte cur;
            do {
                cur = data[i++];
                value |= (cur & 0x7F) << shift;
                shift += 7;
            } while ((cur & 0x80) != 0 && i < data.length && shift < 35);

            BlockState st = palette.get(value);
            if (st != null) {
                int bx = idx % w;
                int bz = (idx / w) % l;
                int by = idx / (w * l);
                b.add(bx, by, bz, st);
            }
            idx++;
        }
    }

    /** "minecraft:oak_stairs[facing=north,half=bottom]" -> BlockState */
    private static BlockState parseStateString(String str) {
        int br = str.indexOf('[');
        String id = br < 0 ? str : str.substring(0, br);
        Identifier ident = Identifier.tryParse(id);
        if (ident == null) return null;
        Block block = Registries.BLOCK.get(ident);
        BlockState st = block.getDefaultState();
        if (br >= 0 && str.endsWith("]")) {
            for (String pair : str.substring(br + 1, str.length() - 1).split(",")) {
                int eq = pair.indexOf('=');
                if (eq < 0) continue;
                Property<?> prop = block.getStateManager().getProperty(pair.substring(0, eq).trim());
                if (prop != null) st = with(st, prop, pair.substring(eq + 1).trim());
            }
        }
        return st;
    }

    // ------------------------------------------------------------ Vanilla structure (.nbt)
    private static void loadStructure(NbtCompound root, Builder b) {
        NbtList paletteTag = root.contains("palette")
            ? root.getListOrEmpty("palette")
            : root.getListOrEmpty("palettes").getList(0).orElse(new NbtList());

        BlockState[] palette = new BlockState[paletteTag.size()];
        for (int i = 0; i < palette.length; i++) {
            palette[i] = readState(paletteTag.getCompound(i).orElse(new NbtCompound()));
        }

        NbtList blocks = root.getListOrEmpty("blocks");
        for (int i = 0; i < blocks.size(); i++) {
            NbtCompound blk = blocks.getCompound(i).orElse(null);
            if (blk == null) continue;
            int id = blk.getInt("state", -1);
            if (id < 0 || id >= palette.length) continue;
            NbtList p = blk.getListOrEmpty("pos");
            if (p.size() < 3) continue;
            b.add(p.getInt(0).orElse(0), p.getInt(1).orElse(0), p.getInt(2).orElse(0), palette[id]);
        }
    }

    // ------------------------------------------------------------ shared helpers
    private static int[] transform(int x, int y, int z, BlockMirror mirror, BlockRotation rotation) {
        switch (mirror) {
            case LEFT_RIGHT -> z = -z;
            case FRONT_BACK -> x = -x;
            default -> {}
        }
        return switch (rotation) {
            case CLOCKWISE_90 -> new int[]{-z, y, x};
            case CLOCKWISE_180 -> new int[]{-x, y, -z};
            case COUNTERCLOCKWISE_90 -> new int[]{z, y, -x};
            default -> new int[]{x, y, z};
        };
    }

    private static BlockState readState(NbtCompound tag) {
        Identifier ident = Identifier.tryParse(tag.getString("Name", "minecraft:air"));
        if (ident == null) return null;
        Block block = Registries.BLOCK.get(ident);
        BlockState st = block.getDefaultState();
        NbtCompound props = tag.getCompoundOrEmpty("Properties");
        for (String key : props.getKeys()) {
            Property<?> prop = block.getStateManager().getProperty(key);
            if (prop != null) st = with(st, prop, props.getString(key, ""));
        }
        return st;
    }

    private static <T extends Comparable<T>> BlockState with(BlockState st, Property<T> prop, String value) {
        Optional<T> v = prop.parse(value);
        return v.map(t -> st.with(prop, t)).orElse(st);
    }

    /** The item that places this state, or null if it should be skipped. */
    private static Item itemFor(BlockState st) {
        Block b = st.getBlock();
        if (b == Blocks.WATER || b == Blocks.LAVA || b == Blocks.BUBBLE_COLUMN || b == Blocks.FIRE
            || b == Blocks.PISTON_HEAD || b == Blocks.MOVING_PISTON || b == Blocks.NETHER_PORTAL
            || b == Blocks.STRUCTURE_VOID) return null;
        // The second half of doors, tall plants and beds is placed automatically
        if (st.contains(Properties.DOUBLE_BLOCK_HALF) && st.get(Properties.DOUBLE_BLOCK_HALF) == DoubleBlockHalf.UPPER) return null;
        if (st.contains(Properties.BED_PART) && st.get(Properties.BED_PART) == BedPart.HEAD) return null;
        Item it = b.asItem();
        return it == Items.AIR ? null : it;
    }

    public static boolean isDoubleSlab(BlockState st) {
        return st.getBlock() instanceof SlabBlock && st.get(SlabBlock.TYPE) == SlabType.DOUBLE;
    }

    // Bottom-up, then snake rows so the player walks less
    private void sortBottomUp() {
        Integer[] idx = new Integer[size];
        for (int i = 0; i < size; i++) idx[i] = i;
        java.util.Arrays.sort(idx, (a, c) -> {
            if (y[a] != y[c]) return Integer.compare(y[a], y[c]);
            if (x[a] != x[c]) return Integer.compare(x[a], x[c]);
            return (Math.floorMod(x[a], 2) == 0) ? Integer.compare(z[a], z[c]) : Integer.compare(z[c], z[a]);
        });
        int[] nx = new int[size], ny = new int[size], nz = new int[size];
        BlockState[] ns = new BlockState[size];
        Item[] ni = new Item[size];
        for (int i = 0; i < size; i++) {
            int j = idx[i];
            nx[i] = x[j]; ny[i] = y[j]; nz[i] = z[j]; ns[i] = state[j]; ni[i] = item[j];
        }
        System.arraycopy(nx, 0, x, 0, size);
        System.arraycopy(ny, 0, y, 0, size);
        System.arraycopy(nz, 0, z, 0, size);
        System.arraycopy(ns, 0, state, 0, size);
        System.arraycopy(ni, 0, item, 0, size);
    }
}
