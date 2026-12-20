// Reads .litematic, .schem / .schm (Sponge v2/v3) and vanilla .nbt structure files
// into a flat, bottom-up sorted block list.
const fs = require('fs')
const { readNbt } = require('./nbt')

// Blocks that are never placed directly
const SKIP = new Set([
  'air', 'cave_air', 'void_air', 'water', 'lava', 'bubble_column', 'fire', 'soul_fire',
  'piston_head', 'moving_piston', 'nether_portal', 'end_portal', 'end_gateway', 'structure_void',
  'barrier', 'light'
])

// Blocks whose item has a different name
const ITEM_FOR = {
  redstone_wire: 'redstone', tripwire: 'string', wall_torch: 'torch', soul_wall_torch: 'soul_torch',
  redstone_wall_torch: 'redstone_torch', carrots: 'carrot', potatoes: 'potato', beetroots: 'beetroot_seeds',
  wheat: 'wheat_seeds', cocoa: 'cocoa_beans', sweet_berry_bush: 'sweet_berries', bamboo_sapling: 'bamboo',
  tall_seagrass: 'seagrass', kelp_plant: 'kelp', cave_vines_plant: 'glow_berries', cave_vines: 'glow_berries',
  powder_snow: 'powder_snow_bucket', big_dripleaf_stem: 'big_dripleaf', twisting_vines_plant: 'twisting_vines',
  weeping_vines_plant: 'weeping_vines', melon_stem: 'melon_seeds', pumpkin_stem: 'pumpkin_seeds',
  attached_melon_stem: 'melon_seeds', attached_pumpkin_stem: 'pumpkin_seeds', pitcher_crop: 'pitcher_pod',
  torchflower_crop: 'torchflower_seeds'
}

function toBigInt (v) {
  if (typeof v === 'bigint') return v
  if (Array.isArray(v)) return (BigInt(v[0]) << 32n) | (BigInt(v[1]) & 0xffffffffn)
  if (typeof v === 'number') return BigInt(v)
  if (v && typeof v.valueOf === 'function') return BigInt(v.valueOf())
  return 0n
}

function stripNs (name) {
  return name.startsWith('minecraft:') ? name.slice(10) : name
}

