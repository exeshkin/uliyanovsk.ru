// Вспомогательные функции для загрузки служений:
// транслитерация, генерация имени файла, очистка названия, чтение ID3-тегов mp3.
(function (global) {
  'use strict'

  // --- Транслитерация ---
  const TRANSLIT_LOWER = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
    и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
    с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh',
    щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya'
  }

  function transliterate(str) {
    const text = String(str || '')
    let out = ''
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      const lower = ch.toLowerCase()
      const next = text[i + 1] ? text[i + 1].toLowerCase() : ''
      let repl = Object.prototype.hasOwnProperty.call(TRANSLIT_LOWER, lower)
        ? TRANSLIT_LOWER[lower]
        : ch
      // «Третье» -> Tretie, «Семья» -> Semya: мягкий знак перед «е» даёт i, иначе опускается
      if (lower === 'ь' && next === 'е') repl = 'i'
      if (lower === 'ь' || lower === 'ъ') repl = lower === 'ь' && next === 'е' ? 'i' : ''
      if (repl && ch !== lower && ch === ch.toUpperCase() && ch !== ch.toLowerCase()) {
        repl = repl.charAt(0).toUpperCase() + repl.slice(1)
      }
      out += repl
    }
    return out
  }

  // Строка -> безопасный фрагмент имени файла (латиница, цифры, _)
  function slugify(str) {
    return transliterate(str)
      .replace(/[^A-Za-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
  }

  // Убирает ведущую дату из названия: «24-1206 – Семья: …» -> «Семья: …»
  function cleanTitle(title) {
    let t = String(title || '').trim()
    const datePrefix = /^(?:\d{4}-\d{2}-\d{2}|\d{2}-\d{4}|\d{2}\.\d{2}\.\d{4}|\d{2}-\d{2}-\d{4}|\d{2}-\d{2}-\d{2})(?![0-9])/
    if (datePrefix.test(t)) {
      t = t.replace(datePrefix, '')
      t = t.replace(/^\s*[-–—:.]?\s*/, '')
    }
    return t.trim()
  }

  // Дата в начале строки: «2024-12-06 …» или «24-1206 …» -> префикс «24-1206»
  function parseDatePrefix(str) {
    const s = String(str || '').trim()
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?![0-9])/)
    if (m) return { prefix: m[1].slice(2) + '-' + m[2] + m[3], rest: s.slice(m[0].length) }
    m = s.match(/^(\d{2})-(\d{4})(?![0-9])/)
    if (m) return { prefix: m[0], rest: s.slice(m[0].length) }
    return { prefix: '', rest: s }
  }

  // Имя файла: дата из имени исходного mp3 (или из тега), название — из ID3 Title.
  // Если тега Title нет — откат на название из имени файла (без даты и исполнителя).
  // «26-1227 …» + Title «26-1227 – Третье горе. Книга Деяний» -> «26-1227_Tretie_gore_Kniga_Deyaniy»
  // «2024-12-06 …» + Title «24-1206 – Семья: Сонаследники Жизни» -> «24-1206_Semya_Sonasledniki_Zhizni»
  function generateFileName(originalName, tags) {
    const base = String(originalName || '').replace(/\.[^.]+$/, '').trim()
    const artist = tags && tags.artist ? String(tags.artist).trim() : ''
    const title = tags && tags.title ? String(tags.title).trim() : ''

    const fromName = parseDatePrefix(base)
    const fromTitle = parseDatePrefix(title)
    const prefix = fromName.prefix || fromTitle.prefix

    // Основная часть имени: из ID3 Title (надёжнее, чем имя файла)
    let slug = ''
    if (title) slug = slugify(cleanTitle(title))

    // Откат на имя файла, если тега Title нет или он пустой после очистки
    if (!slug) {
      let rest = fromName.rest.replace(/^\s*[-–—:.]?\s*/, '').trim()
      if (artist) {
        const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim()
        if (norm(rest).startsWith(norm(artist))) {
          rest = rest.slice(artist.length).replace(/^\s*[-–—:.]?\s*/, '').trim()
        }
      }
      slug = slugify(rest)
    }

    if (prefix && slug) return prefix + '_' + slug
    return prefix || slug
  }

  // Название псалма для админки: дата-префикс + « — » + название (без метки ✳).
  // «26-1227 …» + Title «26-1227 – Третье горе» -> «26-1227 — Третье горе»
  function generatePsalmName(originalName, tags) {
    const base = String(originalName || '').replace(/\.[^.]+$/, '').trim()
    const title = tags && tags.title ? String(tags.title).trim() : ''
    const artist = tags && tags.artist ? String(tags.artist).trim() : ''

    const fromName = parseDatePrefix(base)
    const fromTitle = parseDatePrefix(title)
    const prefix = fromName.prefix || fromTitle.prefix

    let rest = ''
    if (title) rest = cleanTitle(title)
    if (!rest) {
      rest = fromName.rest.replace(/^\s*[-–—:.]?\s*/, '').trim()
      if (artist) {
        const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim()
        if (norm(rest).startsWith(norm(artist))) {
          rest = rest.slice(artist.length).replace(/^\s*[-–—:.]?\s*/, '').trim()
        }
      }
    }

    if (prefix && rest) return prefix + ' — ' + rest
    return prefix || rest
  }

  // --- Чтение ID3-тегов mp3 ---
  function decodeId3Text(bytes, encoding) {
    if (!bytes || !bytes.length) return ''
    const enc = encoding | 0
    let label
    let data = bytes
    if (enc === 0) {
      // По стандарту ISO-8859-1, но русские теги часто в Windows-1251
      label = 'windows-1251'
    } else if (enc === 1) {
      if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
        label = 'utf-16le'; data = bytes.subarray(2)
      } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        label = 'utf-16be'; data = bytes.subarray(2)
      } else {
        label = 'utf-16le'
      }
    } else if (enc === 2) {
      label = 'utf-16be'
    } else if (enc === 3) {
      label = 'utf-8'
    } else {
      label = 'windows-1251'
    }
    let text
    try {
      text = new TextDecoder(label).decode(data)
    } catch (e) {
      try { text = new TextDecoder('utf-8').decode(data) } catch (e2) { text = '' }
    }
    // Обрезаем по первому нулю, убираем BOM
    const zero = text.indexOf('\u0000')
    if (zero !== -1) text = text.slice(0, zero)
    return text.replace(/^\ufeff/, '').trim()
  }

  function readSyncsafe(buf, offset) {
    return ((buf[offset] & 0x7f) << 21) |
      ((buf[offset + 1] & 0x7f) << 14) |
      ((buf[offset + 2] & 0x7f) << 7) |
      (buf[offset + 3] & 0x7f)
  }

  function asciiAt(buf, offset, len) {
    let s = ''
    for (let i = 0; i < len; i++) s += String.fromCharCode(buf[offset + i] || 0)
    return s
  }

  function readUInt32BE(buf, offset) {
    return ((buf[offset] << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3]) >>> 0
  }

  function parseId3v2Buffer(buf) {
    const result = {}
    if (!buf || buf.length < 10) return result
    const major = buf[3]
    const tagSize = readSyncsafe(buf, 6)
    const end = Math.min(buf.length, 10 + tagSize)
    let pos = 10

    const FRAME_IDS = {
      TIT2: 'title', TPE1: 'artist',
      TT2: 'title', TP1: 'artist'
    }

    while (pos < end) {
      if (major === 2) {
        if (pos + 6 > end) break
        const id = asciiAt(buf, pos, 3)
        if (!/^[A-Z0-9]{3}$/.test(id)) break
        const size = (buf[pos + 3] << 16) | (buf[pos + 4] << 8) | buf[pos + 5]
        pos += 6
        if (size <= 0 || pos + size > end) break
        const key = FRAME_IDS[id]
        if (key && !result[key]) {
          const frame = buf.subarray(pos, pos + size)
          result[key] = decodeId3Text(frame.subarray(1), frame[0])
        }
        pos += size
      } else {
        if (pos + 10 > end) break
        const id = asciiAt(buf, pos, 4)
        if (!/^[A-Z0-9]{4}$/.test(id)) break
        const size = major === 4
          ? readSyncsafe(buf, pos + 4)
          : readUInt32BE(buf, pos + 4)
        pos += 10
        if (size <= 0 || pos + size > end) break
        const key = FRAME_IDS[id]
        if (key && !result[key]) {
          const frame = buf.subarray(pos, pos + size)
          result[key] = decodeId3Text(frame.subarray(1), frame[0])
        }
        pos += size
      }
    }
    return result
  }

  function parseId3v1Buffer(buf) {
    if (!buf || buf.length < 128) return {}
    const start = buf.length - 128
    if (asciiAt(buf, start, 3) !== 'TAG') return {}
    const rawTitle = buf.subarray(start + 3, start + 33)
    const rawArtist = buf.subarray(start + 33, start + 63)
    const dec = (b) => {
      try { return new TextDecoder('windows-1251').decode(b).replace(/\u0000.*$/, '').trim() }
      catch (e) { return '' }
    }
    return { title: dec(rawTitle), artist: dec(rawArtist) }
  }

  async function readBlobBytes(blob, start, end) {
    const slice = blob.slice(start, end)
    if (typeof slice.arrayBuffer === 'function') {
      return new Uint8Array(await slice.arrayBuffer())
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(new Uint8Array(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsArrayBuffer(slice)
    })
  }

  // blob — File/Blob mp3. Возвращает { title, artist } (пустые строки, если тегов нет)
  async function parseMp3Tags(blob) {
    let tags = {}
    try {
      const header = await readBlobBytes(blob, 0, 10)
      if (header.length >= 10 && header[0] === 0x49 && header[1] === 0x44 && header[2] === 0x33) {
        const size = readSyncsafe(header, 6)
        const total = 10 + size + 10
        if (size > 0 && size < 16 * 1024 * 1024) {
          const tagBytes = await readBlobBytes(blob, 0, Math.min(blob.size, total))
          tags = parseId3v2Buffer(tagBytes)
        }
      }
      if ((!tags.title || !tags.artist) && blob.size > 128) {
        const tail = await readBlobBytes(blob, blob.size - 128, blob.size)
        const v1 = parseId3v1Buffer(tail)
        if (!tags.title && v1.title) tags.title = v1.title
        if (!tags.artist && v1.artist) tags.artist = v1.artist
      }
    } catch (e) {
      console.warn('parseMp3Tags:', e)
    }
    return { title: tags.title || '', artist: tags.artist || '' }
  }

  const api = {
    transliterate,
    slugify,
    cleanTitle,
    generateFileName,
    generatePsalmName,
    parseMp3Tags,
    parseId3v2Buffer,
    parseId3v1Buffer
  }

  global.UploadUtils = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})(typeof window !== 'undefined' ? window : globalThis)
