// Schematic reader for .litematic / .schem (Sponge v2/v3) / .schematic (old MCEdit)
// Returns { size, blocks: [{ pos, rel, region, name, props }], regions, cornerOffset }
//   pos = position from the schematic's lowest corner
//   rel = position from the schematic's Litematica origin (what Litematica's "Placement origin" refers to)
// Built to cope with very large schematics (tens of millions of cells).
const fs = require('fs');
const { Vec3 } = require('vec3');
const { readNbt, bitReader } = require('./nbtlite');

const AIR = new Set(['air', 'cave_air', 'void_air', 'structure_void']);
const stripNs = name => String(name || '').replace(/^minecraft:/, '');

function parseStateString (s) {
  const m = /^(?:minecraft:)?([a-z0-9_]+)(?:\[(.*)\])?$/.exec(String(s).trim());
  if (!m) return { name: stripNs(s), props: {} };
  const props = {};
  if (m[2]) for (const kv of m[2].split(',')) { const i = kv.indexOf('='); if (i > 0) props[kv.slice(0, i)] = kv.slice(i + 1); }
  return { name: m[1], props };
}

async function readLitematica (filePath) {
  const root = readNbt(fs.readFileSync(filePath));
  const regions = root.Regions || {};
  const names = Object.keys(regions);
  if (!names.length) throw new Error('no regions in litematica file');

  const blocks = [];
  const regionInfo = {};
  for (const rn of names) {
    const reg = regions[rn];
    const size = reg.Size;
    const pos = reg.Position || { x: 0, y: 0, z: 0 };
    const sx = Math.abs(size.x), sy = Math.abs(size.y), sz = Math.abs(size.z);
    // a negative size means the region extends in the negative direction from Position
    const minX = size.x < 0 ? pos.x + size.x + 1 : pos.x;
    const minY = size.y < 0 ? pos.y + size.y + 1 : pos.y;
    const minZ = size.z < 0 ? pos.z + size.z + 1 : pos.z;
    regionInfo[rn] = { pos: new Vec3(pos.x, pos.y, pos.z), size: new Vec3(size.x, size.y, size.z) };

    const palette = (reg.BlockStatePalette || []).map(e => {
      const props = {};
      for (const [k, v] of Object.entries(e.Properties || {})) props[k] = String(v);
      const name = stripNs(e.Name);
      return { name, props, air: AIR.has(name) };
    });
    const bs = reg.BlockStates;
    if (!bs || !bs.longWords) continue;
    const bits = Math.max(2, Math.ceil(Math.log2(palette.length)));
    const get = bitReader(bs.longWords, bits);

    let i = 0;
    for (let y = 0; y < sy; y++) {
      for (let z = 0; z < sz; z++) {
        for (let x = 0; x < sx; x++, i++) {
          const st = palette[get(i)];
          if (!st || st.air) continue;
          blocks.push({ rel: new Vec3(minX + x, minY + y, minZ + z), region: rn, name: st.name, props: st.props });
        }
      }
    }
  }
  const out = normalize(blocks);
  out.regions = regionInfo;
  return out;
}

// Sponge .schem, version 1/2 (root) or 3 (root.Schematic, Blocks sub-compound)
async function readSponge (filePath) {
  let root = readNbt(fs.readFileSync(filePath));
  if (root.Schematic) root = root.Schematic;
  const W = root.Width & 0xffff, H = root.Height & 0xffff, L = root.Length & 0xffff;
  const blocksTag = root.Blocks || root;
  const pal = blocksTag.Palette || {};
  const data = blocksTag.Data || blocksTag.BlockData;
  if (!data) throw new Error('this .schem has no block data');
  const byId = [];
  for (const [state, id] of Object.entries(pal)) {
    const st = parseStateString(state);
    st.air = AIR.has(st.name);
    byId[id] = st;
  }
  const blocks = [];
  let o = 0, i = 0;
  const total = W * H * L;
  while (i < total && o < data.length) {
    // varint
    let v = 0, shift = 0, b;
    do { b = data[o++] & 0xff; v |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80);
    const st = byId[v];
    if (st && !st.air) {
      const x = i % W, z = Math.floor(i / W) % L, y = Math.floor(i / (W * L));
      blocks.push({ rel: new Vec3(x, y, z), region: 'main', name: st.name, props: st.props });
    }
    i++;
  }
  const out = normalize(blocks);
  out.regions = { main: { pos: new Vec3(0, 0, 0), size: new Vec3(W, H, L) } };
  return out;
}

// old MCEdit .schematic (numeric ids) - small files only
async function readMcedit (filePath, version) {
  const { Schematic } = require('prismarine-schematic');
  const s = await Schematic.read(fs.readFileSync(filePath), version || '1.20.4');
  const start = s.start();
  const blocks = [];
  await s.forEach((block, pos) => {
    if (!block || AIR.has(block.name)) return;
    const props = {};
    for (const [k, v] of Object.entries(block.getProperties ? block.getProperties() : {})) props[k] = String(v);
    blocks.push({ rel: pos.minus(start), region: 'main', name: block.name, props });
  });
  const out = normalize(blocks);
  out.regions = { main: { pos: new Vec3(0, 0, 0), size: s.size } };
  return out;
}

function normalize (blocks) {
  if (!blocks.length) throw new Error('schematic has no blocks (only air?)');
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const b of blocks) {
    const r = b.rel;
    if (r.x < minX) minX = r.x; if (r.y < minY) minY = r.y; if (r.z < minZ) minZ = r.z;
    if (r.x > maxX) maxX = r.x; if (r.y > maxY) maxY = r.y; if (r.z > maxZ) maxZ = r.z;
  }
  const min = new Vec3(minX, minY, minZ);
  for (const b of blocks) b.pos = new Vec3(b.rel.x - minX, b.rel.y - minY, b.rel.z - minZ);
  return { size: new Vec3(maxX - minX + 1, maxY - minY + 1, maxZ - minZ + 1), blocks, cornerOffset: min };
}

async function readAny (filePath, version) {
  const lower = filePath.toLowerCase();
  if (!fs.existsSync(filePath)) throw new Error('schematic file not found: ' + filePath);
  if (lower.endsWith('.litematic') || lower.endsWith('.litematica')) return readLitematica(filePath);
  if (lower.endsWith('.schem')) return readSponge(filePath);
  if (lower.endsWith('.schematic')) {
    // some sites save Sponge files as .schematic
    try { return await readSponge(filePath); } catch (_) { return readMcedit(filePath, version); }
  }
  throw new Error('unknown schematic format: ' + filePath);
}

module.exports = { readAny, readLitematica, readSchematic: readSponge };
