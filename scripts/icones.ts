// Gera os ícones do app instalado (public/icons/*.png) repetindo o desenho de public/favicon.svg: quadrado escuro de
// 32 unidades com cantos de raio 4 e uma barra verde de 10 x 20 no meio. Rode "node scripts/icones.ts" quando o
// desenho ou as cores mudarem e grave os PNG no repositório. O codificador PNG é só node:zlib.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

// As cores do tema escuro: --bg e --accent de src/styles.css (test/icones.test.ts confere que não se afastaram).
const FUNDO = [0x10, 0x12, 0x10]
const BARRA = [0x4a, 0xde, 0x80]

type Desenho = {
  nome: string
  lado: number
  /** Cantos arredondados e transparentes, como no favicon. Sem eles o fundo vai até a borda (quem recorta é o sistema). */
  cantos: boolean
  /** Tamanho da barra em relação ao favicon. */
  barra: number
}

const ICONES: Desenho[] = [
  { nome: 'icon-192.png', lado: 192, cantos: true, barra: 1 },
  { nome: 'icon-512.png', lado: 512, cantos: true, barra: 1 },
  // Margem segura do Android: o que importa cabe no círculo central de 80% do lado. Com a barra a 80%, a ponta dela
  // fica a 28% do centro (o limite é 40%).
  { nome: 'icon-maskable-512.png', lado: 512, cantos: false, barra: 0.8 },
  // O iOS pinta de preto o que for transparente e arredonda sozinho.
  { nome: 'apple-touch-icon-180.png', lado: 180, cantos: false, barra: 1 },
]

/** Os pixels RGBA já no formato do PNG: cada linha começa com o byte de filtro 0. Borda suave com 4 x 4 amostras por pixel. */
function desenhar({ lado, cantos, barra }: Desenho): Buffer {
  const N = 4
  const linha = lado * 4 + 1
  const out = Buffer.alloc(lado * linha)
  for (let y = 0; y < lado; y++) {
    for (let x = 0; x < lado; x++) {
      let fundo = 0
      let verde = 0
      for (let s = 0; s < N * N; s++) {
        // O ponto da amostra, nas 32 unidades do favicon.
        const px = ((x + ((s % N) + 0.5) / N) * 32) / lado
        const py = ((y + (Math.floor(s / N) + 0.5) / N) * 32) / lado
        if (cantos && Math.max(4 - px, px - 28, 0) ** 2 + Math.max(4 - py, py - 28, 0) ** 2 > 16) continue
        if (Math.abs(px - 16) < 5 * barra && Math.abs(py - 16) < 10 * barra) verde++
        else fundo++
      }
      const dentro = fundo + verde
      const i = y * linha + 1 + x * 4
      for (let c = 0; c < 3; c++) out[i + c] = dentro ? Math.round((FUNDO[c]! * fundo + BARRA[c]! * verde) / dentro) : 0
      out[i + 3] = Math.round((255 * dentro) / (N * N))
    }
  }
  return out
}

function png(desenho: Desenho): Buffer {
  const bloco = (tipo: string, dados: Buffer) => {
    const corpo = Buffer.concat([Buffer.from(tipo, 'latin1'), dados])
    const b = Buffer.alloc(corpo.length + 8)
    b.writeUInt32BE(dados.length, 0)
    corpo.copy(b, 4)
    b.writeUInt32BE(crc32(corpo), corpo.length + 4)
    return b
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(desenho.lado, 0)
  ihdr.writeUInt32BE(desenho.lado, 4)
  ihdr.set([8, 6, 0, 0, 0], 8) // 8 bits por canal, RGBA, sem entrelaçar
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    bloco('IHDR', ihdr),
    bloco('IDAT', deflateSync(desenhar(desenho), { level: 9 })),
    bloco('IEND', Buffer.alloc(0)),
  ])
}

const pasta = join(import.meta.dirname, '../public/icons')
mkdirSync(pasta, { recursive: true })
for (const icone of ICONES) {
  const bytes = png(icone)
  writeFileSync(join(pasta, icone.nome), bytes)
  console.log(`${icone.nome}: ${icone.lado} x ${icone.lado}, ${bytes.length} bytes`)
}
