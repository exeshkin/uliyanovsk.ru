const express = require('express')
const router = express.Router()
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const busboy = require('busboy')
const { pipeline } = require('stream')

const DATA_DIR = process.env.DATA_DIR
  ? require('path').resolve(process.env.DATA_DIR)
  : require('path').join(__dirname, '..', '..', 'uliyanovsk.ru', 'data')

// Корень сайта: по умолчанию папка на уровень выше data (../uliyanovsk.ru от админки)
const SITE_ROOT = process.env.SITE_ROOT
  ? path.resolve(process.env.SITE_ROOT)
  : path.resolve(DATA_DIR, '..')
const FILES_ROOT = path.join(SITE_ROOT, 'files')
const UPLOAD_TMP = path.join(FILES_ROOT, '.upload-tmp')
const MAX_UPLOAD_FILE_SIZE = (Number(process.env.MAX_UPLOAD_SIZE_MB) || 4096) * 1024 * 1024
const MIN_FREE_SPACE = 512 * 1024 * 1024

const readJson = (filename) => {
  const filePath = path.join(DATA_DIR, filename)
  const raw = fs.readFileSync(filePath, 'utf8')
  return JSON.parse(raw)
}

// Атомарная запись JSON (временный файл в той же папке + rename)
const writeJson = (filename, data) => {
  const filePath = path.join(DATA_DIR, filename)
  const content = JSON.stringify(data, null, '\t')
  let st = null
  try { st = fs.statSync(filePath) } catch (e) {}
  const tmpPath = path.join(DATA_DIR, '.' + filename + '.' + crypto.randomBytes(6).toString('hex') + '.tmp')
  try {
    fs.writeFileSync(tmpPath, content, 'utf8')
    if (st && process.platform !== 'win32') {
      try {
        fs.chmodSync(tmpPath, st.mode & 0o777)
        fs.chownSync(tmpPath, st.uid, st.gid)
      } catch (e) {}
    }
    fs.renameSync(tmpPath, filePath)
  } catch (e) {
    try { fs.unlinkSync(tmpPath) } catch (e2) {}
    throw e
  }
}

