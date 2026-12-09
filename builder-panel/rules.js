// Block placement rules (facing, half, axis...) taken from your friend's 6b6t builder bots (highway/castle-rules.js).
'use strict';
const DIRS = { north: [0, 0, -1], south: [0, 0, 1], east: [1, 0, 0], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0] };
const OPP = { north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up' };
const CW = { north: 'east', east: 'south', south: 'west', west: 'north' };
const CCW = { north: 'west', west: 'south', south: 'east', east: 'north' };
const YAW_DEG = { south: 0, west: 90, north: 180, east: -90 };
function parseState(s) {
    const m = /^([a-z0-9_]+)(?:\[(.*)\])?$/.exec(String(s));
    if (!m)
        return { name: String(s), props: {} };
    const props = {};
    if (m[2])
        for (const kv of m[2].split(',')) {
            const i = kv.indexOf('=');
            if (i > 0)
                props[kv.slice(0, i)] = kv.slice(i + 1);
        }
    return { name: m[1], props };
}
const WALL_FORMS = [
    [/^(.*)wall_torch$/, (m) => `${m[1]}torch`], [/^(.*)_wall_sign$/, (m) => `${m[1]}_sign`], [/^(.*)_wall_hanging_sign$/, (m) => `${m[1]}_hanging_sign`],
    [/^(.*)_wall_banner$/, (m) => `${m[1]}_banner`], [/^(.*)_wall_head$/, (m) => `${m[1]}_head`], [/^(.*)_wall_skull$/, (m) => `${m[1]}_skull`],
    [/^(.*)_wall_fan$/, (m) => `${m[1]}_fan`]
];
const ITEM = { redstone_wire: 'redstone', water: 'water_bucket', lava: 'lava_bucket', tripwire: 'string', cocoa: 'cocoa_beans', sweet_berry_bush: 'sweet_berries', carrots: 'carrot', potatoes: 'potato', wheat: 'wheat_seeds', beetroots: 'beetroot_seeds', melon_stem: 'melon_seeds', pumpkin_stem: 'pumpkin_seeds', powder_snow: 'powder_snow_bucket', bamboo_sapling: 'bamboo', kelp_plant: 'kelp', cave_vines: 'glow_berries', cave_vines_plant: 'glow_berries', big_dripleaf_stem: 'big_dripleaf', tall_seagrass: 'seagrass', weeping_vines_plant: 'weeping_vines', twisting_vines_plant: 'twisting_vines', fire: 'flint_and_steel', soul_fire: 'flint_and_steel', water_cauldron: 'cauldron', lava_cauldron: 'cauldron', powder_snow_cauldron: 'cauldron' };
function itemFor(name) {
    if (ITEM[name])
        return ITEM[name];
    for (const [re, f] of WALL_FORMS) {
        const m = re.exec(name);
        if (m)
            return f(m);
    }
    if (/^potted_/.test(name))
        return 'flower_pot';
    if (/_candle_cake$|^candle_cake$/.test(name))
        return 'cake';
    return name;
}
const PILLAR = /(_log|_wood|_stem|_hyphae|_pillar|^basalt|^polished_basalt|^bone_block|^hay_block|_froglight|^deepslate|^infested_deepslate|chain|^muddy_mangrove_roots|^bamboo_block|^stripped_bamboo_block)$/;
const FACE_PLAYER = /^(chest|trapped_chest|ender_chest|furnace|blast_furnace|smoker|lectern|stonecutter|loom|carved_pumpkin|jack_o_lantern|end_portal_frame|beehive|bee_nest|chiseled_bookshelf|decorated_pot|crafter|vault)$|_glazed_terracotta$|_shelf$/;
const LOOK_6 = /^(barrel|dispenser|dropper|piston|sticky_piston|command_block)$/;
const WITH_LOOK = /_fence_gate$|^campfire$|^soul_campfire$|_door$|_bed$/;
const ON_FACE = /^(end_rod|lightning_rod|.*_lightning_rod|small_amethyst_bud|medium_amethyst_bud|large_amethyst_bud|amethyst_cluster)$/;
const ATTACH = /^(lever|grindstone)$|_button$/;
const HANG_SIDE = /wall_torch$|_wall_sign$|_wall_banner$|_wall_head$|_wall_skull$|^ladder$|_wall_fan$|^tripwire_hook$/;
const ROT16 = /_banner$|_sign$|_head$|_skull$/;
const ON_FLOOR = /_carpet$|_pressure_plate$|^torch$|^soul_torch$|^redstone_torch$|^redstone_wire$|^repeater$|^comparator$|^rail$|_rail$|^flower_pot$|^potted_|candle$|_candle$|^cake$|^snow$|_sapling$|^dandelion$|^poppy$|_tulip$|^allium$|^azure_bluet$|^oxeye_daisy$|^cornflower$|^lily_of_the_valley$|^blue_orchid$|^torchflower$|^wither_rose$|^short_grass$|^fern$|^dead_bush$|_mushroom$|_fungus$|_roots$|^sea_pickle$|^brewing_stand$|_door$|^lily_pad$|^moss_carpet$|^pale_moss_carpet$|^tall_grass$|^large_fern$|^sunflower$|^lilac$|^rose_bush$|^peony$|^nether_sprouts$|_bed$|^bell$|_coral$|_coral_fan$|^sugar_cane$|^cactus$|^bamboo$|^scaffolding$|^nether_wart$|^wheat$|^carrots$|^potatoes$|^beetroots$|^sweet_berry_bush$|^spore_blossom$|^pink_petals$|^wildflowers$|^leaf_litter$/;
const NOT_YET = /^(water|lava|fire|soul_fire|powder_snow|bubble_column|nether_portal|end_portal|end_gateway|piston_head|moving_piston|tripwire|frosted_ice|budding_amethyst|spawner|trial_spawner|bedrock|barrier|light|structure_void|command_block|chain_command_block|repeating_command_block|jigsaw|structure_block|reinforced_deepslate|farmland|dirt_path|water_cauldron|lava_cauldron|powder_snow_cauldron|cocoa|kelp|kelp_plant|seagrass|tall_seagrass|cave_vines|cave_vines_plant|weeping_vines|weeping_vines_plant|twisting_vines|twisting_vines_plant|vine|glow_lichen|sculk_vein|big_dripleaf|big_dripleaf_stem|small_dripleaf|pointed_dripstone|hanging_roots|spore_blossom|mangrove_propagule|chorus_plant|chorus_flower)$|^potted_|candle_cake$|_hanging_sign$/;
function kindOf(name, props = {}) {
    if (NOT_YET.test(name))
        return 'later';
    if (/_slab$/.test(name))
        return 'slab';
    if (/_stairs$/.test(name))
        return 'stairs';
    if (/_trapdoor$/.test(name))
        return 'trapdoor';
    if (name === 'hopper')
        return 'hopper';
    if (/lantern$/.test(name) && name !== 'sea_lantern' && name !== 'jack_o_lantern')
        return 'lantern';
    if (name === 'observer')
        return 'observer';
    if (/anvil$/.test(name))
        return 'anvil';
    if (name === 'bell')
        return 'bell';
    if (HANG_SIDE.test(name))
        return 'hangSide';
    if (ATTACH.test(name))
        return 'attach';
    if (ON_FACE.test(name))
        return 'onFace';
    if (LOOK_6.test(name))
        return 'look6';
    if (FACE_PLAYER.test(name))
        return 'facePlayer';
    if (WITH_LOOK.test(name))
        return 'withLook';
    if (ROT16.test(name) && props.rotation != null)
        return 'rot16';
    if (/rail$/.test(name))
        return 'rail';
    if (PILLAR.test(name) && props.axis != null)
        return 'pillar';
    return 'plain';
}
const STATIC = {
    slab: ['type'], stairs: ['facing', 'half'], trapdoor: ['facing', 'half', 'open'], hopper: ['facing'], lantern: ['hanging'], observer: ['facing'], anvil: ['facing'],
    bell: ['facing'], hangSide: ['facing'], attach: ['face', 'facing'], onFace: ['facing'], look6: ['facing'], facePlayer: ['facing'], withLook: ['facing'], rot16: ['rotation'],
    pillar: ['axis'], rail: [], plain: [], later: []
};
function staticProps(name, props) {
    const k = kindOf(name, props);
    let keys = STATIC[k] || [];
    if (/_bed$/.test(name))
        keys = ['facing', 'part'];
    if (/_door$/.test(name))
        keys = ['facing', 'half'];
    if (/candle$/.test(name) && props && props.candles != null)
        keys = ['candles'];
    return keys;
}
function same(target, actual) {
    if (!target || !actual)
        return false;
    if (target.name !== actual.name) {
        if (/anvil$/.test(target.name) && /anvil$/.test(actual.name)) { }
        else
            return false;
    }
    for (const k of staticProps(target.name, target.props || {})) {
        if ((target.props || {})[k] == null)
            continue;
        if (String((actual.props || {})[k]) !== String(target.props[k]))
            return false;
    }
    return true;
}
function supportOf(name, props = {}) {
    const k = kindOf(name, props);
    const f = props.facing;
    if (k === 'hangSide' && DIRS[f]) {
        const d = DIRS[OPP[f]];
        return { all: [d] };
    }
    if (k === 'attach') {
        if (props.face === 'floor')
            return { all: [[0, -1, 0]] };
        if (props.face === 'ceiling')
            return { all: [[0, 1, 0]] };
        if (DIRS[f])
            return { all: [DIRS[OPP[f]]] };
    }
    if (k === 'lantern')
        return { all: [props.hanging === 'true' ? [0, 1, 0] : [0, -1, 0]] };
    if (k === 'bell') {
        const a = props.attachment;
        if (a === 'ceiling')
            return { all: [[0, 1, 0]] };
        if (a === 'floor' || !a)
            return { all: [[0, -1, 0]] };
        if (DIRS[f])
            return { all: [DIRS[f]] };
    }
    if (k === 'rail' || ON_FLOOR.test(name))
        return { all: [[0, -1, 0]] };
    if (k === 'rot16')
        return { all: [[0, -1, 0]] };
    if (/^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|dragon_egg|pointed_dripstone)$|_concrete_powder$|anvil$/.test(name))
        return { all: [[0, -1, 0]] };
    if (/amethyst_cluster$|_amethyst_bud$/.test(name) && DIRS[f])
        return { all: [DIRS[OPP[f]]] };
    return null;
}
function clickFor(name, props = {}) {
    const k = kindOf(name, props);
    const f = props.facing;
    const look = (side, pitch = 0) => ({ yaw: YAW_DEG[side], pitch });
    const out = (o) => ({ face: 'up', yaw: null, pitch: null, cursorY: 0.5, then: [], ...o });
    switch (k) {
        case 'later': return null;
        case 'plain': {
            if (/candle$/.test(name) && Number(props.candles) > 1)
                return out({ then: [`candles:${Number(props.candles)}`] });
            if (/^(soul_|redstone_)?torch$/.test(name) || supportOf(name, props))
                return out({ yaw: 0, pitch: 80 });
            return out({});
        }
        case 'pillar': return out({ face: props.axis === 'x' ? 'east' : props.axis === 'z' ? 'south' : 'up' });
        case 'slab': return props.type === 'top' ? out({ face: 'down' }) : props.type === 'double' ? out({ face: 'up', then: ['again'] }) : out({ face: 'up' });
        case 'stairs':
            if (!YAW_DEG.hasOwnProperty(f))
                return null;
            return out({ face: props.half === 'top' ? 'down' : 'up', ...look(f) });
        case 'trapdoor':
            if (!YAW_DEG.hasOwnProperty(f))
                return null;
            return out({ face: props.half === 'top' ? 'down' : 'up', ...look(OPP[f]), then: props.open === 'true' && !/^iron_/.test(name) ? ['toggle'] : [] });
        case 'hopper': return out({ face: f === 'down' || !f ? 'up' : OPP[f] });
        case 'lantern': return out(props.hanging === 'true' ? { face: 'down', yaw: 0, pitch: -80 } : { face: 'up', yaw: 0, pitch: 80 });
        case 'observer':
            if (f === 'up')
                return out({ yaw: 0, pitch: -89 });
            if (f === 'down')
                return out({ yaw: 0, pitch: 89 });
            if (!YAW_DEG.hasOwnProperty(f))
                return null;
            return out(look(f));
        case 'look6':
            if (f === 'up')
                return out({ yaw: 0, pitch: 89 });
            if (f === 'down')
                return out({ yaw: 0, pitch: -89 });
            if (!YAW_DEG.hasOwnProperty(f))
                return null;
            return out(look(OPP[f]));
        case 'facePlayer':
            if (!YAW_DEG.hasOwnProperty(f))
                return out({});
            return out(look(OPP[f]));
        case 'anvil':
            if (!YAW_DEG.hasOwnProperty(f))
                return out({});
            return out(look(CCW[f]));
        case 'withLook': {
            if (!YAW_DEG.hasOwnProperty(f))
                return out({});
            if (/_bed$/.test(name))
                return props.part === 'head' ? null : out(look(f));
            if (/_door$/.test(name))
                return props.half === 'upper' ? null : out({ ...look(f), then: props.open === 'true' && !/^iron_/.test(name) ? ['toggle'] : [] });
            if (/campfire$/.test(name))
                return out(look(f));
            return out({ ...look(f), then: props.open === 'true' ? ['toggle'] : [] });
        }
        case 'hangSide':
            if (!YAW_DEG.hasOwnProperty(f))
                return null;
            return out({ face: f, ...look(OPP[f]) });
        case 'attach': {
            if (props.face === 'floor')
                return YAW_DEG.hasOwnProperty(f) ? out({ face: 'up', yaw: YAW_DEG[f], pitch: 80 }) : null;
            if (props.face === 'ceiling')
                return YAW_DEG.hasOwnProperty(f) ? out({ face: 'down', yaw: YAW_DEG[f], pitch: -80 }) : null;
            if (!YAW_DEG.hasOwnProperty(f))
                return null;
            return out({ face: f, ...look(OPP[f]) });
        }
        case 'onFace': return DIRS[f] ? out({ face: f }) : out({});
        case 'bell': {
            const a = props.attachment;
            if (a === 'ceiling')
                return out({ face: 'down', yaw: YAW_DEG[f] != null ? YAW_DEG[f] : 0, pitch: 0 });
            if (a === 'floor' || !a)
                return out({ face: 'up', yaw: YAW_DEG[f] != null ? YAW_DEG[f] : 0, pitch: 0 });
            return null;
        }
        case 'rot16': {
            const r = Number(props.rotation) || 0;
            const deg = /_head$|_skull$/.test(name) ? r * 22.5 : r * 22.5 - 180;
            return out({ yaw: ((deg + 180) % 360 + 360) % 360 - 180, pitch: 60 });
        }
        case 'rail': return out(props.shape === 'east_west' ? look('east') : look('south'));
    }
    return out({});
}
function passOf(name, props = {}) {
    if (!clickFor(name, props))
        return 2;
    return supportOf(name, props) ? 1 : 0;
}
const REPLACEABLE = /^(air|cave_air|void_air|water|lava|bubble_column|short_grass|tall_grass|fern|large_fern|dead_bush|snow|seagrass|tall_seagrass|fire|soul_fire|vine|glow_lichen|light|structure_void|crimson_roots|warped_roots|nether_sprouts|hanging_roots|leaf_litter|bush|firefly_bush|short_dry_grass|tall_dry_grass)$/;
const replaceable = (name) => !name || REPLACEABLE.test(name);
module.exports = { DIRS, OPP, CW, CCW, YAW_DEG, parseState, itemFor, kindOf, staticProps, same, supportOf, clickFor, passOf, replaceable };
