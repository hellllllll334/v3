package com.sky.builder;

import com.mojang.logging.LogUtils;
import com.sky.builder.commands.PanelCommand;
import com.sky.builder.modules.PanelLink;
import com.sky.builder.modules.SkyBuilder;
import meteordevelopment.meteorclient.addons.MeteorAddon;
import meteordevelopment.meteorclient.commands.Commands;
import meteordevelopment.meteorclient.systems.modules.Category;
import meteordevelopment.meteorclient.systems.modules.Modules;
import net.minecraft.item.Items;
import org.slf4j.Logger;

public class SkyBuilderAddon extends MeteorAddon {
    public static final Logger LOG = LogUtils.getLogger();
    public static final Category CATEGORY = new Category("Sky Builder", Items.PINK_SHULKER_BOX.getDefaultStack());

    @Override
    public void onInitialize() {
        LOG.info("Loading Sky Builder");
        Modules.get().add(new SkyBuilder());
        Modules.get().add(new PanelLink());
        Commands.add(new PanelCommand());
    }

    @Override
    public void onRegisterCategories() {
        Modules.registerCategory(CATEGORY);
    }

    @Override
    public String getPackage() {
        return "com.sky.builder";
    }
}
