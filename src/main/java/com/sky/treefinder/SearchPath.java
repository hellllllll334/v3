package com.sky.treefinder;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Builds the lists of points to fly over. Plain maths, no Minecraft classes. */
public final class SearchPath {
    private static final double STEP = 64;
    private static final Pattern INT = Pattern.compile("-?\\d+");

    private SearchPath() {}

    public record Point(double x, double z) {
        public double dist(double ox, double oz) { return Math.hypot(x - ox, z - oz); }
    }

    public record Known(int number, int x, int z) {}

    /** "18 -848 3936" or "18 -848 102 3936" (number, x, optional y, z). Returns null if it isn't one. */
    public static Known parse(String line) {
        List<Integer> n = new ArrayList<>();
        Matcher m = INT.matcher(line);
        try {
            while (m.find()) n.add(Integer.parseInt(m.group()));
        } catch (NumberFormatException e) {
            return null;
        }
        if (n.size() == 3) return new Known(n.get(0), n.get(1), n.get(2));
        if (n.size() == 4) return new Known(n.get(0), n.get(1), n.get(3));
        return null;
    }

    /** Radii of the lanes in a ring, the middle one first. */
    static List<Double> lanes(double inner, double outer, double spacing) {
        double width = Math.max(0, outer - inner);
        int count = Math.max(1, (int) Math.ceil(width / spacing));
        double gap = width / count;
        List<Double> radii = new ArrayList<>();
        for (int i = 0; i < count; i++) radii.add(inner + gap * (i + 0.5));
        double mid = (inner + outer) / 2;
        radii.sort(Comparator.comparingDouble(r -> Math.abs(r - mid)));
        return radii;
    }

    private static void arc(List<Point> out, double radius, double from, double to) {
        int steps = Math.max(1, (int) Math.ceil(Math.abs(to - from) * radius / STEP));
        for (int i = 0; i <= steps; i++) {
            double a = from + (to - from) * i / steps;
            out.add(new Point(Math.cos(a) * radius, Math.sin(a) * radius));
        }
    }

    /** The whole ring around spawn, starting next to the player. */
    public static List<Point> ring(double inner, double outer, double spacing, double px, double pz) {
        List<Point> out = new ArrayList<>();
        double start = Math.atan2(pz, px);
        boolean forward = true;
        for (double r : lanes(inner, outer, spacing)) {
            arc(out, r, start, start + (forward ? 2 : -2) * Math.PI);
            forward = !forward;
        }
        return out;
    }

    /** Only the stretches of the ring with no known tree in them, the widest stretch first. */
    public static List<Point> gaps(List<Known> known, double inner, double outer, double spacing, double minGapDegrees, double px, double pz) {
        List<Double> angles = new ArrayList<>();
        for (Known k : known) {
            double r = Math.hypot(k.x, k.z);
            if (r >= inner - 1000 && r <= outer + 1000) angles.add(Math.atan2(k.z, k.x));
        }
        if (angles.size() < 2) return ring(inner, outer, spacing, px, pz);
        Collections.sort(angles);

        List<double[]> gaps = new ArrayList<>();
        for (int i = 0; i < angles.size(); i++) {
            double from = angles.get(i);
            double to = i + 1 < angles.size() ? angles.get(i + 1) : angles.getFirst() + 2 * Math.PI;
            if (Math.toDegrees(to - from) >= minGapDegrees) gaps.add(new double[] { from, to });
        }
        gaps.sort(Comparator.comparingDouble(g -> g[0] - g[1]));

        List<Point> out = new ArrayList<>();
        double x = px, z = pz;
        for (double[] g : gaps) {
            for (double r : lanes(inner, outer, spacing)) {
                Point a = new Point(Math.cos(g[0]) * r, Math.sin(g[0]) * r);
                Point b = new Point(Math.cos(g[1]) * r, Math.sin(g[1]) * r);
                if (a.dist(x, z) <= b.dist(x, z)) arc(out, r, g[0], g[1]);
                else arc(out, r, g[1], g[0]);
                x = out.getLast().x;
                z = out.getLast().z;
            }
        }
        return out;
    }

    /** Everything within the limit: the empty stretches of the ring, the rest of the ring, further out, then further in. */
    public static List<Point> smart(List<Known> known, double inner, double outer, double limit, double spacing, double minGapDegrees, double px, double pz) {
        outer = Math.min(outer, limit);
        inner = Math.min(inner, outer);
        List<Point> out = new ArrayList<>(gaps(known, inner, outer, spacing, minGapDegrees, px, pz));
        addRing(out, inner, outer, spacing, 0);
        if (outer < limit) addRing(out, outer, limit, spacing, 1);
        if (inner > 0) addRing(out, 0, inner, spacing, -1);
        return out;
    }

    /** order: 0 = middle lane first, 1 = inside to outside, -1 = outside to inside. */
    private static void addRing(List<Point> out, double inner, double outer, double spacing, int order) {
        List<Double> radii = lanes(inner, outer, spacing);
        if (order != 0) radii.sort(Comparator.comparingDouble(r -> r * order));
        Point last = out.getLast();
        double start = Math.atan2(last.z, last.x);
        for (double r : radii) arc(out, r, start, start + 2 * Math.PI);
    }

    /** Drops points further than the limit from 0 0. */
    public static List<Point> within(List<Point> path, double limit) {
        List<Point> out = new ArrayList<>();
        for (Point p : path) if (p.dist(0, 0) <= limit) out.add(p);
        return out;
    }

    /** Square spiral from the centre outwards. */
    public static List<Point> spiral(double cx, double cz, double radius, double spacing) {
        List<Point> out = new ArrayList<>();
        double x = cx, z = cz;
        out.add(new Point(x, z));
        int[][] dirs = { { 1, 0 }, { 0, 1 }, { -1, 0 }, { 0, -1 } };
        // The outermost lane sees half a lane further out
        int max = Math.max(0, (int) Math.ceil((radius - spacing / 2) / spacing));
        int legs = max * 4 + (max > 0 ? 1 : 0);
        for (int leg = 0; leg < legs; leg++) {
            // Leg lengths go 1, 1, 2, 2, 3, 3...; the extra last leg closes the outer square
            double length = (leg == legs - 1 ? leg / 2 : leg / 2 + 1) * spacing;
            int steps = Math.max(1, (int) Math.ceil(length / STEP));
            double sx = x, sz = z;
            for (int i = 1; i <= steps; i++) {
                x = sx + dirs[leg % 4][0] * length * i / steps;
                z = sz + dirs[leg % 4][1] * length * i / steps;
                out.add(new Point(x, z));
            }
        }
        return out;
    }

    public static double length(List<Point> path) {
        double sum = 0;
        for (int i = 1; i < path.size(); i++) sum += path.get(i).dist(path.get(i - 1).x, path.get(i - 1).z);
        return sum;
    }
}
