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
router.delete('/services/:id', (req, res) => {
  try {
    const data = readJson('services.json')
    const id = decodeURIComponent(req.params.id)
    if (!data[id]) return res.status(404).json({ error: 'Запись не найдена' })
    delete data[id]
    writeJson('services.json', data)
    res.json({ success: true })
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
router.get('/psalms', (req, res) => {
  try { res.json(readJson('psalms.json')) } catch (e) { res.status(500).json({ error: 'Ошибка чтения файла' }) }
})
router.post('/psalms', (req, res) => {
  try {
    const data = readJson('psalms.json')
    const { year, name, fileName, hasVideo } = req.body
    if (!year || !name || !fileName) return res.status(400).json({ error: 'Заполните все поля' })
    if (!data.psalms[year]) data.psalms[year] = {}
    const nums = Object.keys(data.psalms[year]).map(Number)
    const nextNum = nums.length > 0 ? Math.max(...nums) + 1 : 1
    data.psalms[year][String(nextNum)] = {
      name,
      fileName,
      hasVideo: hasVideo === true || hasVideo === 'true'
    }
    writeJson('psalms.json', data)
    res.json({ success: true, num: nextNum })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})
router.delete('/psalms/:year/:num', (req, res) => {
  try {
    const data = readJson('psalms.json')
    const { year, num } = req.params
    if (!data.psalms[year] || !data.psalms[year][num]) return res.status(404).json({ error: 'Запись не найдена' })
    delete data.psalms[year][num]
    if (Object.keys(data.psalms[year]).length === 0) delete data.psalms[year]
    writeJson('psalms.json', data)
    res.json({ success: true })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})
router.delete('/psalms/:year', (req, res) => {
  try {
    const data = readJson('psalms.json')
    const { year } = req.params
    if (!data.psalms[year]) return res.status(404).json({ error: 'Год не найден' })
    delete data.psalms[year]
    writeJson('psalms.json', data)
    res.json({ success: true })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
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
    const { name, fileName, hasVideo } = req.body
    if (!name || !fileName) return res.status(400).json({ error: 'Заполните все поля' })
    if (!data.psalms[year]) data.psalms[year] = {}
    data.psalms[year][num] = {
      name,
      fileName,
      hasVideo: hasVideo === true || hasVideo === 'true'
    }
    writeJson('psalms.json', data)
    res.json({ success: true })
  } catch (e) { res.status(500).json({ error: 'Ошибка записи файла' }) }
})

module.exports = router
