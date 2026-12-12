import sys
p = '/opt/qqbot/tools/showcase.mjs'
with open(p, 'r', encoding='utf-8', newline='') as f:
    s = f.read()
if 'DASH_ROUTE' in s:
    print('ALREADY_PATCHED'); sys.exit(0)
marker = "    if (req.method === 'GET' && path === '/api/stream') {"
route = """    // DASH_ROUTE: 轻单工作台（Vite 构建产物，静态托管，路径白名单）
    if (req.method === 'GET' && (path === '/dash/' || path.startsWith('/dash/assets/'))) {
      const drel = path === '/dash/' ? 'index.html' : path.slice('/dash/'.length)
      if (!/^[a-zA-Z0-9._\/-]+$/.test(drel) || drel.indexOf('..') >= 0) {
        return json(res, 400, { error: '路径不合法' })
      }
      const dmime = drel.endsWith('.html') ? 'text/html; charset=utf-8'
        : drel.endsWith('.js') ? 'text/javascript; charset=utf-8'
        : drel.endsWith('.css') ? 'text/css; charset=utf-8'
        : drel.endsWith('.svg') ? 'image/svg+xml'
        : drel.endsWith('.woff2') ? 'font/woff2'
        : 'application/octet-stream'
      let dbuf
      try { dbuf = fs.readFileSync(TOOLS_DIR + '/dashboard/' + drel) }
      catch { return json(res, 404, { error: '没有这个文件' }) }
      res.writeHead(200, {
        'content-type': dmime,
        'content-length': dbuf.length,
        'cache-control': 'public, max-age=300',
      })
      return res.end(dbuf)
    }

"""
if marker not in s:
    print('MARKER_NOT_FOUND'); sys.exit(1)
s = s.replace(marker, route + marker, 1)
with open(p, 'w', encoding='utf-8', newline='') as f:
    f.write(s)
print('PATCHED')
