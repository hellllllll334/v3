// Small, fast NBT reader made for very large schematics.
// Long arrays become one Uint32Array of [lo, hi, lo, hi, ...] words (a contiguous bit stream),
// byte arrays stay Buffers, so a 35-million-entry array costs 280 MB instead of gigabytes.
const zlib = require('zlib');

function readNbt (buf) {
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf, { maxOutputLength: 2 ** 31 - 1 });
  let o = 0;
  const u8 = () => buf[o++];
  const i8 = () => { const v = buf.readInt8(o); o += 1; return v; };
  const i16 = () => { const v = buf.readInt16BE(o); o += 2; return v; };
  const u16 = () => { const v = buf.readUInt16BE(o); o += 2; return v; };
  const i32 = () => { const v = buf.readInt32BE(o); o += 4; return v; };
  const f32 = () => { const v = buf.readFloatBE(o); o += 4; return v; };
  const f64 = () => { const v = buf.readDoubleBE(o); o += 8; return v; };
  const str = () => { const n = u16(); const s = buf.toString('utf8', o, o + n); o += n; return s; };

  function payload (type) {
    switch (type) {
      case 1: return i8();
      case 2: return i16();
      case 3: return i32();
      case 4: { const v = buf.readBigInt64BE(o); o += 8; return v; }
      case 5: return f32();
      case 6: return f64();
      case 7: { const n = i32(); const b = buf.subarray(o, o + n); o += n; return b; }
      case 8: return str();
      case 9: {
        const t = u8(); const n = i32(); const arr = new Array(Math.max(0, n));
        for (let i = 0; i < n; i++) arr[i] = payload(t);
        return arr;
      }
      case 10: {
        const obj = {};
        for (;;) {
          const t = u8();
          if (t === 0) return obj;
          const name = str();
          obj[name] = payload(t);
        }
      }
      case 11: {
        const n = i32(); const a = new Int32Array(n);
        for (let i = 0; i < n; i++) a[i] = i32();
        return a;
      }
      case 12: {
        // big-endian longs -> little-endian 32-bit words: [lo0, hi0, lo1, hi1, ...]
        const n = i32(); const w = new Uint32Array(n * 2);
        for (let i = 0; i < n; i++) {
          w[2 * i + 1] = buf.readUInt32BE(o);
          w[2 * i] = buf.readUInt32BE(o + 4);
          o += 8;
        }
        return { longWords: w, length: n };
      }
      default: throw new Error('bad NBT tag type ' + type + ' at byte ' + o);
    }
  }

  const rootType = u8();
  if (rootType !== 10) throw new Error('not an NBT file');
  str(); // root name
  return payload(10);
}

// read entry i (bits wide) from a contiguous little-endian bit stream of 32-bit words
function bitReader (words, bits) {
  const mask = bits >= 32 ? 0xffffffff : (2 ** bits) - 1;
  return i => {
    const bit = i * bits;
    const w = Math.floor(bit / 32);
    const off = bit % 32;
    let v = words[w] >>> off;
    if (off + bits > 32) v = (v | (words[w + 1] << (32 - off))) >>> 0;
    return (v & mask) >>> 0;
  };
}

module.exports = { readNbt, bitReader };
