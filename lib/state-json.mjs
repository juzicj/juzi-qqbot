import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// 每个文件独立维护恢复状态；坏文件且无可用备份时禁止用默认值覆盖。
export function createStateJson(file, { fallback, validate = isRecord, log = () => {} } = {}) {
  const backup = file.replace(/\.json$/, '') + '.bak.json'
  let blocked = false
  function read(target) {
    try {
      const text = fs.readFileSync(target, 'utf8')
      const value = JSON.parse(text.replace(/^\uFEFF/, ''))
      if (!validate(value)) throw new Error('状态结构无效')
      return { value, text }
    } catch (error) { return { error } }
  }
  function atomic(target, text) {
    const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`
    let fd
    try {
      fd = fs.openSync(tmp, 'wx', 0o600)
      fs.writeFileSync(fd, text, 'utf8')
      fs.fsyncSync(fd)
      fs.closeSync(fd)
      fd = undefined
      fs.renameSync(tmp, target)
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
      try { fs.unlinkSync(tmp) } catch {}
    }
  }
  function load() {
    const main = read(file)
    if (!main.error) { blocked = false; return main.value }
    const bak = read(backup)
    if (main.error.code === 'ENOENT' && bak.error?.code === 'ENOENT') {
      blocked = false
      return fallback()
    }
    if (main.error.code !== 'ENOENT') {
      log(`WARN ${path.basename(file)} 读取失败：${main.error.message}`)
      try { fs.copyFileSync(file, `${file}.corrupt-${Date.now()}-${randomUUID()}.json`, fs.constants.COPYFILE_EXCL) }
      catch (error) { log(`WARN 状态留证失败：${error.message}`) }
    }
    if (!bak.error) {
      blocked = false
      log(`WARN ${path.basename(file)} 已从备份恢复到内存`)
      return bak.value
    }
    blocked = true
    log(`WARN ${path.basename(file)} 无有效备份，暂用默认值且禁止写回，请人工恢复`)
    return fallback()
  }
  function save(value) {
    if (blocked) return false
    try {
      if (!validate(value)) throw new Error('拒绝写入无效状态结构')
      const text = JSON.stringify(value, null, 2)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const main = read(file)
      if (!main.error) atomic(backup, main.text)
      else if (main.error.code !== 'ENOENT' && !read(backup).value) {
        throw new Error('现有状态不可读且无有效备份，拒绝覆盖')
      }
      atomic(file, text)
      return true
    } catch (error) {
      log(`WARN 写 ${path.basename(file)} 失败：${error.message}`)
      return false
    }
  }
  return { load, save }
}
