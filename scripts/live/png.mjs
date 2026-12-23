// PNG mínimo (sem dependências) para a lousa nos testes reais: rasteriza
// traços normalizados (0..1) como o componente WritingBoard envia — fundo
// branco, traço preto grosso. Saída: data URL "data:image/png;base64,…".
import { deflateSync } from "node:zlib"

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type, "ascii"), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}

/**
 * @param {Array<Array<[number, number]>>} strokes traços em 0..1
 * @param {{width?: number, height?: number, thickness?: number}} opts
 */
export function strokesToPng(strokes, { width = 600, height = 400, thickness = 14 } = {}) {
  const px = new Uint8Array(width * height).fill(255)
  const dot = (cx, cy) => {
    const r = thickness / 2
    for (let y = Math.floor(cy - r); y <= cy + r; y++)
      for (let x = Math.floor(cx - r); x <= cx + r; x++)
        if (x >= 0 && y >= 0 && x < width && y < height && (x - cx) ** 2 + (y - cy) ** 2 <= r * r) px[y * width + x] = 0
  }
  for (const s of strokes) {
    for (let i = 1; i < s.length; i++) {
      const [x0, y0] = [s[i - 1][0] * width, s[i - 1][1] * height]
      const [x1, y1] = [s[i][0] * width, s[i][1] * height]
      const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)))
      for (let k = 0; k <= steps; k++) dot(x0 + ((x1 - x0) * k) / steps, y0 + ((y1 - y0) * k) / steps)
    }
  }
  const raw = Buffer.alloc((width + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0
    raw.set(px.subarray(y * width, (y + 1) * width), y * (width + 1) + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 0 // grayscale
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ])
  return `data:image/png;base64,${png.toString("base64")}`
}

/** Curva simples entre pontos (amostrada), para traços com curvatura. */
export function curve(points, samples = 12) {
  const out = []
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]]
    for (let k = 0; k < samples; k++) out.push([a[0] + ((b[0] - a[0]) * k) / samples, a[1] + ((b[1] - a[1]) * k) / samples])
  }
  out.push(points[points.length - 1])
  return out.map(([x, y]) => [Number(x.toFixed(4)), Number(y.toFixed(4))])
}

// Katakana desenhado como um aluno faria (proporções do traçado padrão):
// ソ — traço curto quase vertical à esquerda + traço longo de cima-direita
//      descendo para baixo-esquerda.
// ン — traço curto quase horizontal + traço longo de BAIXO-esquerda subindo
//      para cima-direita (a direção do segundo traço é o que distingue).
export const KANA = {
  "ソ": [curve([[0.3, 0.22], [0.36, 0.48]]), curve([[0.74, 0.18], [0.68, 0.45], [0.52, 0.68], [0.32, 0.86]])],
  "ン": [curve([[0.26, 0.26], [0.42, 0.36]]), curve([[0.26, 0.84], [0.48, 0.72], [0.66, 0.52], [0.8, 0.28]])],
}
