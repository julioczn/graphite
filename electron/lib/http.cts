// fetch()-like request over node:http / node:https, for HTTP drivers that
// need custom TLS (CA, client certificate, verification mode) — the global
// fetch can't take those. Returns { ok, status, headers.get(), text(), json() }.
import http from 'node:http'
import https from 'node:https'

export interface RequestOptions {
  method?: string
  headers?: http.OutgoingHttpHeaders
  body?: string | Uint8Array
  signal?: AbortSignal
  /** TLS options (ca, cert, key, rejectUnauthorized…), used for https: only. */
  tls?: https.RequestOptions
}

export interface HttpResponse {
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  text(): Promise<string>
  json(): Promise<any>
}

function request(url: string | URL, { method = 'GET', headers = {}, body, signal, tls }: RequestOptions = {}): Promise<HttpResponse> {
  const u = new URL(url)
  const lib = u.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = lib.request(u, { method, headers, ...(u.protocol === 'https:' && tls ? tls : {}), signal }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve({
          // A response from http.request always has a status code.
          ok: res.statusCode! >= 200 && res.statusCode! < 300,
          status: res.statusCode!,
          headers: { get: (name) => { const v = res.headers[name.toLowerCase()]; return Array.isArray(v) ? v.join(', ') : v ?? null } },
          text: async () => text,
          json: async () => JSON.parse(text),
        })
      })
      res.on('error', reject)
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

export { request }
