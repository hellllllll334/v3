package com.sky.treefinder;

import com.sky.treefinder.commands.TreeScanCommand;
import com.sky.treefinder.modules.TreeFinder;
import meteordevelopment.meteorclient.addons.MeteorAddon;
import meteordevelopment.meteorclient.commands.Commands;
import meteordevelopment.meteorclient.systems.modules.Category;
import meteordevelopment.meteorclient.systems.modules.Modules;
import net.minecraft.item.Items;

public class TreeFinderAddon extends MeteorAddon {
    public static final Category CATEGORY = new Category("Sky Tree Finder", Items.SPRUCE_SAPLING.getDefaultStack());

    @Override
    public void onInitialize() {
        Modules.get().add(new TreeFinder());
        Commands.add(new TreeScanCommand());
    }

    @Override
    public void onRegisterCategories() {
        Modules.registerCategory(CATEGORY);
    }

    @Override
    public String getPackage() {
        return "com.sky.treefinder";
    }
}
