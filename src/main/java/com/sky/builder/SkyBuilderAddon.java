package com.sky.builder;

import com.mojang.logging.LogUtils;
import com.sky.builder.modules.CrystalBot;
import com.sky.builder.modules.SkyBuilder;
import meteordevelopment.meteorclient.addons.MeteorAddon;
import meteordevelopment.meteorclient.systems.modules.Category;
import meteordevelopment.meteorclient.systems.modules.Modules;
import net.minecraft.item.Items;
import org.slf4j.Logger;

public class SkyBuilderAddon extends MeteorAddon {
    public static final Logger LOG = LogUtils.getLogger();
    public static final Category CATEGORY = new Category("Sky Builder", Items.PINK_SHULKER_BOX.getDefaultStack());
    public static final Category PVP = new Category("Sky PvP", Items.END_CRYSTAL.getDefaultStack());

    @Override
    public void onInitialize() {
        LOG.info("Loading Sky Builder");
        Modules.get().add(new SkyBuilder());
        Modules.get().add(new CrystalBot());
    }

    @Override
    public void onRegisterCategories() {
        Modules.registerCategory(CATEGORY);
        Modules.registerCategory(PVP);
    }

    @Override
    public String getPackage() {
        return "com.sky.builder";
    }
}
