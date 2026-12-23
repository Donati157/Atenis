// PDF mínimo de texto (sem dependências) para os testes reais: material de
// estudo ORIGINAL, sem direitos de terceiros. Fonte Helvetica, WinAnsi
// (acentos do português via escape octal). O servidor extrai com unpdf.

const esc = (s) =>
  [...s]
    .map((ch) => {
      const c = ch.charCodeAt(0)
      if (ch === "(" || ch === ")" || ch === "\\") return "\\" + ch
      if (c < 128) return ch
      if (c < 256) return "\\" + c.toString(8).padStart(3, "0")
      return "?"
    })
    .join("")

/** @param {string[]} lines uma linha de texto por linha da página */
export function textPdf(lines) {
  const content = ["BT", "/F1 11 Tf", "14 TL", "50 790 Td", ...lines.map((l) => `(${esc(l)}) '`), "ET"].join("\n")
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ]
  let out = "%PDF-1.4\n"
  const offsets = []
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"))
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = Buffer.byteLength(out, "latin1")
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, "latin1")
}

/** Apostila bilíngue de estequiometria (texto original, termos em inglês). */
export const BILINGUAL_HANDOUT = [
  "Química - Unit 4: Stoichiometry (apostila bilíngue)",
  "",
  "1. Mole ratio: a proporção entre os coeficientes da equação balanceada.",
  "   Em 2 H2 + O2 -> 2 H2O, o mole ratio H2 : H2O é 2 : 2.",
  "2. Limiting reactant: o reagente que acaba primeiro; ele define quanto",
  "   produto se forma. O outro é o excess reactant (sobra no final).",
  "3. Theoretical yield: a massa máxima de produto calculada a partir do",
  "   limiting reactant. Actual yield: o que foi obtido no laboratório.",
  "4. Percent yield = (actual yield / theoretical yield) x 100.",
  "",
  "Exemplo: 4 g de H2 (2 mol) reagem com 64 g de O2 (2 mol).",
  "Pelo mole ratio, 2 mol de H2 consomem só 1 mol de O2: o limiting",
  "reactant é o H2 e sobra 1 mol de O2 (excess reactant).",
  "Theoretical yield de H2O: 2 mol = 36 g. Se o actual yield foi 27 g,",
  "o percent yield é 75%.",
]
