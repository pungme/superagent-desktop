/** Made-up invoices as real PDF files, and mails that carry them. No real company, person or number. */
const esc = (s: string): string => s.replace(/[\\()]/g, '\\$&').replace(/€/g, '\\200').replace(/£/g, '\\243').replace(/[À-ÿ]/g, (c) => `\\${c.charCodeAt(0).toString(8)}`)
export function pdf(lines: string[], o: { color?: string; extra?: string } = {}): Buffer {
  const text = lines.map((l, i) => `BT /F${i ? 1 : 2} ${i ? 11 : 20} Tf 60 ${770 - (i ? 30 + i * 20 : 0)} Td (${esc(l)}) Tj ET`).join('\n')
  const body = `${o.color ?? '0.05 0.45 0.42'} rg 0 822 595 20 re f 0.1 0.1 0.1 rg\n${text}`
  const objs = [
    `<< /Type /Catalog /Pages 2 0 R ${o.extra ?? ''} >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(body, 'latin1')} >>\nstream\n${body}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'
  ]
  let out = '%PDF-1.4\n'
  const at = objs.map((s, i) => {
    const here = out.length
    out += `${i + 1} 0 obj\n${s}\nendobj\n`
    return here
  })
  const xref = out.length
  out += `xref\n0 7\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer << /Size 7 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}
export interface Bill { company: string; number: string; date: string; net: string; tax: string; total: string; cur: string }
export const bill = (b: Bill, more: string[] = []): Buffer =>
  pdf([b.company, `Invoice number: ${b.number}`, `Invoice date: ${b.date}`, 'Bill to: Example Studio, 1 Sample Street', '', 'Service for the month', `Subtotal ${b.net} ${b.cur}`, `VAT ${b.tax} ${b.cur}`, `Total amount ${b.total} ${b.cur}`, ...more])

export function mail(o: { from: string; subject: string; text: string; files?: { name: string; data: Buffer; type?: string }[] }): string {
  const b = 'made-up-boundary'
  return [
    `From: ${o.from}`, `Subject: ${o.subject}`, 'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${b}"`, '',
    `--${b}`, 'Content-Type: text/plain; charset=utf-8', '', o.text,
    ...(o.files ?? []).flatMap((f) => [`--${b}`, `Content-Type: ${f.type ?? 'application/pdf'}; name="${f.name}"`, `Content-Disposition: attachment; filename="${f.name}"`, 'Content-Transfer-Encoding: base64', '', f.data.toString('base64').replace(/(.{76})/g, '$1\n')]),
    `--${b}--`, ''
  ].join('\n')
}
