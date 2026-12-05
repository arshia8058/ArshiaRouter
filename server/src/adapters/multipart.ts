/** Minimal multipart/form-data helpers used to read and rewrite the `model` field without buffering files twice. */

export function getBoundary(contentType: string): string | null {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  return m ? (m[1] ?? m[2]).trim() : null;
}

interface FieldLocation {
  valueStart: number;
  valueEnd: number;
}

function findField(buf: Buffer, boundary: string, name: string): FieldLocation | null {
  const delim = Buffer.from(`--${boundary}`);
  let pos = buf.indexOf(delim);
  while (pos !== -1) {
    const headerStart = pos + delim.length + 2; // skip CRLF
    const headerEnd = buf.indexOf('\r\n\r\n', headerStart);
    if (headerEnd === -1) return null;
    const headers = buf.subarray(headerStart, headerEnd).toString('utf8');
    const next = buf.indexOf(delim, headerEnd + 4);
    if (next === -1) return null;
    const nameMatch = /content-disposition:[^\r\n]*\bname="([^"]*)"/i.exec(headers);
    if (nameMatch && nameMatch[1] === name && !/filename=/i.test(headers)) {
      return { valueStart: headerEnd + 4, valueEnd: next - 2 }; // strip CRLF before delimiter
    }
    pos = next;
  }
  return null;
}

export function readMultipartField(buf: Buffer, contentType: string, name: string): string | null {
  const boundary = getBoundary(contentType);
  if (!boundary) return null;
  const loc = findField(buf, boundary, name);
  return loc ? buf.subarray(loc.valueStart, loc.valueEnd).toString('utf8') : null;
}

export function replaceMultipartField(buf: Buffer, contentType: string, name: string, value: string): Buffer {
  const boundary = getBoundary(contentType);
  if (!boundary) return buf;
  const loc = findField(buf, boundary, name);
  if (!loc) return buf;
  return Buffer.concat([buf.subarray(0, loc.valueStart), Buffer.from(value, 'utf8'), buf.subarray(loc.valueEnd)]);
}
