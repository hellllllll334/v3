package com.sky.builder;

import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.util.BlockMirror;
import net.minecraft.util.BlockRotation;
import net.minecraft.util.math.BlockPos;

import java.io.File;
import java.lang.reflect.Method;
import java.nio.file.Path;
import java.util.Collection;

/**
 * Reads the schematic placement that is currently loaded in Litematica.
 * Uses reflection so Litematica is optional: no compile-time dependency, and the
 * addon still works (with the manual file/origin settings) when it isn't installed.
 * Must be called on the client thread.
 */
public final class LitematicaBridge {
    private LitematicaBridge() {}

    public record Placement(String name, Path file, BlockPos origin, BlockRotation rotation, BlockMirror mirror) {}

    public static boolean isInstalled() {
        return FabricLoader.getInstance().isModLoaded("litematica");
    }

    /** Selected placement, or the first enabled one. Null if there is none. */
    public static Placement current() throws ReflectiveOperationException {
        Class<?> dataManager = Class.forName("fi.dy.masa.litematica.data.DataManager");
        Object manager = dataManager.getMethod("getSchematicPlacementManager").invoke(null);
        if (manager == null) return null;

        Object placement = call(manager, "getSelectedSchematicPlacement");
        if (placement == null) {
            Object all = call(manager, "getAllSchematicsPlacements");
            if (all instanceof Collection<?> list) {
                for (Object p : list) {
                    if (Boolean.TRUE.equals(call(p, "isEnabled"))) { placement = p; break; }
                }
            }
        }
        if (placement == null) return null;

        Object f = call(placement, "getSchematicFile");
        Path file = f instanceof Path p ? p : f instanceof File ff ? ff.toPath() : null;
        if (file == null) return null; // in-memory schematic that was never saved

        BlockPos origin = (BlockPos) call(placement, "getOrigin");
        // Litematica's rotation/mirror enums have the same constant order as vanilla's
        int rot = ((Enum<?>) call(placement, "getRotation")).ordinal();
        int mir = ((Enum<?>) call(placement, "getMirror")).ordinal();

        return new Placement(
            String.valueOf(call(placement, "getName")),
            file,
            origin.toImmutable(),
            BlockRotation.values()[rot],
            BlockMirror.values()[mir]
        );
    }

    private static Object call(Object target, String name) throws ReflectiveOperationException {
        Method m = target.getClass().getMethod(name);
        m.setAccessible(true);
        return m.invoke(target);
    }
}
