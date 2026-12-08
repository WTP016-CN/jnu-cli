// Pure-JS ISO/IEC 18004 QR Code encoder (ECC Level L, Versions 1..10, Byte mode).

const VERSION_SPECS = Object.freeze({
  1: { blocks: [[1, 19, 7]], alignments: [], remainderBits: 0 },
  2: { blocks: [[1, 34, 10]], alignments: [6, 18], remainderBits: 7 },
  3: { blocks: [[1, 55, 15]], alignments: [6, 22], remainderBits: 7 },
  4: { blocks: [[1, 80, 20]], alignments: [6, 26], remainderBits: 7 },
  5: { blocks: [[1, 108, 26]], alignments: [6, 30], remainderBits: 7 },
  6: { blocks: [[2, 68, 18]], alignments: [6, 34], remainderBits: 7 },
  7: { blocks: [[2, 78, 20]], alignments: [6, 22, 38], remainderBits: 0 },
  8: { blocks: [[2, 97, 24]], alignments: [6, 24, 42], remainderBits: 0 },
  9: { blocks: [[2, 116, 30]], alignments: [6, 26, 46], remainderBits: 0 },
  10: { blocks: [[2, 68, 18], [2, 69, 18]], alignments: [6, 28, 50], remainderBits: 0 }
});

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

{
  let value = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = value;
    GF_LOG[value] = i;
    value <<= 1;
    if (value >= 256) value ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
}

export function encodeQrMatrix(text) {
  const bytes = Buffer.from(String(text ?? ''), 'utf8');
  const version = selectVersion(bytes.length);
  const spec = VERSION_SPECS[version];
  const size = 17 + 4 * version;

  const dataCodewords = encodeByteModeData(bytes, version, totalDataCodewords(spec));
  const { interleaved, blocks } = buildErrorCorrectedCodewords(dataCodewords, spec);

  const { modules, isFunction } = createBaseMatrix(size, version, spec.alignments);
  placeCodewords(modules, isFunction, size, interleaved);

  let bestMask = 0;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = cloneMatrix(modules);
    applyMask(candidate, isFunction, size, mask);
    writeFormatBits(candidate, size, mask);
    const score = penaltyScore(candidate, size);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
    }
  }

  applyMask(modules, isFunction, size, bestMask);
  writeFormatBits(modules, size, bestMask);
  if (version >= 7) {
    writeVersionBits(modules, size, version);
  }

  return {
    version,
    size,
    mask: bestMask,
    byteLength: bytes.length,
    modules: modules.map((row) => Array.from(row, Boolean)),
    blocks
  };
}

export function renderQrTerminal(text, { quietZone = 2 } = {}) {
  const { size, modules } = typeof text === 'object' && text?.modules ? text : encodeQrMatrix(text);
  const total = size + quietZone * 2;
  const lines = [];

  for (let r = 0; r < total; r += 2) {
    let line = '';
    for (let c = 0; c < total; c += 1) {
      const mr1 = r - quietZone;
      const mr2 = r + 1 - quietZone;
      const mc = c - quietZone;
      const top = mr1 >= 0 && mr1 < size && mc >= 0 && mc < size ? modules[mr1][mc] : false;
      const bottom = mr2 >= 0 && mr2 < size && mc >= 0 && mc < size ? modules[mr2][mc] : false;
      if (top && bottom) line += '\u2588';
      else if (top && !bottom) line += '\u2580';
      else if (!top && bottom) line += '\u2584';
      else line += ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
}

export function renderQrSvg(text, { moduleSize = 6, margin = 4 } = {}) {
  const { size, modules } = typeof text === 'object' && text?.modules ? text : encodeQrMatrix(text);
  const dimension = (size + margin * 2) * moduleSize;
  const parts = [];
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) {
        const x = (c + margin) * moduleSize;
        const y = (r + margin) * moduleSize;
        parts.push(`M${x},${y}h${moduleSize}v${moduleSize}h-${moduleSize}z`);
      }
    }
  }
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dimension} ${dimension}" shape-rendering="crispEdges">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
    `<path d="${parts.join('')}" fill="#000000"/>`,
    `</svg>`
  ].join('\n');
}

export function verifyRsBlocks(blocks) {
  for (const block of blocks) {
    const combined = [...block.data, ...block.ec];
    for (let k = 0; k < block.ec.length; k += 1) {
      const root = GF_EXP[k];
      let syndrome = 0;
      for (const byte of combined) {
        syndrome = gfMul(syndrome, root) ^ byte;
      }
      if (syndrome !== 0) {
        return false;
      }
    }
  }
  return true;
}

