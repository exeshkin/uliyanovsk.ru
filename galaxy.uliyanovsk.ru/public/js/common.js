// Общие функции для всех страниц админки
'use strict'

// ---------- Экранирование ----------
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// ---------- Сайдбар и мобильное меню ----------
function renderSidebar(activePage) {
  const links = [
    { href: '/index.html', label: 'Главная' },
    { href: '/messages.html', label: 'Послание' },
    { href: '/ministers.html', label: 'Служители' },
    { href: '/services.html', label: 'Служения' },
    { href: '/psalms.html', label: 'Псалмы' },
    { href: '/music.html', label: 'Музыка' },
    { href: '/gallery.html', label: 'Галерея' },
    { href: '/stream.html', label: 'Трансляция' },
    { href: '/notify.html', label: 'Уведомление' },
    { href: '/password.html', label: 'Смена пароля' },
  ]

  const isActive = (href) =>
    activePage
      ? href === activePage
      : href === window.location.pathname || (href === '/index.html' && (window.location.pathname === '/' || window.location.pathname === ''))

  const navHtml = links.map(l =>
    `<a href="${l.href}"${isActive(l.href) ? ' class="active"' : ''}>${l.label}</a>`
  ).join('')

  return `
    <div class="mobile-header">
      <button class="burger" id="burgerBtn" aria-label="Открыть меню" aria-expanded="false" aria-controls="sidebar">
        <span></span><span></span><span></span>
      </button>
      <span>Церковь Ульяновск</span>
    </div>
    <aside class="sidebar" id="sidebar">
      <h2 class="sidebar-brand">Церковь Ульяновск</h2>
      <nav>${navHtml}</nav>
      <div class="sidebar-logout">
        <button onclick="logout()">Выйти</button>
      </div>
    </aside>
    <div class="sidebar-overlay" id="sidebarOverlay"></div>
  `
}

function initMobileNav() {
  const burger = document.getElementById('burgerBtn')
  const sidebar = document.getElementById('sidebar')
  const overlay = document.getElementById('sidebarOverlay')
  if (!burger || !sidebar || !overlay) return

  const close = () => {
    sidebar.classList.remove('open')
    overlay.classList.remove('show')
    document.body.classList.remove('nav-locked')
    burger.setAttribute('aria-expanded', 'false')
  }

  burger.addEventListener('click', () => {
    const open = sidebar.classList.toggle('open')
    overlay.classList.toggle('show', open)
    document.body.classList.toggle('nav-locked', open)
    burger.setAttribute('aria-expanded', String(open))
  })
  overlay.addEventListener('click', close)
  sidebar.addEventListener('click', (e) => {
    if (e.target.closest('a')) close()
  })
}

// Рендер сайдбара в <div id="sidebar-root"></div> (вызывать после вставки в DOM)
function mountSidebar(activePage) {
  const root = document.getElementById('sidebar-root')
  if (!root) return
  root.outerHTML = renderSidebar(activePage)
  initMobileNav()
}

// Проверка авторизации: перенаправляет на /login.html, если не выполнена
function requireAuth() {
  return fetch('/api/auth/check')
    .then(r => r.json())
    .then(data => {
      if (!data.loggedIn) window.location.href = '/login.html'
      return data.loggedIn
    })
}

// ---------- Toast-уведомления ----------
function getToastContainer() {
  let c = document.querySelector('.toast-container')
  if (!c) {
    c = document.createElement('div')
    c.className = 'toast-container'
    document.body.appendChild(c)
  }
  return c
}

function showToast(message, type = 'success', duration = 3000) {
  const container = getToastContainer()
  const toast = document.createElement('div')
  toast.className = `toast toast-${type}`
  toast.textContent = message
  toast.addEventListener('click', () => dismiss())
  container.appendChild(toast)

  let timer = setTimeout(dismiss, duration)
  function dismiss() {
    if (!timer) return
    clearTimeout(timer)
    timer = null
    toast.classList.add('leaving')
    toast.addEventListener('animationend', () => toast.remove(), { once: true })
  }
}

// Совместимость со старым кодом, использовавшим alertBox.innerHTML
function showAlert(message, type = 'success') {
  showToast(message, type === 'error' ? 'error' : 'success')
}

// ---------- Модальное подтверждение (замена confirm()) ----------
function confirmDialog(message, { title = 'Подтверждение', okText = 'Удалить', cancelText = 'Отмена' } = {}) {
  return new Promise(resolve => {
    const overlay = document.createElement('div')
    overlay.className = 'modal-overlay'
    overlay.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
        <h3>${escapeHtml(title)}</h3>
        <p>${escapeHtml(message)}</p>
        <div class="modal-actions">
          <button class="btn" data-act="cancel">${escapeHtml(cancelText)}</button>
          <button class="btn btn-danger" data-act="ok">${escapeHtml(okText)}</button>
        </div>
      </div>
    `

    const done = (result) => {
      overlay.remove()
      document.removeEventListener('keydown', onKey)
      resolve(result)
    }

    const onKey = (e) => {
      if (e.key === 'Escape') done(false)
    }

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) done(false)
      const btn = e.target.closest('button[data-act]')
      if (btn) done(btn.dataset.act === 'ok')
    })
    document.addEventListener('keydown', onKey)

    document.body.appendChild(overlay)
    overlay.querySelector('button[data-act="ok"]').focus()
  })
}

// ---------- Выход ----------
async function logout() {
  await fetch('/api/auth/logout', { method: 'POST' })
  window.location.href = '/login.html'
}

// Автоматический монтаж сайдбара, если на странице есть <div id="sidebar-root"></div>
mountSidebar()
