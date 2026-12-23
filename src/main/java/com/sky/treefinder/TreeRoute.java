package com.sky.treefinder;

import com.sky.treefinder.SearchPath.Known;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Puts the trees in a short flying order. Plain maths, no Minecraft classes. */
public final class TreeRoute {
    private TreeRoute() {}

    /** A short one-way trip through every tree, starting at x z. */
    public static List<Known> shortest(List<Known> trees, double x, double z) {
        List<Known> best = new ArrayList<>(trees);
        if (trees.size() < 2) return best;
        double bestLength = Double.MAX_VALUE;
        // Try every tree as the first stop, take the nearest one each time, then untangle the result
        for (Known first : trees) {
            List<Known> left = new ArrayList<>(trees), route = new ArrayList<>();
            left.remove(first);
            route.add(first);
            while (!left.isEmpty()) {
                Known at = route.getLast(), next = left.getFirst();
                for (Known k : left) if (dist(at, k) < dist(at, next)) next = k;
                left.remove(next);
                route.add(next);
            }
            improve(route, x, z);
            double length = length(route, x, z);
            if (length < bestLength) {
                bestLength = length;
                best = route;
            }
        }
        return best;
    }

    private static void improve(List<Known> route, double x, double z) {
        double length = length(route, x, z);
        boolean better = true;
        while (better) {
            better = false;
            for (int i = 0; i < route.size(); i++) {
                for (int j = 0; j < route.size(); j++) {
                    if (i == j) continue;
                    if (i < j) {
                        // Fly a stretch the other way round
                        Collections.reverse(route.subList(i, j + 1));
                        double l = length(route, x, z);
                        if (l < length - 0.01) { length = l; better = true; }
                        else Collections.reverse(route.subList(i, j + 1));
                    }
                    // Visit one tree at another point of the trip
                    route.add(j, route.remove(i));
                    double l = length(route, x, z);
                    if (l < length - 0.01) { length = l; better = true; }
                    else route.add(i, route.remove(j));
                }
            }
        }
    }

    public static double length(List<Known> route, double x, double z) {
        double sum = 0;
        for (Known k : route) {
            sum += Math.hypot(k.x() - x, k.z() - z);
            x = k.x();
            z = k.z();
        }
        return sum;
    }

    private static double dist(Known a, Known b) { return Math.hypot(a.x() - b.x(), a.z() - b.z()); }
}