export function computeFormatBits(mask) {
  const data = (0b01 << 3) | (mask & 0x07);
  let rem = data << 10;
  for (let i = 4; i >= 0; i -= 1) {
    if ((rem >> (i + 10)) & 1) {
      rem ^= 0x537 << i;
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

export function computeVersionBits(version) {
  let rem = version << 12;
  for (let i = 5; i >= 0; i -= 1) {
    if ((rem >> (i + 12)) & 1) {
      rem ^= 0x1f25 << i;
    }
  }
  return (version << 12) | rem;
}

function selectVersion(byteLength) {
  for (let version = 1; version <= 10; version += 1) {
    const dataCap = totalDataCodewords(VERSION_SPECS[version]);
    const countBits = version < 10 ? 8 : 16;
    const totalBits = 4 + countBits + byteLength * 8;
    if (totalBits <= dataCap * 8) {
      return version;
    }
  }
  throw new RangeError(`QR payload exceeds Version 10-L capacity (271 bytes, got ${byteLength}).`);
}

function totalDataCodewords(spec) {
  let sum = 0;
  for (const [count, dataLen] of spec.blocks) {
    sum += count * dataLen;
  }
  return sum;
}

function encodeByteModeData(bytes, version, dataCapacity) {
  const bits = [];
  pushBits(bits, 0b0100, 4);
  pushBits(bits, bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) {
    pushBits(bits, byte, 8);
  }
  const capacityBits = dataCapacity * 8;
  const terminatorLen = Math.min(4, capacityBits - bits.length);
  pushBits(bits, 0, terminatorLen);
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j += 1) {
      val = (val << 1) | bits[i + j];
    }
    codewords.push(val);
  }
  let padIndex = 0;
  while (codewords.length < dataCapacity) {
    codewords.push(padIndex % 2 === 0 ? 0xec : 0x11);
    padIndex += 1;
  }
  return codewords;
}

function pushBits(target, value, length) {
  for (let i = length - 1; i >= 0; i -= 1) {
    target.push((value >> i) & 1);
  }
}

function buildErrorCorrectedCodewords(dataCodewords, spec) {
  const blocks = [];
  let offset = 0;
  for (const [count, dataLen, ecLen] of spec.blocks) {
    for (let i = 0; i < count; i += 1) {
      const data = dataCodewords.slice(offset, offset + dataLen);
      offset += dataLen;
      const ec = computeEcBytes(data, ecLen);
      blocks.push({ data, ec });
    }
  }

  const maxData = Math.max(...blocks.map((b) => b.data.length));
  const maxEc = Math.max(...blocks.map((b) => b.ec.length));
  const interleaved = [];
  for (let i = 0; i < maxData; i += 1) {
    for (const block of blocks) {
      if (i < block.data.length) interleaved.push(block.data[i]);
    }
  }
  for (let i = 0; i < maxEc; i += 1) {
    for (const block of blocks) {
      if (i < block.ec.length) interleaved.push(block.ec[i]);
    }
  }
  return { interleaved, blocks };
}

function computeEcBytes(data, ecLen) {
  const gen = rsGenerator(ecLen);
  const buffer = new Uint8Array(data.length + ecLen);
  buffer.set(data, 0);
  for (let i = 0; i < data.length; i += 1) {
    const factor = buffer[i];
    if (factor === 0) continue;
    for (let j = 0; j < gen.length; j += 1) {
      buffer[i + j] ^= gfMul(gen[j], factor);
    }
  }
  return Array.from(buffer.slice(data.length));
}

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    poly = polyMultiply(poly, [1, GF_EXP[i]]);
  }
  return poly;
}

