// ============================================================
// Utilidades compartidas del frontend: formato de moneda y
// fechas (Guatemala), avisos (toast), modales y contadores.
// ============================================================

/** Formatea un monto como Q 1,250.00 */
function formatoQ(monto) {
  const n = Number(monto || 0);
  return 'Q ' + n.toLocaleString('es-GT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** 'YYYY-MM-DD HH:MM:SS' -> 'DD/MM/YYYY HH:MM' */
function formatoFechaHora(texto) {
  if (!texto) return '—';
  const t = String(texto);
  const fecha = t.slice(0, 10).split('-');
  return `${fecha[2]}/${fecha[1]}/${fecha[0]} ${t.slice(11, 16)}`;
}

/** 'YYYY-MM-DD HH:MM:SS' -> 'HH:MM' */
function formatoHora(texto) {
  return texto ? String(texto).slice(11, 16) : '—';
}

/** 'YYYY-MM-DD' -> 'DD/MM/YYYY' */
function formatoFecha(texto) {
  if (!texto) return '—';
  const f = String(texto).slice(0, 10).split('-');
  return `${f[2]}/${f[1]}/${f[0]}`;
}

/** Milisegundos -> 'HH:MM:SS' (para contadores en vivo). */
function formatoDuracion(ms) {
  if (!Number.isFinite(ms)) return '—'; // epoch ausente o corrupto: nunca pintar "NaN:NaN:NaN"
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Minutos -> '2 h 15 min' */
function formatoMinutos(minutos) {
  const m = Math.max(0, Math.round(minutos));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Fecha local de hoy en formato YYYY-MM-DD (para inputs date). */
function hoyLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Normaliza texto para búsquedas instantáneas: minúsculas y sin
 * acentos ("Cerveza Añeja" → "cerveza aneja"). Así "anej" o "AÑEJ"
 * encuentran el mismo producto.
 */
function normalizarBusqueda(texto) {
  return String(texto || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/** Escapa HTML para prevenir XSS al insertar datos en el DOM. */
function escapar(texto) {
  return String(texto === null || texto === undefined ? '' : texto)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ---------------- Avisos (toast) ----------------
function aviso(mensaje, esError = false) {
  let zona = document.querySelector('.zona-avisos');
  if (!zona) {
    zona = document.createElement('div');
    zona.className = 'zona-avisos';
    document.body.appendChild(zona);
  }
  const elemento = document.createElement('div');
  elemento.className = 'aviso' + (esError ? ' error' : '');
  elemento.textContent = mensaje;
  zona.appendChild(elemento);
  setTimeout(() => {
    elemento.style.opacity = '0';
    elemento.style.transition = 'opacity 0.3s';
    setTimeout(() => elemento.remove(), 320);
  }, 3400);
}

/** Muestra el mensaje de una respuesta de la API como aviso. */
function avisoRespuesta(respuesta) {
  aviso(respuesta.message || (respuesta.success ? 'Operación realizada' : 'Ocurrió un error'), !respuesta.success);
}

// ---------------- Modales ----------------
/**
 * Abre un modal genérico. Devuelve el elemento raíz.
 * opciones: { titulo, cuerpo (html), pie (html), ancho (bool), alCerrar }
 */
function abrirModal(opciones) {
  cerrarModal();
  const fondo = document.createElement('div');
  fondo.className = 'fondo-modal';
  fondo.innerHTML = `
    <div class="modal ${opciones.ancho ? 'ancho' : ''}" role="dialog" aria-modal="true">
      <div class="modal-cabecera">
        <h3>${opciones.titulo || ''}</h3>
        <button class="cerrar-modal" type="button" aria-label="Cerrar">×</button>
      </div>
      <div class="modal-cuerpo">${opciones.cuerpo || ''}</div>
      ${opciones.pie ? `<div class="modal-pie">${opciones.pie}</div>` : ''}
    </div>`;
  fondo.addEventListener('click', (e) => {
    if (e.target === fondo) cerrarModal();
  });
  fondo.querySelector('.cerrar-modal').addEventListener('click', cerrarModal);
  document.body.appendChild(fondo);
  const primero = fondo.querySelector('input, select, textarea');
  if (primero) setTimeout(() => primero.focus(), 60);
  return fondo;
}

function cerrarModal() {
  const abierto = document.querySelector('.fondo-modal');
  if (abierto) abierto.remove();
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') cerrarModal();
});

// ---------------- Cambio de contraseña propia ----------------
/** Modal compartido (dueños y superadmin) para cambiar SU contraseña. */
function modalCambiarPassword() {
  abrirModal({
    titulo: 'Cambiar mi contraseña',
    cuerpo: `
      <div class="campo"><label>Contraseña actual</label>
        <input id="mcp-actual" type="password" maxlength="72" autocomplete="current-password"></div>
      <div class="campo"><label>Contraseña nueva</label>
        <input id="mcp-nueva" type="password" maxlength="72" autocomplete="new-password">
        <div class="ayuda">Mínimo 6 caracteres</div></div>
      <div class="campo"><label>Repita la contraseña nueva</label>
        <input id="mcp-repetida" type="password" maxlength="72" autocomplete="new-password"></div>`,
    pie: `<button class="boton secundario" id="mcp-cancelar">Cancelar</button>
          <button class="boton" id="mcp-guardar">Cambiar contraseña</button>`
  });

  document.getElementById('mcp-cancelar').addEventListener('click', cerrarModal);
  document.getElementById('mcp-guardar').addEventListener('click', async () => {
    const actual = document.querySelector('.fondo-modal #mcp-actual').value;
    const nueva = document.querySelector('.fondo-modal #mcp-nueva').value;
    const repetida = document.querySelector('.fondo-modal #mcp-repetida').value;
    if (!actual) return aviso('Escriba su contraseña actual', true);
    if (nueva.length < 6) return aviso('La contraseña nueva debe tener al menos 6 caracteres', true);
    if (nueva !== repetida) return aviso('Las contraseñas nuevas no coinciden', true);

    const respuesta = await apiPut('/auth/password', { password_actual: actual, password_nueva: nueva });
    avisoRespuesta(respuesta);
    if (respuesta.success) cerrarModal();
  });
}

// ---------------- Ayudas de formularios ----------------
/** Lee el valor de un input dentro del modal abierto. */
function valorModal(selector) {
  const el = document.querySelector('.fondo-modal ' + selector);
  return el ? el.value.trim() : '';
}

/** Grupo de opciones tipo botón (tipo de servicio, método de pago). */
function activarGrupoOpciones(contenedor, alCambiar) {
  contenedor.querySelectorAll('.opcion').forEach((boton) => {
    boton.addEventListener('click', () => {
      contenedor.querySelectorAll('.opcion').forEach((b) => b.classList.remove('activa'));
      boton.classList.add('activa');
      if (alCambiar) alCambiar(boton.dataset.valor);
    });
  });
}

function opcionActiva(contenedor) {
  const activa = contenedor.querySelector('.opcion.activa');
  return activa ? activa.dataset.valor : null;
}

// ============================================================
// Menú móvil desplegable (visible solo en teléfonos vía CSS).
// Un botón flotante abre una hoja inferior con TODOS los módulos,
// clonados de la navegación real (#navegacion): siempre queda en
// sincronía y el clic delega en el botón original, así toda la
// lógica de secciones vive en un solo lugar.
// ============================================================
function activarMenuMovil() {
  if (document.getElementById('boton-menu-movil')) return; // ya existe

  const fab = document.createElement('button');
  fab.id = 'boton-menu-movil';
  fab.className = 'boton-menu-movil';
  fab.setAttribute('aria-label', 'Abrir menú de módulos');
  fab.innerHTML = icono('menu', 24);
  document.body.appendChild(fab);

  const capa = document.createElement('div');
  capa.id = 'menu-movil';
  capa.className = 'menu-movil';
  capa.innerHTML = `
    <div class="menu-movil-fondo"></div>
    <nav class="menu-movil-hoja" aria-label="Módulos"></nav>`;
  document.body.appendChild(capa);

  const cerrar = () => capa.classList.remove('abierto');
  capa.querySelector('.menu-movil-fondo').addEventListener('click', cerrar);

  fab.addEventListener('click', () => {
    const nav = document.getElementById('navegacion');
    if (!nav) return;
    const hoja = capa.querySelector('.menu-movil-hoja');

    // Reconstruir desde la navegación real: grupos → rejillas de módulos
    const piezas = ['<div class="menu-movil-asa"></div>'];
    let rejillaAbierta = false;
    let piePendiente = '';
    [...nav.children].forEach((el) => {
      if (el.classList.contains('grupo-nav')) {
        if (rejillaAbierta) piezas.push('</div>');
        piezas.push(`<div class="menu-movil-grupo">${escapar(el.textContent.trim())}</div>`);
        piezas.push('<div class="menu-movil-rejilla">');
        rejillaAbierta = true;
      } else if (el.dataset && el.dataset.seccion) {
        if (!rejillaAbierta) { piezas.push('<div class="menu-movil-rejilla">'); rejillaAbierta = true; }
        const ico = el.querySelector('.ico');
        piezas.push(`
          <button class="menu-movil-item ${el.classList.contains('activo') ? 'activo' : ''}"
                  data-ir-seccion="${el.dataset.seccion}">
            <span class="ico">${ico ? ico.innerHTML : ''}</span>
            <span>${escapar(el.textContent.trim())}</span>
          </button>`);
      } else if (el.classList.contains('pie-nav')) {
        piePendiente = `<div class="menu-movil-pie">${el.innerHTML}</div>`;
      }
    });
    if (rejillaAbierta) piezas.push('</div>');
    piezas.push(piePendiente);
    hoja.innerHTML = piezas.join('');

    hoja.querySelectorAll('[data-ir-seccion]').forEach((boton) => {
      boton.addEventListener('click', () => {
        const original = nav.querySelector(`[data-seccion="${boton.dataset.irSeccion}"]`);
        if (original) original.click();
        cerrar();
      });
    });

    capa.classList.add('abierto');
  });
}


// ============================================================
// Menú de la cuenta (avatar de la barra superior).
// Agrupa identidad, cambio de contraseña y cierre de sesión en
// un solo lugar para descargar la barra. Los botones de dentro
// conservan sus IDs, así que su lógica no cambia.
// ============================================================
function activarMenuUsuario() {
  const avatar = document.getElementById('avatar-usuario');
  const panel = document.getElementById('panel-usuario');
  if (!avatar || !panel || avatar.dataset.menuListo) return;
  avatar.dataset.menuListo = '1';

  const cerrar = () => panel.classList.add('oculto');

  avatar.addEventListener('click', (e) => {
    e.stopPropagation();
    panel.classList.toggle('oculto');
  });
  panel.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', cerrar);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') cerrar();
  });
  // Cualquier acción del panel lo cierra (la acción sigue su curso)
  panel.querySelectorAll('button').forEach((b) => b.addEventListener('click', cerrar));
}