function parseStateString (str) {
  const br = str.indexOf('[')
  const name = stripNs(br < 0 ? str : str.slice(0, br))
  const props = {}
  if (br >= 0 && str.endsWith(']')) {
    for (const pair of str.slice(br + 1, -1).split(',')) {
      const eq = pair.indexOf('=')
      if (eq > 0) props[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim()
    }
  }
  return { name, props }
}

function stateFromTag (tag) {
  const props = {}
  if (tag.Properties) for (const k of Object.keys(tag.Properties)) props[k] = String(tag.Properties[k])
  return { name: stripNs(tag.Name || 'minecraft:air'), props }
}

// ---------- rotation / mirror (same order as Litematica: mirror, then rotate) ----------
const HORIZ = ['north', 'east', 'south', 'west']
function rotateDir (d, turns) {
  const i = HORIZ.indexOf(d)
  return i < 0 ? d : HORIZ[(i + turns) % 4]
}
function mirrorDir (d, mirror) {
  if (mirror === 'left_right') return d === 'north' ? 'south' : d === 'south' ? 'north' : d
  if (mirror === 'front_back') return d === 'east' ? 'west' : d === 'west' ? 'east' : d
  return d
}
function transformState (st, mirror, turns) {
  if (mirror === 'none' && turns === 0) return st
  const p = { ...st.props }
  if (p.facing) p.facing = rotateDir(mirrorDir(p.facing, mirror), turns)
  if (p.axis && turns % 2 === 1) p.axis = p.axis === 'x' ? 'z' : p.axis === 'z' ? 'x' : p.axis
  return { name: st.name, props: p }
}
function transformPos (x, y, z, mirror, turns) {
  if (mirror === 'left_right') z = -z
  else if (mirror === 'front_back') x = -x
  for (let i = 0; i < turns; i++) { const t = x; x = -z; z = t } // clockwise 90
  return [x, y, z]
}

function shouldSkip (st) {
  if (SKIP.has(st.name)) return true
  if (st.props.half === 'upper') return true // doors, tall plants: top half comes with the bottom
  if (st.props.part === 'head') return true // beds: head comes with the foot
  return false
}

/**
 * @returns {{name:string, blocks: {x:number,y:number,z:number,name:string,props:object,item:string}[], maxY:number}}
 */
/**
 * "light_gray_concrete=obsidian, glass=tinted_glass" -> Map. Also accepts -> and new lines.
 * Throws if a name isn't a real block.
 */
function parseReplace (text, registry) {
  const m = new Map()
  for (const part of String(text || '').split(/[,;\n]+/)) {
    const t = part.trim()
    if (!t) continue
    const mm = t.match(/^(?:minecraft:)?([a-z0-9_]+)\s*(?:=|->|>|:)\s*(?:minecraft:)?([a-z0-9_]+)$/i)
    if (!mm) throw new Error(`can't read "${t}" in Replace blocks (write it like light_gray_concrete=obsidian)`)
    const from = mm[1].toLowerCase(); const to = mm[2].toLowerCase()
    if (registry) {
      if (!registry.blocksByName[from]) throw new Error(`Replace blocks: "${from}" is not a block`)
      if (!registry.blocksByName[to]) throw new Error(`Replace blocks: "${to}" is not a block`)
    }
    m.set(from, to)
  }
  return m
}

async function loadSchematic (file, registry, { mirror = 'none', rotation = 0, replace = '' } = {}) {
  const swap = parseReplace(replace, registry)
  const root = readNbt(fs.readFileSync(file))
  const turns = (((rotation / 90) | 0) % 4 + 4) % 4
  const out = []
  const unknown = new Set()

  const add = (x, y, z, st) => {
    if (!st || shouldSkip(st)) return
    if (swap.has(st.name)) {
      // Swap the block, keeping only the properties the new block has (e.g. stairs -> other stairs keep facing)
      const to = swap.get(st.name)
      const def = registry.blocksByName[to]
      const keys = new Set((def && def.states ? def.states : []).map(x => x.name))
      const props = {}
      for (const [k, v] of Object.entries(st.props)) if (keys.has(k)) props[k] = v
      st = { name: to, props }
      if (shouldSkip(st)) return
    }
    st = transformState(st, mirror, turns)
    const itemName = ITEM_FOR[st.name] || st.name
    if (!registry.itemsByName[itemName]) { unknown.add(st.name); return }
    const [tx, ty, tz] = transformPos(x, y, z, mirror, turns)
    out.push({ x: tx, y: ty, z: tz, name: st.name, props: st.props, item: itemName })
  }

  let name = file.split(/[\\/]/).pop()
  if (root.Regions) {
    // Litematica
    if (root.Metadata && root.Metadata.Name) name = root.Metadata.Name
    for (const regionName of Object.keys(root.Regions)) {
      const r = root.Regions[regionName]
      let sx = r.Size.x; let sy = r.Size.y; let sz = r.Size.z
      const minX = r.Position.x + (sx < 0 ? sx + 1 : 0)
      const minY = r.Position.y + (sy < 0 ? sy + 1 : 0)
      const minZ = r.Position.z + (sz < 0 ? sz + 1 : 0)
      sx = Math.abs(sx); sy = Math.abs(sy); sz = Math.abs(sz)
      const palette = Array.from(r.BlockStatePalette || [], stateFromTag)
      if (!palette.length || !sx || !sy || !sz) continue
      const longs = Array.from(r.BlockStates || [], toBigInt)
      const bits = Math.max(2, 32 - Math.clz32(palette.length - 1))
      const mask = (1n << BigInt(bits)) - 1n
      const volume = sx * sy * sz
      for (let i = 0; i < volume; i++) {
        const startBit = i * bits
        const li = Math.floor(startBit / 64)
        const off = startBit % 64
        if (li >= longs.length) break
        let v = BigInt.asUintN(64, longs[li]) >> BigInt(off)
        if (off + bits > 64 && li + 1 < longs.length) v |= BigInt.asUintN(64, longs[li + 1]) << BigInt(64 - off)
        const id = Number(v & mask)
        if (id === 0 || id >= palette.length) continue // 0 is air in Litematica palettes
        const lx = i % sx
        const lz = Math.floor(i / sx) % sz
        const ly = Math.floor(i / (sx * sz))
        add(minX + lx, minY + ly, minZ + lz, palette[id])
      }
    }
  } else if ((root.Schematic && (root.Schematic.Blocks || root.Schematic.BlockData)) || root.BlockData) {
    // Sponge v3 wraps everything in "Schematic"; v2 doesn't
    const s = root.Schematic || root
    const w = s.Width & 0xffff; const h = s.Height & 0xffff; const l = s.Length & 0xffff
    let paletteTag, data
    if (s.Blocks) { paletteTag = s.Blocks.Palette; data = s.Blocks.Data } else { paletteTag = s.Palette; data = s.BlockData }
    const palette = new Map()
    for (const key of Object.keys(paletteTag || {})) palette.set(paletteTag[key], parseStateString(key))
    let idx = 0; let i = 0
    const volume = w * h * l
    while (i < data.length && idx < volume) {
      let value = 0; let shift = 0; let cur
      do {
        cur = data[i++] & 0xff
        value |= (cur & 0x7f) << shift
        shift += 7
      } while ((cur & 0x80) !== 0 && i < data.length && shift < 35)
      const st = palette.get(value)
      if (st) add(idx % w, Math.floor(idx / (w * l)), Math.floor(idx / w) % l, st)
      idx++
    }
  } else if (root.blocks && (root.palette || root.palettes)) {
    // Vanilla structure block
    const palette = (root.palette || root.palettes[0]).map(stateFromTag)
    for (const b of root.blocks) {
      if (b.state == null || !palette[b.state]) continue
      add(b.pos[0], b.pos[1], b.pos[2], palette[b.state])
    }
  } else if (root.Materials) {
    throw new Error('old MCEdit .schematic files are not supported, re-save it as .schem or .litematic')
  } else {
    throw new Error('unknown schematic format')
  }

  // Bottom-up, rows snake so the bot moves less
  out.sort((a, b) => a.y - b.y || a.x - b.x || ((a.x & 1) === 0 ? a.z - b.z : b.z - a.z))
  let maxY = 0
  for (const b of out) if (b.y > maxY) maxY = b.y
  return { name, blocks: out, maxY, unknown: [...unknown] }
}

module.exports = { parseReplace, loadSchematic }