// --- STREAM ---
router.get('/stream', (req, res) => {
  try { res.json(readJson('stream.json')) } catch (e) { res.status(500).json({ error: 'Ошибка чтения файла' }) }
})
router.post('/stream', (req, res) => {
  try {
    const data = readJson('stream.json')
    data.stream.onOff = req.body.onOff
    if (req.body.next_stream) data.next_stream = req.body.next_stream
    writeJson('stream.json', data)
    res.json({ success: true })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})

// --- NOTIFY ---
router.get('/notify', (req, res) => {
  try { res.json(readJson('notify.json')) } catch (e) { res.status(500).json({ error: 'Ошибка чтения файла' }) }
})
router.post('/notify', (req, res) => {
  try {
    const data = readJson('notify.json')
    data.on = req.body.on
    if (req.body.date) data.date = req.body.date
    if (req.body.img) data.img = req.body.img
    writeJson('notify.json', data)
    res.json({ success: true })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})

// --- SERVICES ---
const isValidDateStr = (date) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const [y, m, d] = date.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

// ID записи: дата + порядковый номер среди записей за эту дату
const generateServiceId = (data, date) => {
  const existing = Object.keys(data).filter(k => k.startsWith(date + '-'))
  let nextIndex = existing.length + 1
  let id = `${date}-${nextIndex}`
  while (Object.prototype.hasOwnProperty.call(data, id)) {
    nextIndex++
    id = `${date}-${nextIndex}`
  }
  return id
}

// Ручное добавление (файлы уже загружены на сервер отдельно)
router.get('/services', (req, res) => {
  try { res.json(readJson('services.json')) } catch (e) { res.status(500).json({ error: 'Ошибка чтения файла' }) }
})
router.post('/services', (req, res) => {
  try {
    const data = readJson('services.json')
    const date = String((req.body && req.body.date) || '').trim()
    const minister = String((req.body && req.body.minister) || '').trim()
    const name = String((req.body && req.body.name) || '').trim()
    const fileName = String((req.body && req.body.fileName) || '').trim()

    if (!date || !minister || !name || !fileName) {
      return res.status(400).json({ error: 'Заполните все поля' })
    }
    if (!isValidDateStr(date)) {
      return res.status(400).json({ error: 'Укажите корректную дату' })
    }
    if (name.length > 500) {
      return res.status(400).json({ error: 'Слишком длинное название' })
    }
    if (fileName.length > 200 || fileName.includes('..') ||
      !/^[^\/\\:*?"<>|\u0000-\u001f]+$/.test(fileName)) {
      return res.status(400).json({ error: 'Недопустимое имя файла' })
    }
    const ministers = readJson('ministers.json')
    if (!ministers[minister]) {
      return res.status(400).json({ error: 'Служитель не найден в ministers.json' })
    }

    const id = generateServiceId(data, date)
    data[id] = { date, minister, name, fileName }
    writeJson('services.json', data)
    res.json({ success: true, id })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})
router.get('/services/files', (req, res) => {
  try {
    const data = readJson('services.json')
    const ministers = readJson('ministers.json')
    const files = []
    for (const id of Object.keys(data)) {
      const item = data[id]
      if (!item) continue
      for (const f of getServiceFileStatus(item, ministers)) {
        if (f.exists) files.push({ ...f, id: String(id) })
      }
    }
    res.json({ files })
  } catch (e) { res.status(500).json({ error: 'Ошибка чтения файла' }) }
})
router.get('/services/:id/files', (req, res) => {
  try {
    const data = readJson('services.json')
    const id = decodeURIComponent(req.params.id)
    if (!data[id]) return res.status(404).json({ error: 'Запись не найдена' })
    const ministers = readJson('ministers.json')
    res.json({ files: getServiceFileStatus(data[id], ministers) })
  } catch (e) { res.status(500).json({ error: 'Ошибка чтения файла' }) }
})
router.delete('/services/:id', (req, res) => {
  try {
    const data = readJson('services.json')
    const id = decodeURIComponent(req.params.id)
    if (!data[id]) return res.status(404).json({ error: 'Запись не найдена' })
    const item = data[id]
    const deleteFiles = req.query.deleteFiles === '1' || req.query.deleteFiles === 'true'
    let ministers = null
    let referenced = null
    if (deleteFiles) {
      ministers = readJson('ministers.json')
      referenced = getReferencedServicePaths(data, id, ministers)
    }
    delete data[id]
    writeJson('services.json', data)
    const removedFiles = deleteFiles ? deleteServiceFiles(item, ministers, referenced) : []
    res.json({ success: true, removedFiles })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})
router.patch('/services/:id/visibility', (req, res) => {
  try {
    const data = readJson('services.json')
    const id = decodeURIComponent(req.params.id)
    if (!data[id]) return res.status(404).json({ error: 'Запись не найдена' })
    const hidden = typeof req.body.hidden === 'boolean' ? req.body.hidden : !data[id].hidden
    if (hidden) {
      data[id].hidden = true
    } else {
      delete data[id].hidden
    }
    writeJson('services.json', data)
    res.json({ success: true, hidden })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})

// --- ЗАГРУЗКА ФАЙЛОВ СЛУЖЕНИЯ (mp3 + mp4 + webp) ---
const safeUnlink = (p) => {
  try { fs.unlinkSync(p) } catch (e) {}
}

const isInsideDir = (root, target) => {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

const resolveSitePath = (rel) => {
  const cleaned = String(rel || '').replace(/^\/+/, '')
  const p = path.resolve(SITE_ROOT, cleaned)
  if (!isInsideDir(SITE_ROOT, p)) throw new Error('Недопустимый путь к папке')
  return p
}

const sanitizeFileName = (name) => {
  const s = String(name || '').trim()
  if (!s || s.length > 200) return null
  if (!/^[A-Za-z0-9_\-()]+$/.test(s)) return null
  if (s.includes('..')) return null
  return s
}

const isValidServiceFileName = (fileName) => {
  const s = String(fileName || '').trim()
  if (!s || s.length > 200 || s.includes('..')) return false
  return /^[^\/\\:*?"<>|\u0000-\u001f]+$/.test(s)
}

const getServiceTargets = (item, ministers) => {
  if (!item || !item.minister || !item.fileName) return null
  const fileName = String(item.fileName).trim()
  if (!isValidServiceFileName(fileName)) return null
  const m = ministers && ministers[item.minister]
  if (!m || !m.pathMp3 || !m.pathMp4) return null
  try {
    const dirMp3 = resolveSitePath(m.pathMp3)
    const dirMp4 = resolveSitePath(m.pathMp4)
    const dirWebp = path.join(dirMp4, 'posters')
    const targets = {
      mp3: path.join(dirMp3, fileName + '.mp3'),
      mp4: path.join(dirMp4, fileName + '.mp4'),
      webp: path.join(dirWebp, fileName + '.webp')
    }
    for (const type of ['mp3', 'mp4', 'webp']) {
      if (!isInsideDir(FILES_ROOT, targets[type])) return null
    }
    return targets
  } catch (e) {
    return null
  }
}

const relServicePath = (p) => path.relative(SITE_ROOT, p).split(path.sep).join('/')

const getServiceFileStatus = (item, ministers) => {
  const targets = getServiceTargets(item, ministers)
  return ['mp3', 'mp4', 'webp'].map(type => {
    const target = targets ? targets[type] : null
    return {
      type,
      path: target ? relServicePath(target) : null,
      exists: !!(target && fs.existsSync(target))
    }
  })
}

const getReferencedServicePaths = (data, excludeId, ministers) => {
  const set = new Set()
  for (const id of Object.keys(data || {})) {
    if (excludeId != null && String(id) === String(excludeId)) continue
    const targets = getServiceTargets(data[id], ministers)
    if (!targets) continue
    for (const type of ['mp3', 'mp4', 'webp']) set.add(targets[type])
  }
  return set
}

const deleteServiceFiles = (item, ministers, referenced) => {
  const removed = []
  const targets = getServiceTargets(item, ministers)
  if (!targets) return removed
  for (const type of ['mp3', 'mp4', 'webp']) {
    const target = targets[type]
    if (!target || (referenced && referenced.has(target))) continue
    try {
      if (fs.existsSync(target)) {
        fs.unlinkSync(target)
        removed.push(relServicePath(target))
      }
    } catch (e) {}
  }
  return removed
}

const readHeadBytes = (filePath, len) => {
  const fd = fs.openSync(filePath, 'r')
  try {
    const buf = Buffer.alloc(len)
    const n = fs.readSync(fd, buf, 0, len, 0)
    return buf.subarray(0, n)
  } finally {
    fs.closeSync(fd)
  }
}

const validateFileSignature = (head, ext) => {
  if (ext === 'mp3') {
    if (head.length >= 3 && head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) return true // ID3
    if (head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0) return true // MPEG frame sync
    return false
  }
  if (ext === 'mp4') {
    for (let i = 4; i + 4 <= Math.min(head.length, 64); i++) {
      if (head[i] === 0x66 && head[i + 1] === 0x74 && head[i + 2] === 0x79 && head[i + 3] === 0x70) return true // 'ftyp'
    }
    return false
  }
  if (ext === 'webp') {
    return head.length >= 12 &&
      head.subarray(0, 4).toString('ascii') === 'RIFF' &&
      head.subarray(8, 12).toString('ascii') === 'WEBP'
  }
  return false
}

const cleanupStaleStaging = () => {
  try {
    const now = Date.now()
    for (const name of fs.readdirSync(UPLOAD_TMP)) {
      const fp = path.join(UPLOAD_TMP, name)
      try {
        const st = fs.statSync(fp)
        if (st.isFile() && now - st.mtimeMs > 24 * 3600 * 1000) safeUnlink(fp)
      } catch (e) {}
    }
  } catch (e) {}
}

const applyOwnerPerms = (filePath, refStat) => {
  if (process.platform === 'win32' || !refStat) return
  try {
    fs.chmodSync(filePath, refStat.mode & 0o777)
    fs.chownSync(filePath, refStat.uid, refStat.gid)
  } catch (e) {}
}

async function handleServiceUpload(req, res) {
  const contentType = req.headers['content-type'] || ''
  if (!contentType.startsWith('multipart/form-data')) {
    return res.status(400).json({ error: 'Ожидается multipart/form-data' })
  }

  fs.mkdirSync(UPLOAD_TMP, { recursive: true })
  cleanupStaleStaging()

  let bb
  try {
    bb = busboy({
      headers: req.headers,
      limits: {
        fileSize: MAX_UPLOAD_FILE_SIZE,
        files: 3,
        fields: 20,
        fieldSize: 8192
      }
    })
  } catch (e) {
    return res.status(400).json({ error: 'Некорректный запрос загрузки' })
  }

  const fields = {}
  const staged = {} // ext -> { tmpPath, size, tooLarge }
  const filePromises = []
  let filesError = null

  const cleanupStaged = () => {
    for (const ext of Object.keys(staged)) safeUnlink(staged[ext].tmpPath)
  }

  bb.on('field', (name, value, info) => {
    if (info && info.valueTruncated) return
    if (['date', 'minister', 'name', 'fileName'].includes(name)) {
      fields[name] = value
    }
  })

  bb.on('file', (name, stream, info) => {
    const ext = name
    if (!['mp3', 'mp4', 'webp'].includes(ext)) {
      filesError = filesError || 'Недопустимое поле файла'
      stream.resume()
      return
    }
    if (staged[ext]) {
      filesError = filesError || 'Файл передан дважды'
      stream.resume()
      return
    }
    const tmpPath = path.join(UPLOAD_TMP, 'up-' + crypto.randomBytes(12).toString('hex') + '.' + ext + '.part')
    staged[ext] = { tmpPath, size: 0, tooLarge: false }
    stream.on('data', (chunk) => { staged[ext].size += chunk.length })
    stream.on('limit', () => { staged[ext].tooLarge = true })
    const ws = fs.createWriteStream(tmpPath)
    filePromises.push(new Promise((resolve, reject) => {
      pipeline(stream, ws, (err) => {
        if (err) return reject(err)
        if (staged[ext].tooLarge) {
          const e = new Error('Файл слишком большой')
          e.code = 'TOO_LARGE'
          return reject(e)
        }
        resolve()
      })
    }))
  })

  bb.on('filesLimit', () => { filesError = filesError || 'Слишком много файлов' })
  bb.on('partsLimit', () => { filesError = filesError || 'Слишком много частей запроса' })
  bb.on('fieldsLimit', () => { filesError = filesError || 'Слишком много полей' })

  const busboyDone = new Promise((resolve, reject) => {
    bb.on('close', resolve)
    bb.on('error', reject)
    req.on('aborted', () => reject(new Error('Загрузка прервана')))
  })

  req.pipe(bb)

  try {
    await busboyDone
    await Promise.all(filePromises)
  } catch (e) {
    // Дожидаемся завершения всех потоков записи, чтобы не было незакрытых/необработанных промисов
    await Promise.allSettled(filePromises)
    cleanupStaged()
    if (e && e.code === 'TOO_LARGE') {
      return res.status(413).json({ error: `Файл слишком большой (максимум ${Math.round(MAX_UPLOAD_FILE_SIZE / (1024 * 1024))} МБ)` })
    }
    return res.status(400).json({ error: 'Ошибка приёма файлов: ' + (e && e.message ? e.message : 'неизвестная ошибка') })
  }

  if (filesError) {
    cleanupStaged()
    return res.status(400).json({ error: filesError })
  }

  // Проверка полей
  const date = String(fields.date || '').trim()
  const minister = String(fields.minister || '').trim()
  const name = String(fields.name || '').trim()
  const fileName = sanitizeFileName(fields.fileName)

  if (!isValidDateStr(date)) { cleanupStaged(); return res.status(400).json({ error: 'Укажите корректную дату' }) }
  if (!minister) { cleanupStaged(); return res.status(400).json({ error: 'Укажите служителя' }) }
  if (!name || name.length > 500) { cleanupStaged(); return res.status(400).json({ error: 'Укажите название проповеди' }) }
  if (!fileName) { cleanupStaged(); return res.status(400).json({ error: 'Недопустимое имя файла (только латиница, цифры, _ - ( ) )' }) }

  for (const ext of ['mp3', 'mp4', 'webp']) {
    if (!staged[ext]) {
      cleanupStaged()
      return res.status(400).json({ error: `Не загружен файл .${ext}` })
    }
  }

  // Проверка форматов по сигнатуре
  for (const ext of ['mp3', 'mp4', 'webp']) {
    let ok = false
    try { ok = validateFileSignature(readHeadBytes(staged[ext].tmpPath, 64), ext) } catch (e) {}
    if (!ok) {
      cleanupStaged()
      return res.status(400).json({ error: `Файл .${ext} не распознан как корректный ${ext.toUpperCase()}` })
    }
  }

  // Проверка свободного места (файлы и staging лежат на одном разделе files)
  const totalBytes = staged.mp3.size + staged.mp4.size + staged.webp.size
  try {
    const st = fs.statfsSync(FILES_ROOT)
    const avail = Number(st.bavail) * Number(st.bsize)
    if (avail < totalBytes + MIN_FREE_SPACE) {
      cleanupStaged()
      return res.status(507).json({ error: 'Недостаточно места на диске сервера' })
    }
  } catch (e) {}

  // Пути назначения
  let targets, dirMp3, dirMp4, dirPosters
  try {
    const ministers = readJson('ministers.json')
    const m = ministers[minister]
    if (!m || !m.pathMp3 || !m.pathMp4) {
      cleanupStaged()
      return res.status(400).json({ error: 'Служитель не найден в ministers.json' })
    }
    dirMp3 = resolveSitePath(m.pathMp3)
    dirMp4 = resolveSitePath(m.pathMp4)
    dirPosters = path.join(dirMp4, 'posters')
    if (!isInsideDir(SITE_ROOT, dirPosters)) throw new Error('Недопустимый путь')
    targets = {
      mp3: path.join(dirMp3, fileName + '.mp3'),
      mp4: path.join(dirMp4, fileName + '.mp4'),
      webp: path.join(dirPosters, fileName + '.webp')
    }
    for (const ext of ['mp3', 'mp4', 'webp']) {
      if (!isInsideDir(FILES_ROOT, targets[ext])) throw new Error('Недопустимый путь')
    }
  } catch (e) {
    cleanupStaged()
    return res.status(500).json({ error: 'Ошибка определения путей: ' + (e.message || '') })
  }

  // Данные services.json и ID (алгоритм: дата + номер)
  let data, id
  try {
    data = readJson('services.json')
    id = generateServiceId(data, date)
  } catch (e) {
    cleanupStaged()
    return res.status(500).json({ error: 'Ошибка чтения services.json' })
  }

  const newData = { ...data, [id]: { date, minister, name, fileName } }
  const jsonPath = path.join(DATA_DIR, 'services.json')
  const jsonTmp = path.join(DATA_DIR, '.services.' + crypto.randomBytes(8).toString('hex') + '.tmp')
  let jsonStat = null
  try { jsonStat = fs.statSync(jsonPath) } catch (e) {}

  const backups = []
  const created = []
  let committed = false

  try {
    fs.writeFileSync(jsonTmp, JSON.stringify(newData, null, '\t'), 'utf8')

    fs.mkdirSync(dirMp3, { recursive: true })
    fs.mkdirSync(dirMp4, { recursive: true })
    fs.mkdirSync(dirPosters, { recursive: true })

    for (const ext of ['mp3', 'mp4', 'webp']) {
      const dest = targets[ext]
      const src = staged[ext].tmpPath
      let destStat = null
      let dirStat = null
      try { destStat = fs.statSync(dest) } catch (e) {}
      if (destStat) {
        const bak = dest + '.bak-' + crypto.randomBytes(4).toString('hex')
        fs.renameSync(dest, bak)
        backups.push({ dest, bak })
      } else {
        try { dirStat = fs.statSync(path.dirname(dest)) } catch (e) {}
      }
      fs.renameSync(src, dest)
      delete staged[ext]
      created.push(dest)
      if (destStat) {
        // Перезапись: сохраняем права и владельца прежнего файла
        applyOwnerPerms(dest, destStat)
      } else if (dirStat) {
        // Новый файл: владелец как у папки, права 644
        applyOwnerPerms(dest, { uid: dirStat.uid, gid: dirStat.gid, mode: 0o644 })
      }
    }

    if (jsonStat && process.platform !== 'win32') {
      try {
        fs.chmodSync(jsonTmp, jsonStat.mode & 0o777)
        fs.chownSync(jsonTmp, jsonStat.uid, jsonStat.gid)
      } catch (e) {}
    }
    fs.renameSync(jsonTmp, jsonPath)
    committed = true
  } catch (e) {
    // Откат: удаляем новые файлы, возвращаем старые из .bak
    for (const p of created) safeUnlink(p)
    for (const b of backups) {
      try { fs.renameSync(b.bak, b.dest) } catch (e2) { console.error('upload rollback:', e2) }
    }
    safeUnlink(jsonTmp)
    cleanupStaged()
    return res.status(500).json({ error: 'Ошибка сохранения: ' + (e.message || 'неизвестная ошибка') })
  }

  if (committed) {
    for (const b of backups) safeUnlink(b.bak)
    cleanupStaged()
    return res.json({ success: true, id })
  }
}

router.post('/services/upload', (req, res) => {
  handleServiceUpload(req, res).catch((e) => {
    console.error('services/upload:', e)
    if (!res.headersSent) res.status(500).json({ error: 'Ошибка загрузки' })
  })
})

// --- MINISTERS ---
router.get('/ministers', (req, res) => {
  try { res.json(readJson('ministers.json')) } catch (e) { res.status(500).json({ error: 'Ошибка чтения файла' }) }
})
router.post('/ministers', (req, res) => {
  try {
    const data = readJson('ministers.json')
    const { name, link, pathMp3, pathMp4 } = req.body
    if (!name || !link || !pathMp3 || !pathMp4) return res.status(400).json({ error: 'Заполните все поля' })
    data[name] = { link, pathMp3, pathMp4 }
    writeJson('ministers.json', data)
    res.json({ success: true })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})
router.delete('/ministers/:name', (req, res) => {
  try {
    const data = readJson('ministers.json')
    const name = decodeURIComponent(req.params.name)
    if (!data[name]) return res.status(404).json({ error: 'Служитель не найден' })
    delete data[name]
    writeJson('ministers.json', data)
    res.json({ success: true })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})

// --- MESSAGES ---
router.get('/messages', (req, res) => {
  try { res.json(readJson('message.json')) } catch (e) { res.status(500).json({ error: 'Ошибка чтения файла' }) }
})
router.post('/messages', (req, res) => {
  try {
    const data = readJson('message.json')
    const { date, name, fileName } = req.body
    if (!date || !name || !fileName) return res.status(400).json({ error: 'Заполните все поля' })
    const existing = Object.keys(data).filter(k => k.startsWith(date + '-'))
    const nextIndex = existing.length + 1
    const id = `${date}-${nextIndex}`
    if (data[id]) return res.status(400).json({ error: 'Запись с таким ID уже существует' })
    data[id] = { name, fileName }
    writeJson('message.json', data)
    res.json({ success: true, id })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})
router.delete('/messages/:id', (req, res) => {
  try {
    const data = readJson('message.json')
    const id = decodeURIComponent(req.params.id)
    if (!data[id]) return res.status(404).json({ error: 'Запись не найдена' })
    delete data[id]
    writeJson('message.json', data)
    res.json({ success: true })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})

// --- PSALMS ---
const PSALM_NEW_MARK = '✳'

const isValidPsalmYear = (year) => /^\d{4}$/.test(String(year)) && Number(year) >= 2000 && Number(year) <= 2100

const stripPsalmNewMark = (name) => String(name == null ? '' : name).trim().replace(/^\s*✳\s*/, '').trim()
const isPsalmNewName = (name) => /^\s*✳\s*/.test(String(name == null ? '' : name))
const buildPsalmName = (name, isNew) => {
  const clean = stripPsalmNewMark(name)
  return isNew ? PSALM_NEW_MARK + ' ' + clean : clean
}

const isValidPsalmUploadFileName = (fileName) => sanitizeFileName(fileName) !== null
const isValidManualPsalmFileName = (fileName) => {
  const s = String(fileName || '').trim()
  if (!s || s.length > 200 || s.includes('..')) return false
  return /^[^\/\\:*?"<>|\u0000-\u001f]+$/.test(s)
}

const getPsalmTargets = (year, fileName) => {
  const dirMp3 = path.join(FILES_ROOT, 'mp3', 'songs', String(year))
  const dirMp4 = path.join(FILES_ROOT, 'video', 'songs', String(year))
  const dirWebp = path.join(dirMp4, 'poster-psalms')
  return {
    dirs: { mp3: dirMp3, mp4: dirMp4, webp: dirWebp },
    files: {
      mp3: path.join(dirMp3, fileName + '.mp3'),
      mp4: path.join(dirMp4, fileName + '.mp4'),
      webp: path.join(dirWebp, fileName + '.webp')
    }
  }
}

const getSafePsalmTarget = (year, fileName, ext) => {
  if (!isValidPsalmYear(year) || !fileName) return null
  if (!['mp3', 'mp4', 'webp'].includes(ext)) return null
  const target = path.resolve(getPsalmTargets(year, fileName).files[ext])
  if (!isInsideDir(FILES_ROOT, target)) return null
  return target
}

const relSitePath = (p) => path.relative(SITE_ROOT, p).split(path.sep).join('/')

const getPsalmFileStatus = (year, fileName) => ['mp3', 'mp4', 'webp'].map(type => {
  const target = getSafePsalmTarget(year, fileName, type)
  return {
    type,
    path: target ? relSitePath(target) : null,
    exists: !!(target && fs.existsSync(target))
  }
})

const nextPsalmNum = (yearData) => {
  const nums = Object.keys(yearData || {}).map(Number).filter(Number.isFinite)
  return nums.length ? Math.max(...nums) + 1 : 1
}

const getReferencedPsalmPaths = (data, exclude) => {
  const set = new Set()
  const psalms = (data && data.psalms) || {}
  for (const y of Object.keys(psalms)) {
    const entries = psalms[y] || {}
    for (const num of Object.keys(entries)) {
      if (exclude && exclude.all) {
        if (String(exclude.year) === String(y)) continue
      } else if (exclude && String(exclude.year) === String(y) && String(exclude.num) === String(num)) {
        continue
      }
      const fn = entries[num] && entries[num].fileName
      if (!fn) continue
      for (const type of ['mp3', 'mp4', 'webp']) {
        const target = getSafePsalmTarget(y, fn, type)
        if (target) set.add(target)
      }
    }
  }
  return set
}

const deletePsalmFiles = (year, fileName, referenced) => {
  const removed = []
  if (!fileName) return removed
  for (const type of ['mp3', 'mp4', 'webp']) {
    const target = getSafePsalmTarget(year, fileName, type)
    if (!target) continue
    if (referenced && referenced.has(target)) continue
    try {
      if (fs.existsSync(target)) {
        fs.unlinkSync(target)
        removed.push(relSitePath(target))
      }
    } catch (e) {}
  }
  return removed
}

router.get('/psalms', (req, res) => {
  try { res.json(readJson('psalms.json')) } catch (e) { res.status(500).json({ error: 'Ошибка чтения файла' }) }
})
router.get('/psalms/:year/:num/files', (req, res) => {
  try {
    const data = readJson('psalms.json')
    const { year, num } = req.params
    const item = data.psalms && data.psalms[year] && data.psalms[year][num]
    if (!item) return res.status(404).json({ error: 'Запись не найдена' })
    res.json({ files: getPsalmFileStatus(year, item.fileName) })
  } catch (e) { res.status(500).json({ error: 'Ошибка чтения файла' }) }
})
router.get('/psalms/:year/files', (req, res) => {
  try {
    const data = readJson('psalms.json')
    const { year } = req.params
    const entries = data.psalms && data.psalms[year]
    if (!entries) return res.status(404).json({ error: 'Год не найден' })
    const files = []
    for (const num of Object.keys(entries)) {
      const item = entries[num]
      if (!item) continue
      for (const f of getPsalmFileStatus(year, item.fileName)) {
        if (f.exists) files.push({ ...f, num: String(num) })
      }
    }
    res.json({ files })
  } catch (e) { res.status(500).json({ error: 'Ошибка чтения файла' }) }
})
router.post('/psalms', (req, res) => {
  try {
    const data = readJson('psalms.json')
    const body = req.body || {}
    const year = String(body.year || '').trim()
    const name = stripPsalmNewMark(body.name)
    const fileName = String(body.fileName || '').trim()
    const hasVideo = body.hasVideo === true || body.hasVideo === 'true'
    const isNew = typeof body.isNew === 'boolean'
      ? body.isNew
      : !(body.isNew === 'false' || body.isNew === false)

    if (!isValidPsalmYear(year)) return res.status(400).json({ error: 'Укажите корректный год' })
    if (!name) return res.status(400).json({ error: 'Заполните все поля' })
    if (name.length > 500) return res.status(400).json({ error: 'Слишком длинное название' })
    if (!isValidManualPsalmFileName(fileName)) return res.status(400).json({ error: 'Недопустимое имя файла' })

    if (!data.psalms) data.psalms = {}
    if (!data.psalms[year]) data.psalms[year] = {}
    const dup = Object.entries(data.psalms[year]).find(([k, item]) => item && item.fileName === fileName)
    if (dup) return res.status(400).json({ error: `Псалом с таким именем файла уже существует (№${dup[0]})` })

    const nextNum = nextPsalmNum(data.psalms[year])
    data.psalms[year][String(nextNum)] = {
      name: buildPsalmName(name, isNew),
      fileName,
      hasVideo
    }
    writeJson('psalms.json', data)
    res.json({ success: true, num: nextNum })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})
router.patch('/psalms/:year/:num/new', (req, res) => {
  try {
    const data = readJson('psalms.json')
    const { year, num } = req.params
    const item = data.psalms && data.psalms[year] && data.psalms[year][num]
    if (!item) return res.status(404).json({ error: 'Запись не найдена' })
    const body = req.body || {}
    const isNew = typeof body.isNew === 'boolean' ? body.isNew : !isPsalmNewName(item.name)
    item.name = buildPsalmName(item.name, isNew)
    writeJson('psalms.json', data)
    res.json({ success: true, isNew, name: item.name })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})
router.patch('/psalms/:year/order', (req, res) => {
  try {
    const data = readJson('psalms.json')
    const { year } = req.params
    const yearData = data.psalms && data.psalms[year]
    if (!yearData) return res.status(404).json({ error: 'Год не найден' })
    const rawOrder = req.body && req.body.order
    if (!Array.isArray(rawOrder)) return res.status(400).json({ error: 'Некорректный порядок записей' })
    const order = rawOrder.map(String)
    const existingKeys = Object.keys(yearData)
    if (order.length !== existingKeys.length) return res.status(400).json({ error: 'Список записей устарел, обновите страницу' })
    const existingSet = new Set(existingKeys)
    const seen = new Set()
    for (const key of order) {
      if (!existingSet.has(key) || seen.has(key)) {
        return res.status(400).json({ error: 'Список записей устарел, обновите страницу' })
      }
      seen.add(key)
    }
    const total = order.length
    const newYearData = {}
    order.forEach((oldKey, idx) => {
      newYearData[String(total - idx)] = yearData[oldKey]
    })
    data.psalms[year] = newYearData
    writeJson('psalms.json', data)
    res.json({ success: true })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})
router.delete('/psalms/:year/:num', (req, res) => {
  try {
    const data = readJson('psalms.json')
    const { year, num } = req.params
    if (!data.psalms || !data.psalms[year] || !data.psalms[year][num]) {
      return res.status(404).json({ error: 'Запись не найдена' })
    }
    const item = data.psalms[year][num]
    const deleteFiles = req.query.deleteFiles === '1' || req.query.deleteFiles === 'true'
    const referenced = deleteFiles ? getReferencedPsalmPaths(data, { year, num }) : null
    delete data.psalms[year][num]
    if (Object.keys(data.psalms[year]).length === 0) delete data.psalms[year]
    writeJson('psalms.json', data)
    const removedFiles = deleteFiles ? deletePsalmFiles(year, item.fileName, referenced) : []
    res.json({ success: true, removedFiles })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})
router.delete('/psalms/:year', (req, res) => {
  try {
    const data = readJson('psalms.json')
    const { year } = req.params
    if (!data.psalms || !data.psalms[year]) return res.status(404).json({ error: 'Год не найден' })
    const deleteFiles = req.query.deleteFiles === '1' || req.query.deleteFiles === 'true'
    const entries = Object.values(data.psalms[year] || {})
    const referenced = deleteFiles ? getReferencedPsalmPaths(data, { year, all: true }) : null
    delete data.psalms[year]
    writeJson('psalms.json', data)
    const removedFiles = []
    if (deleteFiles) {
      for (const item of entries) {
        if (!item || !item.fileName) continue
        removedFiles.push(...deletePsalmFiles(year, item.fileName, referenced))
      }
    }
    res.json({ success: true, removedFiles })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})

// --- ЗАГРУЗКА ФАЙЛОВ ПСАЛМА (mp3 + опционально mp4 + webp) ---
async function handlePsalmUpload(req, res) {
  const contentType = req.headers['content-type'] || ''
  if (!contentType.startsWith('multipart/form-data')) {
    return res.status(400).json({ error: 'Ожидается multipart/form-data' })
  }

  fs.mkdirSync(UPLOAD_TMP, { recursive: true })
  cleanupStaleStaging()

  let bb
  try {
    bb = busboy({
      headers: req.headers,
      limits: {
        fileSize: MAX_UPLOAD_FILE_SIZE,
        files: 3,
        fields: 20,
        fieldSize: 8192
      }
    })
  } catch (e) {
    return res.status(400).json({ error: 'Некорректный запрос загрузки' })
  }

  const fields = {}
  const staged = {}
  const filePromises = []
  let filesError = null

  const cleanupStaged = () => {
    for (const ext of Object.keys(staged)) safeUnlink(staged[ext].tmpPath)
  }

  bb.on('field', (name, value, info) => {
    if (info && info.valueTruncated) return
    if (['year', 'name', 'fileName', 'isNew'].includes(name)) {
      fields[name] = value
    }
  })

  bb.on('file', (name, stream, info) => {
    const ext = name
    if (!['mp3', 'mp4', 'webp'].includes(ext)) {
      filesError = filesError || 'Недопустимое поле файла'
      stream.resume()
      return
    }
    if (staged[ext]) {
      filesError = filesError || 'Файл передан дважды'
      stream.resume()
      return
    }
    const tmpPath = path.join(UPLOAD_TMP, 'ps-' + crypto.randomBytes(12).toString('hex') + '.' + ext + '.part')
    staged[ext] = { tmpPath, size: 0, tooLarge: false }
    stream.on('data', (chunk) => { staged[ext].size += chunk.length })
    stream.on('limit', () => { staged[ext].tooLarge = true })
    const ws = fs.createWriteStream(tmpPath)
    filePromises.push(new Promise((resolve, reject) => {
      pipeline(stream, ws, (err) => {
        if (err) return reject(err)
        if (staged[ext].tooLarge) {
          const e = new Error('Файл слишком большой')
          e.code = 'TOO_LARGE'
          return reject(e)
        }
        resolve()
      })
    }))
  })

  bb.on('filesLimit', () => { filesError = filesError || 'Слишком много файлов' })
  bb.on('partsLimit', () => { filesError = filesError || 'Слишком много частей запроса' })
  bb.on('fieldsLimit', () => { filesError = filesError || 'Слишком много полей' })

  const busboyDone = new Promise((resolve, reject) => {
    bb.on('close', resolve)
    bb.on('error', reject)
    req.on('aborted', () => reject(new Error('Загрузка прервана')))
  })

  req.pipe(bb)

  try {
    await busboyDone
    await Promise.all(filePromises)
  } catch (e) {
    await Promise.allSettled(filePromises)
    cleanupStaged()
    if (e && e.code === 'TOO_LARGE') {
      return res.status(413).json({ error: `Файл слишком большой (максимум ${Math.round(MAX_UPLOAD_FILE_SIZE / (1024 * 1024))} МБ)` })
    }
    return res.status(400).json({ error: 'Ошибка приёма файлов: ' + (e && e.message ? e.message : 'неизвестная ошибка') })
  }

  if (filesError) {
    cleanupStaged()
    return res.status(400).json({ error: filesError })
  }

  const year = String(fields.year || '').trim()
  const name = stripPsalmNewMark(fields.name)
  const fileName = sanitizeFileName(fields.fileName)
  const isNew = !(fields.isNew === 'false' || fields.isNew === false)

  if (!isValidPsalmYear(year)) { cleanupStaged(); return res.status(400).json({ error: 'Укажите корректный год' }) }
  if (!name || name.length > 500) { cleanupStaged(); return res.status(400).json({ error: 'Укажите название псалма' }) }
  if (!fileName) { cleanupStaged(); return res.status(400).json({ error: 'Недопустимое имя файла (только латиница, цифры, _ - ( ) )' }) }
  if (!staged.mp3) { cleanupStaged(); return res.status(400).json({ error: 'Не загружен файл .mp3' }) }
  if (staged.webp && !staged.mp4) { cleanupStaged(); return res.status(400).json({ error: 'Файл .webp можно загрузить только вместе с .mp4' }) }
  if (staged.mp4 && !staged.webp) { cleanupStaged(); return res.status(400).json({ error: 'Не загружен файл .webp для видео' }) }

  const presentExts = ['mp3']
  if (staged.mp4) presentExts.push('mp4', 'webp')

  for (const ext of presentExts) {
    let ok = false
    try { ok = validateFileSignature(readHeadBytes(staged[ext].tmpPath, 64), ext) } catch (e) {}
    if (!ok) {
      cleanupStaged()
      return res.status(400).json({ error: `Файл .${ext} не распознан как корректный ${ext.toUpperCase()}` })
    }
  }

  const totalBytes = presentExts.reduce((sum, ext) => sum + staged[ext].size, 0)
  try {
    const st = fs.statfsSync(FILES_ROOT)
    const avail = Number(st.bavail) * Number(st.bsize)
    if (avail < totalBytes + MIN_FREE_SPACE) {
      cleanupStaged()
      return res.status(507).json({ error: 'Недостаточно места на диске сервера' })
    }
  } catch (e) {}

  let targets
  try {
    targets = getPsalmTargets(year, fileName)
    for (const ext of presentExts) {
      const dest = path.resolve(targets.files[ext])
      if (!isInsideDir(FILES_ROOT, dest)) throw new Error('Недопустимый путь')
      targets.files[ext] = dest
    }
  } catch (e) {
    cleanupStaged()
    return res.status(500).json({ error: 'Ошибка определения путей: ' + (e.message || '') })
  }

  let newData, num, updated
  try {
    const data = readJson('psalms.json')
    if (!data.psalms) data.psalms = {}
    if (!data.psalms[year]) data.psalms[year] = {}
    const yearData = data.psalms[year]
    const existingEntry = Object.entries(yearData).find(([k, item]) => item && item.fileName === fileName)
    updated = !!existingEntry
    num = updated ? existingEntry[0] : String(nextPsalmNum(yearData))
    const entry = {
      name: buildPsalmName(name, isNew),
      fileName,
      hasVideo: !!staged.mp4
    }
    newData = {
      ...data,
      psalms: {
        ...data.psalms,
        [year]: { ...yearData, [num]: entry }
      }
    }
  } catch (e) {
    cleanupStaged()
    return res.status(500).json({ error: 'Ошибка чтения psalms.json' })
  }

  const jsonPath = path.join(DATA_DIR, 'psalms.json')
  const jsonTmp = path.join(DATA_DIR, '.psalms.' + crypto.randomBytes(8).toString('hex') + '.tmp')
  let jsonStat = null
  try { jsonStat = fs.statSync(jsonPath) } catch (e) {}

  const backups = []
  const created = []
  let committed = false

  try {
    fs.writeFileSync(jsonTmp, JSON.stringify(newData, null, '\t'), 'utf8')

    for (const ext of presentExts) {
      const dest = targets.files[ext]
      const src = staged[ext].tmpPath
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      let destStat = null
      let dirStat = null
      try { destStat = fs.statSync(dest) } catch (e) {}
      if (destStat) {
        const bak = dest + '.bak-' + crypto.randomBytes(4).toString('hex')
        fs.renameSync(dest, bak)
        backups.push({ dest, bak })
      } else {
        try { dirStat = fs.statSync(path.dirname(dest)) } catch (e) {}
      }
      fs.renameSync(src, dest)
      delete staged[ext]
      created.push(dest)
      if (destStat) {
        applyOwnerPerms(dest, destStat)
      } else if (dirStat) {
        applyOwnerPerms(dest, { uid: dirStat.uid, gid: dirStat.gid, mode: 0o644 })
      }
    }

    if (jsonStat && process.platform !== 'win32') {
      try {
        fs.chmodSync(jsonTmp, jsonStat.mode & 0o777)
        fs.chownSync(jsonTmp, jsonStat.uid, jsonStat.gid)
      } catch (e) {}
    }
    fs.renameSync(jsonTmp, jsonPath)
    committed = true
  } catch (e) {
    for (const p of created) safeUnlink(p)
    for (const b of backups) {
      try { fs.renameSync(b.bak, b.dest) } catch (e2) { console.error('psalms upload rollback:', e2) }
    }
    safeUnlink(jsonTmp)
    cleanupStaged()
    return res.status(500).json({ error: 'Ошибка сохранения: ' + (e.message || 'неизвестная ошибка') })
  }

  if (committed) {
    for (const b of backups) safeUnlink(b.bak)
    cleanupStaged()
    return res.json({ success: true, num, updated })
  }
}

router.post('/psalms/upload', (req, res) => {
  handlePsalmUpload(req, res).catch((e) => {
    console.error('psalms/upload:', e)
    if (!res.headersSent) res.status(500).json({ error: 'Ошибка загрузки' })
  })
})

// --- MUSIC ---
router.get('/music', (req, res) => {
  try { res.json(readJson('music.json')) } catch (e) { res.status(500).json({ error: 'Ошибка чтения файла' }) }
})
router.post('/music', (req, res) => {
  try {
    const data = readJson('music.json')
    const { date } = req.body
    if (!date) return res.status(400).json({ error: 'Укажите дату' })
    const existing = Object.keys(data).filter(k => k.startsWith(date + '-'))
    const nextIndex = existing.length + 1
    const id = `${date}-${nextIndex}`
    if (data[id] !== undefined) return res.status(400).json({ error: 'Запись уже существует' })
    data[id] = ''
    writeJson('music.json', data)
    res.json({ success: true, id })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})
router.delete('/music/:id', (req, res) => {
  try {
    const data = readJson('music.json')
    const id = decodeURIComponent(req.params.id)
    if (data[id] === undefined) return res.status(404).json({ error: 'Запись не найдена' })
    delete data[id]
    writeJson('music.json', data)
    res.json({ success: true })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})

// --- GALLERY ---
router.get('/gallery', (req, res) => {
  try { res.json(readJson('gallery.json')) } catch (e) { res.status(500).json({ error: 'Ошибка чтения файла' }) }
})
router.post('/gallery', (req, res) => {
  try {
    const data = readJson('gallery.json')
    const { date, category, name, nameOptional, whenWasThat, urlScreen, urlGallery, numberOfPhotos } = req.body
    if (!date || !category || !name || !whenWasThat || !urlScreen) return res.status(400).json({ error: 'Заполните обязательные поля' })
    const existing = Object.keys(data).filter(k => k.startsWith(date + '-'))
    const nextIndex = existing.length + 1
    const id = `${date}-${nextIndex}`
    const entry = { category, name, nameOptional: nameOptional || '', whenWasThat, urlScreen }
    if (category === 'Фотоальбом') {
      entry.urlGallery = urlGallery || ''
      entry.numberOfPhotos = numberOfPhotos ? parseInt(numberOfPhotos) : 0
    }
    data[id] = entry
    writeJson('gallery.json', data)
    res.json({ success: true, id })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})
router.put('/gallery/:id', (req, res) => {
  try {
    const data = readJson('gallery.json')
    const id = decodeURIComponent(req.params.id)
    const { category, name, nameOptional, whenWasThat, urlScreen, urlGallery, numberOfPhotos } = req.body
    if (!category || !name || !whenWasThat || !urlScreen) return res.status(400).json({ error: 'Заполните обязательные поля' })
    const entry = { category, name, nameOptional: nameOptional || '', whenWasThat, urlScreen }
    if (category === 'Фотоальбом') {
      entry.urlGallery = urlGallery || ''
      entry.numberOfPhotos = numberOfPhotos ? parseInt(numberOfPhotos) : 0
    }
    data[id] = entry
    writeJson('gallery.json', data)
    res.json({ success: true })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})
router.delete('/gallery/:id', (req, res) => {
  try {
    const data = readJson('gallery.json')
    const id = decodeURIComponent(req.params.id)
    if (!data[id]) return res.status(404).json({ error: 'Запись не найдена' })
    delete data[id]
    writeJson('gallery.json', data)
    res.json({ success: true })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})

// --- PUT роуты для редактирования ---

router.put('/messages/:id', (req, res) => {
  try {
    const data = readJson('message.json')
    const id = decodeURIComponent(req.params.id)
    const { name, fileName } = req.body
    if (!name || !fileName) return res.status(400).json({ error: 'Заполните все поля' })
    data[id] = { name, fileName }
    writeJson('message.json', data)
    res.json({ success: true })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})

router.put('/services/:id', (req, res) => {
  try {
    const data = readJson('services.json')
    const id = decodeURIComponent(req.params.id)
    const { minister, name, fileName } = req.body
    if (!minister || !name || !fileName) return res.status(400).json({ error: 'Заполните все поля' })
    const existing = data[id] || {}
    data[id] = { date: existing.date || id.slice(0, 10), minister, name, fileName }
    if (existing.hidden) data[id].hidden = true
    writeJson('services.json', data)
    res.json({ success: true })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})

router.put('/ministers/:name', (req, res) => {
  try {
    const data = readJson('ministers.json')
    const name = decodeURIComponent(req.params.name)
    if (!data[name]) return res.status(404).json({ error: 'Служитель не найден' })
    const { link, pathMp3, pathMp4 } = req.body
    if (!link || !pathMp3 || !pathMp4) return res.status(400).json({ error: 'Заполните все поля' })
    data[name] = { link, pathMp3, pathMp4 }
    writeJson('ministers.json', data)
    res.json({ success: true })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})

router.put('/psalms/:year/:num', (req, res) => {
  try {
    const data = readJson('psalms.json')
    const { year, num } = req.params
    const body = req.body || {}
    const name = stripPsalmNewMark(body.name)
    const fileName = String(body.fileName || '').trim()
    const hasVideo = body.hasVideo === true || body.hasVideo === 'true'
    const existing = data.psalms && data.psalms[year] && data.psalms[year][num]

    if (!isValidPsalmYear(year)) return res.status(400).json({ error: 'Некорректный год' })
    if (!name) return res.status(400).json({ error: 'Заполните все поля' })
    if (name.length > 500) return res.status(400).json({ error: 'Слишком длинное название' })
    if (!isValidManualPsalmFileName(fileName)) return res.status(400).json({ error: 'Недопустимое имя файла' })
    let isNew
    if (typeof body.isNew === 'boolean') isNew = body.isNew
    else if (body.isNew === 'false' || body.isNew === false) isNew = false
    else if (body.isNew === 'true' || body.isNew === true) isNew = true
    else isNew = existing ? isPsalmNewName(existing.name) : true
    if (!data.psalms) data.psalms = {}
    if (!data.psalms[year]) data.psalms[year] = {}
    const dup = Object.entries(data.psalms[year]).find(([k, item]) => k !== String(num) && item && item.fileName === fileName)
    if (dup) return res.status(400).json({ error: `Псалом с таким именем файла уже существует (№${dup[0]})` })
    const savedName = buildPsalmName(name, isNew)
    data.psalms[year][num] = { name: savedName, fileName, hasVideo }
    writeJson('psalms.json', data)
    res.json({ success: true, name: savedName, isNew })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})

module.exports = router
