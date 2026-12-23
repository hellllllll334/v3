package com.sky.treefinder;

import java.util.function.IntUnaryOperator;

/** Finds roofs in one column of blocks, looking from the top down. Plain maths, no Minecraft classes. */
public final class RoofScan {
    public static final int AIR = 0, SOLID = 1, UNBREAKABLE = 2, WATER = 3, LAVA = 4;
    /** Above this, any small space under a layer makes it a roof. Lower down it could be a hill or a tree. */
    private static final int SKY = 200;

    private RoofScan() {}

    /**
     * landY = where your feet end up, dig = roof blocks to break, roofY = lowest roof block (MAX_VALUE without a roof),
     * blocked = part of the roof can't be broken, land = what you end up on (AIR if there is nothing).
     */
    public record Column(int landY, int dig, int roofY, boolean blocked, int land) {
        public boolean hasRoof() { return roofY != Integer.MAX_VALUE; }
    }

    public static Column scan(IntUnaryOperator block, int top, int bottom, int minRoofY, int maxThickness) {
        int dig = 0, roofY = Integer.MAX_VALUE;
        boolean blocked = false;
        int y = down(block, top, bottom);
        while (y >= bottom) {
            int kind = block.applyAsInt(y);
            if (kind == WATER || kind == LAVA) break;

            int under = y;
            boolean hard = false;
            while (under >= bottom && solid(block.applyAsInt(under))) {
                hard |= block.applyAsInt(under) == UNBREAKABLE;
                under--;
            }
            int thickness = y - under, next = down(block, under, bottom), space = under - next;
            boolean roof = under + 1 >= minRoofY && thickness <= maxThickness && next >= bottom && space >= (under >= SKY ? 2 : 6);
            if (!roof) break;
            dig += thickness;
            blocked |= hard;
            roofY = under + 1;
            y = next;
        }
        return new Column(y + 1, dig, roofY, blocked, y < bottom ? AIR : block.applyAsInt(y));
    }

    private static boolean solid(int kind) { return kind == SOLID || kind == UNBREAKABLE; }

    private static int down(IntUnaryOperator block, int y, int bottom) {
        while (y >= bottom && block.applyAsInt(y) == AIR) y--;
        return y;
    }
}