function polyMultiply(a, b) {
  const result = new Array(a.length + b.length - 1).fill(0);
  for (let i = 0; i < a.length; i += 1) {
    for (let j = 0; j < b.length; j += 1) {
      result[i + j] ^= gfMul(a[i], b[j]);
    }
  }
  return result;
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function createBaseMatrix(size, version, alignments) {
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunction = Array.from({ length: size }, () => new Uint8Array(size));

  const setFn = (r, c, dark) => {
    modules[r][c] = dark ? 1 : 0;
    isFunction[r][c] = 1;
  };

  placeFinder(setFn, size, 0, 0);
  placeFinder(setFn, size, 0, size - 7);
  placeFinder(setFn, size, size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  for (const r of alignments) {
    for (const c of alignments) {
      const overlapsTopLeft = r <= 8 && c <= 8;
      const overlapsTopRight = r <= 8 && c >= size - 8;
      const overlapsBottomLeft = r >= size - 8 && c <= 8;
      if (overlapsTopLeft || overlapsTopRight || overlapsBottomLeft) continue;
      placeAlignment(setFn, r, c);
    }
  }

  // Reserve format info strips & dark module before placing data bits.
  for (let i = 0; i <= 8; i += 1) {
    if (!isFunction[8][i]) setFn(8, i, false);
    if (!isFunction[i][8]) setFn(i, 8, false);
  }
  for (let i = 0; i < 8; i += 1) {
    if (!isFunction[8][size - 8 + i]) setFn(8, size - 8 + i, false);
  }
  for (let i = 0; i < 7; i += 1) {
    if (!isFunction[size - 7 + i][8]) setFn(size - 7 + i, 8, false);
  }
  setFn(4 * version + 9, 8, true);

  if (version >= 7) {
    for (let i = 0; i < 18; i += 1) {
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFn(b, a, false);
      setFn(a, b, false);
    }
  }

  return { modules, isFunction };
}

function placeFinder(setFn, size, top, left) {
  for (let dr = -1; dr <= 7; dr += 1) {
    const r = top + dr;
    if (r < 0 || r >= size) continue;
    for (let dc = -1; dc <= 7; dc += 1) {
      const c = left + dc;
      if (c < 0 || c >= size) continue;
      const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const border = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const center = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      setFn(r, c, inBox && (border || center));
    }
  }
}

function placeAlignment(setFn, centerR, centerC) {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      setFn(centerR + dr, centerC + dc, dark);
    }
  }
}

function placeCodewords(modules, isFunction, size, codewords) {
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol -= 1;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (const c of [rightCol, rightCol - 1]) {
        if (isFunction[r][c]) continue;
        let bit = 0;
        if (bitIndex < totalBits) {
          bit = (codewords[bitIndex >> 3] >> (7 - (bitIndex & 7))) & 1;
          bitIndex += 1;
        }
        modules[r][c] = bit;
      }
    }
    upward = !upward;
  }
}

function cloneMatrix(modules) {
  return modules.map((row) => new Uint8Array(row));
}

function applyMask(modules, isFunction, size, mask) {
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (isFunction[r][c]) continue;
      if (maskPredicate(mask, r, c)) {
        modules[r][c] ^= 1;
      }
    }
  }
}

function maskPredicate(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function writeFormatBits(modules, size, mask) {
  const bits = computeFormatBits(mask);
  for (let i = 0; i < 15; i += 1) {
    const dark = (bits >> i) & 1;
    if (i < 6) {
      modules[i][8] = dark;
    } else if (i < 8) {
      modules[i + 1][8] = dark;
    } else if (i === 8) {
      modules[8][7] = dark;
    } else {
      modules[8][14 - i] = dark;
    }

    if (i < 8) {
      modules[8][size - 1 - i] = dark;
    } else {
      modules[size - 15 + i][8] = dark;
    }
  }
}

function writeVersionBits(modules, size, version) {
  const bits = computeVersionBits(version);
  for (let i = 0; i < 18; i += 1) {
    const dark = (bits >> i) & 1;
    const a = Math.floor(i / 3);
    const b = size - 11 + (i % 3);
    modules[b][a] = dark;
    modules[a][b] = dark;
  }
}

function penaltyScore(modules, size) {
  let score = 0;
  let darkCount = 0;

  for (let r = 0; r < size; r += 1) {
    let runColor = modules[r][0];
    let runLen = 1;
    if (runColor) darkCount += 1;
    for (let c = 1; c < size; c += 1) {
      const bit = modules[r][c];
      if (bit) darkCount += 1;
      if (bit === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = bit;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }

  for (let c = 0; c < size; c += 1) {
    let runColor = modules[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      const bit = modules[r][c];
      if (bit === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = bit;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }

  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const bit = modules[r][c];
      if (bit === modules[r][c + 1] && bit === modules[r + 1][c] && bit === modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  score += countFinderLikePatterns(modules, size, true) * 40;
  score += countFinderLikePatterns(modules, size, false) * 40;

  const percent = (darkCount * 100) / (size * size);
  const k = Math.floor(Math.abs(percent - 50) / 5);
  score += k * 10;
  return score;
}

function countFinderLikePatterns(modules, size, byRow) {
  let count = 0;
  for (let i = 0; i < size; i += 1) {
    let history = 0;
    for (let j = 0; j < size; j += 1) {
      const bit = byRow ? modules[i][j] : modules[j][i];
      history = ((history << 1) | bit) & 0x7ff;
      if (j >= 10 && (history === 0x05d || history === 0x5d0)) {
        count += 1;
      }
    }
  }
  return count;
}
