// ============================================================
// Núcleo del panel operativo (dueño y trabajador):
// - Sesión, navegación por secciones y selector de hotel.
// - Tablero de habitaciones con contadores en vivo.
// - Dashboard del dueño.
// - Alertas con campana y actualización automática (polling).
// ============================================================

const App = {
  sesion: null,
  esDueno: false,
  seccion: null,
  tablero: [],
  caja: null,             // caja abierta del trabajador (o null)
  deltaReloj: 0,          // diferencia reloj servidor - reloj navegador
  intervaloPolling: null,
  intervaloTicker: null,
  totalAlertas: 0
};

const INTERVALO_POLLING_MS = 25000;

/** Hora "del servidor" estimada (epoch ms) para contadores exactos. */
function ahoraServidor() {
  return Date.now() + App.deltaReloj;
}

// ============================================================
// Arranque
// ============================================================
(async function iniciar() {
  const respuesta = await api('/auth/sesion');
  if (!respuesta.success) return; // api.js redirige al login
  App.sesion = respuesta.data;

  if (App.sesion.rol === 'superadmin') {
    window.location.href = '/superadmin';
    return;
  }
  App.esDueno = App.sesion.rol === 'dueno';

  document.getElementById('nombre-usuario').textContent = App.sesion.nombre;
  document.getElementById('rol-usuario').textContent = App.esDueno ? 'Dueño' : 'Trabajador';
  const avatar = document.getElementById('avatar-usuario');
  if (avatar) {
    const partes = String(App.sesion.nombre || '').trim().split(/\s+/);
    avatar.textContent = (partes[0] ? partes[0][0] : '') + (partes[1] ? partes[1][0] : '');
  }

  construirSelectorHotel();
  construirNavegacion();
  activarMenuUsuario();

  document.getElementById('boton-salir').addEventListener('click', async () => {
    await apiPost('/auth/logout');
    window.location.href = '/';
  });
  document.getElementById('boton-alertas').addEventListener('click', modalAlertas);

  // Cambio de contraseña propia: solo dueños (los trabajadores la
  // administran a través de su dueño, en la sección Usuarios).
  const botonPassword = document.getElementById('boton-password');
  if (botonPassword && App.esDueno) {
    botonPassword.classList.remove('oculto');
    botonPassword.addEventListener('click', modalCambiarPassword);
  }

  // Control de caja: dueño y trabajador la operan desde la barra.
  const botonCaja = document.getElementById('boton-caja');
  if (botonCaja) {
    botonCaja.addEventListener('click', () => (App.caja ? modalCaja() : modalAbrirCaja()));
  }

  mostrarSeccion(App.esDueno ? 'dashboard' : 'tablero');
  await refrescarAlertas();

  // Ambos roles ven el estado de la caja; solo al trabajador se le
  // exige abrirla para poder operar (el dueño está exento).
  await cargarEstadoCaja();
  if (!App.esDueno && !App.caja) modalAbrirCaja();

  App.intervaloPolling = setInterval(cicloPolling, INTERVALO_POLLING_MS);
  App.intervaloTicker = setInterval(actualizarContadores, 1000);
})();

/** Polling: refresca alertas siempre y la sección visible si es "viva". */
async function cicloPolling() {
  if (document.hidden) return;
  await refrescarAlertas();
  await cargarEstadoCaja();
  if (App.seccion === 'tablero') await cargarTablero();
  if (App.seccion === 'dashboard') await cargarDashboard();
  if (App.seccion === 'estancias') await cargarEstancias();
  if (App.seccion === 'limpieza') await cargarLimpieza();
}

// ============================================================
// Selector de hotel (dueños con varios hoteles)
// ============================================================
function construirSelectorHotel() {
  const selector = document.getElementById('selector-hotel');
  selector.innerHTML = App.sesion.hoteles
    .map((h) => `<option value="${h.id}" ${h.id === App.sesion.hotel_activo_id ? 'selected' : ''}>${escapar(h.nombre)}</option>`)
    .join('');

  if (!App.esDueno || App.sesion.hoteles.length < 2) {
    selector.disabled = true;
    if (App.sesion.hoteles.length < 2) selector.style.opacity = '0.85';
  }

  selector.addEventListener('change', async () => {
    const respuesta = await apiPost('/auth/hotel-activo', { hotel_id: Number(selector.value) });
    if (!respuesta.success) return avisoRespuesta(respuesta);
    aviso('Hotel activo: ' + respuesta.data.nombre);
    construirNavegacion(); // refresca el pie con el hotel activo
    await refrescarAlertas();
    mostrarSeccion(App.seccion); // recarga la sección con el nuevo hotel
  });
}

// ============================================================
// Navegación
// ============================================================
const SECCIONES = [
  // Agrupación por INTENCIÓN del usuario, no por tipo de dato:
  // qué hago ahora (Recepción), cuánto entra y sale (Dinero) y
  // cómo está configurado el hotel (Configuración).
  { id: 'dashboard',    icono: 'inicio',     texto: 'Inicio',            soloDueno: true,  grupo: null,
    sub: 'Resumen del día' },
  { id: 'tablero',      icono: 'cama',       texto: 'Tablero',           soloDueno: false, grupo: 'Recepción',
    sub: 'Estado de las habitaciones en tiempo real' },
  { id: 'estancias',    icono: 'carro',      texto: 'Estancias',         soloDueno: false, grupo: 'Recepción',
    sub: 'Clientes dentro del hotel' },
  { id: 'reservas',     icono: 'calendario', texto: 'Reservas',          soloDueno: false, grupo: 'Recepción',
    sub: 'Habitaciones apartadas' },
  { id: 'limpieza',     icono: 'limpieza',   texto: 'Limpieza',          soloDueno: false, grupo: 'Recepción',
    sub: 'Habitaciones por preparar' },
  { id: 'gastos',       icono: 'recibo',     texto: 'Gastos',            soloDueno: false, grupo: 'Dinero',
    sub: 'Retiros de efectivo con su justificación' },
  { id: 'caja',         icono: 'caja',       texto: 'Historial de caja', soloDueno: true,  grupo: 'Dinero',
    sub: 'Turnos, arqueos y descuadres' },
  { id: 'reportes',     icono: 'grafica',    texto: 'Reportes',          soloDueno: true,  grupo: 'Dinero',
    sub: 'Ingresos y desempeño del hotel' },
  { id: 'inventario',   icono: 'paquete',    texto: 'Inventario',        soloDueno: false, grupo: 'Configuración',
    sub: 'Productos, existencias y movimientos' },
  { id: 'habitaciones', icono: 'puerta',     texto: 'Habitaciones',      soloDueno: true,  grupo: 'Configuración',
    sub: 'Habitaciones, tarifas y extras' },
  { id: 'usuarios',     icono: 'usuarios',   texto: 'Trabajadores',      soloDueno: true,  grupo: 'Configuración',
    sub: 'Personal con acceso al sistema' }
];

function construirNavegacion() {
  const nav = document.getElementById('navegacion');
  const visibles = SECCIONES.filter((s) => !s.soloDueno || App.esDueno);

  // Marca del producto (logo real, cambia solo según el tema)
  const piezas = [`
    <div class="marca">
      <span class="marca-logo" aria-hidden="true"></span>
      <span class="texto-marca">AutoHoteles<span>ByTe</span></span>
    </div>`];

  // Enlaces agrupados por intención (Recepción / Dinero / Configuración)
  let grupoAnterior = null;
  visibles.forEach((s) => {
    if (s.grupo && s.grupo !== grupoAnterior) {
      piezas.push(`<div class="grupo-nav">${s.grupo}</div>`);
      grupoAnterior = s.grupo;
    }
    piezas.push(`<button class="enlace-nav" data-seccion="${s.id}">
                   <span class="ico">${icono(s.icono, 18)}</span><span>${s.texto}</span>
                 </button>`);
  });

  // Pie de la navegación: hotel activo (se relee al cambiar de hotel)
  const selector = document.getElementById('selector-hotel');
  const nombreHotel = selector && selector.selectedIndex >= 0
    ? selector.options[selector.selectedIndex].text
    : '';
  piezas.push(`
    <div class="pie-nav">
      <span class="ico-hotel">${icono('edificio', 17)}</span>
      <div class="datos">
        <div class="titulo-pie">Hotel activo</div>
        <div class="nombre-pie">${escapar(nombreHotel)}</div>
      </div>
    </div>`);

  nav.innerHTML = piezas.join('');
  nav.querySelectorAll('[data-seccion]').forEach((boton) => {
    boton.addEventListener('click', () => mostrarSeccion(boton.dataset.seccion));
  });
  activarMenuMovil(); // menú desplegable en teléfonos (idempotente)
}

const CARGADORES = {
  dashboard: cargarDashboard,
  tablero: cargarTablero,
  estancias: cargarEstancias,
  limpieza: cargarLimpieza,
  reservas: cargarReservas,
  inventario: cargarInventario,
  gastos: cargarGastos,
  reportes: cargarReportes,
  caja: cargarCajas,
  usuarios: cargarUsuarios,
  habitaciones: cargarHabitacionesAdmin
};

function mostrarSeccion(id) {
  App.seccion = id;
  document.querySelectorAll('main section').forEach((s) => s.classList.add('oculto'));
  document.getElementById('seccion-' + id).classList.remove('oculto');
  document.querySelectorAll('.enlace-nav').forEach((b) => {
    b.classList.toggle('activo', b.dataset.seccion === id);
  });
  // La barra superior dice SIEMPRE dónde está el usuario y para qué sirve
  const ficha = SECCIONES.find((s) => s.id === id);
  if (ficha) {
    document.getElementById('titulo-seccion').textContent = ficha.texto;
    document.getElementById('subtitulo-seccion').textContent = ficha.sub || '';
  }
  // Al cambiar de sección se vuelve arriba: si no, la nueva
  // pantalla aparece a media altura y parece vacía.
  window.scrollTo({ top: 0, behavior: 'auto' });
  CARGADORES[id]();
}

// ============================================================
// Contadores en vivo (se actualizan cada segundo sin recargar)
// ============================================================
function actualizarContadores() {
  const ahora = ahoraServidor();
  document.querySelectorAll('[data-tipo-contador]').forEach((el) => {
    const tipo = el.dataset.tipoContador;
    if (tipo === 'transcurrido') {
      el.textContent = formatoDuracion(ahora - Number(el.dataset.epoch));
    } else if (tipo === 'restante') {
      const restante = Number(el.dataset.epoch) - ahora;
      if (restante >= 0) {
        el.textContent = formatoDuracion(restante);
        el.classList.remove('excedido');
      } else {
        el.textContent = '+' + formatoDuracion(-restante);
        el.classList.add('excedido');
      }
    }
  });
  // Barras de progreso del tiempo contratado (solo presentación)
  document.querySelectorAll('[data-progreso]').forEach((el) => {
    const inicio = Number(el.dataset.inicio);
    const fin = Number(el.dataset.fin);
    if (!fin || fin <= inicio) return;
    const porcentaje = ((ahora - inicio) / (fin - inicio)) * 100;
    el.style.width = Math.min(100, Math.max(0, porcentaje)) + '%';
    el.classList.toggle('completo', porcentaje >= 100);
  });
}

// ============================================================
// Tablero de habitaciones
// ============================================================
// TABLERO DE HABITACIONES
// Tres piezas: una cinta de contadores que además filtra, la
// rejilla de fichas y un panel lateral donde se opera la
// habitación elegida sin abrir ventanas. En pantallas angostas
// el panel no cabe, así que ahí se sigue usando el modal.
// ============================================================

/** Cómo se presenta cada estado: texto legible e icono propio. */
const FICHA_ESTADO = {
  disponible: { texto: 'Disponible', icono: 'cama' },
  ocupada:    { texto: 'Ocupada',    icono: 'carro' },
  limpieza:   { texto: 'Limpieza',   icono: 'limpieza' },
  reservada:  { texto: 'Reservada',  icono: 'calendario' }
};

const FILTROS_TABLERO = [
  { id: 'todas',       texto: 'Todas',       color: 'var(--texto-suave)' },
  { id: 'disponible',  texto: 'Disponibles', color: 'var(--verde)' },
  { id: 'ocupada',     texto: 'Ocupadas',    color: 'var(--rojo)' },
  { id: 'limpieza',    texto: 'En limpieza', color: 'var(--amarillo)' },
  { id: 'reservada',   texto: 'Reservadas',  color: 'var(--morado)' }
];

/** ¿Hay espacio para el panel lateral? (si no, se usa el modal) */
function hayPanelLateral() {
  return window.matchMedia('(min-width: 1180px)').matches;
}

async function cargarTablero() {
  const respuesta = await api('/habitaciones');
  if (!respuesta.success) return avisoRespuesta(respuesta);

  App.tablero = respuesta.data.habitaciones;
  App.deltaReloj = respuesta.data.ahora_epoch - Date.now();
  if (!App.filtroTablero) App.filtroTablero = 'todas';

  const seccion = document.getElementById('seccion-tablero');
  seccion.innerHTML = `
    <div class="cinta-estado">
      <span class="en-vivo"><span class="punto-vivo"></span>En vivo</span>
      <span class="suave" id="reloj-tablero"></span>
      <button class="boton secundario chico" id="refrescar-tablero">${icono('refrescar', 14)} Actualizar</button>
    </div>

    <div class="filtros-tablero" id="filtros-tablero"></div>

    <div class="tablero-split">
      <div>
        <div class="encabezado-seccion" style="margin-bottom:12px">
          <div>
            <h2>Habitaciones</h2>
            <div class="sub">Toque una habitación para ver qué puede hacer</div>
          </div>
        </div>
        <div class="malla-habitaciones" id="malla-habitaciones"></div>
      </div>
      <aside class="panel-habitacion" id="panel-habitacion"></aside>
    </div>`;

  document.getElementById('refrescar-tablero').addEventListener('click', cargarTablero);
  dibujarTablero();
  pintarRelojTablero();
}

/** Fecha y hora en vivo de la cinta superior. */
function pintarRelojTablero() {
  const caja = document.getElementById('reloj-tablero');
  if (!caja) return;
  const d = new Date(ahoraServidor());
  const dias = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
  const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  caja.textContent = `${dias[d.getDay()]} ${d.getDate()} ${meses[d.getMonth()]} · ` +
    `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function dibujarTablero() {
  const malla = document.getElementById('malla-habitaciones');
  if (!malla) return;

  dibujarFiltrosTablero();

  if (!App.tablero.length) {
    malla.innerHTML = '<div class="vacio" style="grid-column:1/-1"><span class="ico">' + icono('puerta', 26) + '</span>No hay habitaciones. El dueño puede crearlas en la sección Habitaciones.</div>';
    return;
  }

  const ahora = ahoraServidor();
  const visibles = App.filtroTablero === 'todas'
    ? App.tablero
    : App.tablero.filter((h) => h.estado === App.filtroTablero);

  if (!visibles.length) {
    malla.innerHTML = '<div class="vacio" style="grid-column:1/-1"><span class="ico">' + icono('lupa', 24) + '</span>Ninguna habitación en este estado</div>';
    return;
  }

  malla.innerHTML = visibles.map((h) => {
    const excedida = h.estado === 'ocupada' && h.salida_prevista_epoch && ahora > h.salida_prevista_epoch;
    const ficha = FICHA_ESTADO[h.estado] || { texto: h.estado, icono: 'puerta' };
    let detalle = '';

    if (h.estado === 'disponible') {
      const tarifa = (h.tarifas || [])[0];
      detalle = `
        ${tarifa ? `<div class="dato-ficha"><strong>${formatoQ(tarifa.precio)}</strong> · ${tarifa.horas} h</div>` : ''}
        <div class="dato-ficha suave">${formatoQ(h.precio_noche)} · noche</div>
        ${(h.extras || []).length ? `<div class="dato-ficha extra-ficha">+ ${escapar(h.extras[0].nombre)} ${formatoQ(h.extras[0].precio)}</div>` : ''}`;
    } else if (h.estado === 'ocupada') {
      detalle = `
        <div class="dato-ficha"><strong>Sale ${formatoHora(h.hora_salida_prevista)}</strong></div>
        <div class="dato-ficha ${excedida ? 'vencido' : 'suave'}" data-tipo-contador="restante" data-epoch="${h.salida_prevista_epoch}"></div>
        <div class="progreso-hab"><span class="progreso-relleno${excedida ? ' completo' : ''}" data-progreso data-inicio="${h.entrada_epoch}" data-fin="${h.salida_prevista_epoch}"></span></div>`;
    } else if (h.estado === 'limpieza') {
      detalle = `
        <div class="dato-ficha"><strong>En limpieza</strong></div>
        <div class="dato-ficha suave">desde hace ${formatoMinutos(h.minutos_limpieza || 0)}</div>`;
    } else if (h.estado === 'reservada') {
      detalle = `
        <div class="dato-ficha"><strong>Llega ${h.reserva_fecha_hora ? formatoHora(h.reserva_fecha_hora) : '—'}</strong></div>
        <div class="dato-ficha suave">${h.reserva_placa ? escapar(h.reserva_placa) : 'sin placa'}</div>`;
    }

    return `
      <button class="tarjeta-habitacion ${h.estado} ${excedida ? 'excedida' : ''} ${App.habitacionElegida === h.id ? 'elegida' : ''}"
              data-habitacion="${h.id}">
        <div class="ficha-cabecera">
          <span class="ficha-estado">${excedida ? 'Excedida' : ficha.texto}</span>
          <span class="ficha-tipo">${icono(ficha.icono, 13)}</span>
        </div>
        <div class="ficha-nombre">${escapar(h.nombre)}</div>
        <div class="ficha-datos">${detalle}</div>
      </button>`;
  }).join('');

  malla.querySelectorAll('[data-habitacion]').forEach((tarjeta) => {
    tarjeta.addEventListener('click', () => {
      const habitacion = App.tablero.find((x) => x.id === Number(tarjeta.dataset.habitacion));
      if (habitacion) elegirHabitacion(habitacion);
    });
  });

  // El panel se refresca con los datos nuevos si sigue abierto
  if (App.habitacionElegida) {
    const vigente = App.tablero.find((h) => h.id === App.habitacionElegida);
    if (vigente) pintarPanelHabitacion(vigente);
    else cerrarPanelHabitacion();
  }
  actualizarContadores();
}

/** Cinta de contadores: además de informar, filtra la rejilla. */
function dibujarFiltrosTablero() {
  const caja = document.getElementById('filtros-tablero');
  if (!caja) return;
  const total = App.tablero.length;
  caja.innerHTML = FILTROS_TABLERO.map((f) => {
    const n = f.id === 'todas' ? total : App.tablero.filter((h) => h.estado === f.id).length;
    return `
      <button class="filtro-estado ${App.filtroTablero === f.id ? 'activo' : ''}" data-filtro="${f.id}">
        <span class="fe-titulo"><span class="punto" style="background:${f.color}"></span>${f.texto}</span>
        <span class="fe-numero">${n}</span>
      </button>`;
  }).join('');

  caja.querySelectorAll('[data-filtro]').forEach((b) => {
    b.addEventListener('click', () => {
      App.filtroTablero = b.dataset.filtro;
      dibujarTablero();
    });
  });
}

/** Al tocar una habitación: panel lateral si cabe, modal si no. */
function elegirHabitacion(habitacion) {
  if (!hayPanelLateral()) return accionHabitacion(habitacion);
  App.habitacionElegida = habitacion.id;
  document.querySelectorAll('.tarjeta-habitacion').forEach((t) => {
    t.classList.toggle('elegida', Number(t.dataset.habitacion) === habitacion.id);
  });
  pintarPanelHabitacion(habitacion);
}

function cerrarPanelHabitacion() {
  App.habitacionElegida = null;
  const panel = document.getElementById('panel-habitacion');
  if (panel) panel.innerHTML = '';
  document.querySelectorAll('.tarjeta-habitacion.elegida').forEach((t) => t.classList.remove('elegida'));
}

/** Contenido del panel según el estado de la habitación. */
function pintarPanelHabitacion(h) {
  const panel = document.getElementById('panel-habitacion');
  if (!panel) return;
  const ficha = FICHA_ESTADO[h.estado] || { texto: h.estado };
  const cabecera = `
    <div class="ph-cabecera">
      <div>
        <div class="ph-etiqueta">Habitación</div>
        <div class="ph-nombre">${escapar(h.nombre)}</div>
      </div>
      <span class="etiqueta ${h.estado === 'disponible' ? 'verde' : (h.estado === 'ocupada' ? 'roja' : (h.estado === 'limpieza' ? 'amarilla' : 'morada'))}">${ficha.texto}</span>
    </div>`;

  if (h.estado === 'disponible') {
    if (!puedeRecibirEntrada(h)) {
      panel.innerHTML = cabecera + `<div class="vacio" style="padding:20px">Esta habitación todavía no tiene tarifas. El dueño puede definirlas en la sección Habitaciones.</div>`;
      return;
    }
    const sinCaja = !App.caja && !App.esDueno;
    panel.innerHTML = cabecera +
      `<div class="ph-cuerpo">${htmlFormularioEntrada(h, null)}</div>` +
      (sinCaja ? `
      <div class="aviso-caja">
        <span>Abra la caja para poder cobrar.</span>
        <button class="boton chico" id="ph-abrir-caja">Abrir caja</button>
      </div>` : '') +
      `<button class="boton bloque" id="ph-registrar">Registrar entrada</button>`;

    const formulario = activarFormularioEntrada(panel, h, null);
    const abrir = panel.querySelector('#ph-abrir-caja');
    if (abrir) abrir.addEventListener('click', modalAbrirCaja);
    panel.querySelector('#ph-registrar').addEventListener('click', async () => {
      if (!requiereCaja()) return;
      const ok = await formulario.registrar();
      if (ok) cerrarPanelHabitacion();
    });
    return;
  }

  if (h.estado === 'ocupada') {
    panel.innerHTML = cabecera + `
      <div class="ph-cuerpo">
        <div class="desglose">
          <div class="linea"><span>Placa</span><strong>${escapar(h.placa) || '—'}</strong></div>
          <div class="linea"><span>Tarifa</span><strong>${escapar(h.tarifa_nombre) || (h.tipo === 'noche' ? 'Noche' : h.horas_contratadas + ' h')}</strong></div>
          <div class="linea"><span>Salida prevista</span><strong>${formatoFechaHora(h.hora_salida_prevista)}</strong></div>
          <div class="linea"><span>Tiempo restante</span>
            <strong data-tipo-contador="restante" data-epoch="${h.salida_prevista_epoch}"></strong></div>
          <div class="linea"><span>Cobro base</span>
            ${h.pagado_base ? '<span class="etiqueta verde">Pagado</span>' : '<span class="etiqueta amarilla">Pendiente</span>'}</div>
        </div>
      </div>
      <div class="ph-acciones">
        <button class="boton bloque" id="ph-gestionar">${icono('carro', 15)} Gestionar estancia</button>
        <button class="boton secundario bloque" id="ph-pedido">${icono('copa', 15)} Agregar pedido</button>
        <button class="boton peligro bloque" id="ph-salida">Finalizar estancia</button>
      </div>`;
    const estancia = { id: h.estancia_id, habitacion_nombre: h.nombre, estancia_id: h.estancia_id };
    panel.querySelector('#ph-gestionar').addEventListener('click', () => modalEstancia(h));
    panel.querySelector('#ph-pedido').addEventListener('click', () => modalPedidos(estancia));
    panel.querySelector('#ph-salida').addEventListener('click', () => modalSalida(h.estancia_id));
    actualizarContadores();
    return;
  }

  if (h.estado === 'limpieza') {
    panel.innerHTML = cabecera + `
      <div class="ph-cuerpo">
        <div class="desglose">
          <div class="linea"><span>En limpieza desde hace</span>
            <strong>${formatoMinutos(h.minutos_limpieza || 0)}</strong></div>
        </div>
        <p class="ayuda">Cuando la habitación esté lista, márquela como limpia para que vuelva a estar disponible.</p>
      </div>
      <button class="boton bloque" id="ph-limpia">${icono('check', 15)} Marcar como limpia</button>`;
    panel.querySelector('#ph-limpia').addEventListener('click', async () => {
      const respuesta = await apiPost(`/habitaciones/${h.id}/limpia`);
      avisoRespuesta(respuesta);
      if (respuesta.success) { cerrarPanelHabitacion(); refrescarVistaOperativa(); }
    });
    return;
  }

  // Reservada
  panel.innerHTML = cabecera + `
    <div class="ph-cuerpo">
      <div class="desglose">
        <div class="linea"><span>Llegada prevista</span>
          <strong>${h.reserva_fecha_hora ? formatoFechaHora(h.reserva_fecha_hora) : '—'}</strong></div>
        <div class="linea"><span>Placa</span><strong>${h.reserva_placa ? escapar(h.reserva_placa) : '—'}</strong></div>
      </div>
    </div>
    <button class="boton bloque" id="ph-reserva">${icono('calendario', 15)} Gestionar reserva</button>`;
  panel.querySelector('#ph-reserva').addEventListener('click', () => modalReservaHabitacion(h));
}

/** Acción al tocar una tarjeta cuando no hay panel (teléfonos). */
function accionHabitacion(habitacion) {
  // La limpieza siempre está disponible; el resto exige caja abierta.
  if (habitacion.estado === 'limpieza') return modalLimpieza(habitacion);
  if (!requiereCaja()) return;
  if (habitacion.estado === 'disponible') return modalEntrada(habitacion, null);
  if (habitacion.estado === 'ocupada') return modalEstancia(habitacion);
  if (habitacion.estado === 'reservada') return modalReservaHabitacion(habitacion);
}

// ============================================================
// Dashboard del dueño
// ============================================================
async function cargarDashboard() {
  const respuesta = await api('/dashboard');
  if (!respuesta.success) return avisoRespuesta(respuesta);
  const d = respuesta.data;

  const seccion = document.getElementById('seccion-dashboard');
  const hora = new Date().getHours();
  const saludo = hora < 12 ? 'Buenos días' : (hora < 19 ? 'Buenas tardes' : 'Buenas noches');
  const nombreCorto = String(App.sesion.nombre || '').trim().split(/\s+/)[0];
  const ocupacion = d.habitaciones.ocupada + d.habitaciones.disponible +
    d.habitaciones.limpieza + d.habitaciones.reservada;
  const porcentaje = ocupacion ? Math.round((d.habitaciones.ocupada / ocupacion) * 100) : 0;

  seccion.innerHTML = `
    <div class="encabezado-seccion">
      <div>
        <h2>${saludo}, ${escapar(nombreCorto)}</h2>
        <div class="sub">${formatoFecha(d.fecha)}</div>
      </div>
    </div>

    <div class="malla-resumen">
      <div class="tarjeta-resumen dorada">
        <div class="icono-chip">${icono('dinero', 20)}</div>
        <div class="titulo">Ingresos de hoy</div>
        <div class="valor monto">${formatoQ(d.ingresos_dia.total)}</div>
        <div class="extra">Habitaciones ${formatoQ(d.ingresos_dia.habitaciones)} · Consumos ${formatoQ(d.ingresos_dia.pedidos)}</div>
      </div>
      <div class="tarjeta-resumen">
        <div class="icono-chip">${icono('cama', 20)}</div>
        <div class="titulo">Ocupación</div>
        <div class="valor">${porcentaje}<span class="suave" style="font-size:17px">%</span></div>
        <div class="extra">${d.habitaciones.ocupada} ocupadas · ${d.habitaciones.disponible} libres · ${d.habitaciones.limpieza} en limpieza</div>
      </div>
      <div class="tarjeta-resumen">
        <div class="icono-chip">${icono('carro', 20)}</div>
        <div class="titulo">Clientes de hoy</div>
        <div class="valor">${d.clientes_dia}</div>
        <div class="extra">Entradas registradas en el día</div>
      </div>
      <div class="tarjeta-resumen">
        <div class="icono-chip">${d.alertas.total ? icono('alerta', 20) : icono('check', 20)}</div>
        <div class="titulo">Pendientes</div>
        <div class="valor" style="color:${d.alertas.total ? 'var(--rojo)' : 'var(--verde)'}">${d.alertas.total}</div>
        <div class="extra">${d.alertas.tiempo_excedido.length} con tiempo excedido · ${d.alertas.limpieza_pendiente.length} por limpiar · ${d.alertas.bajo_stock.length} con poco stock</div>
      </div>
    </div>

    <div class="malla-2col">
      <div class="panel">
        <h3>¿Qué quiere hacer?</h3>
        <div class="malla-accesos">
          <button class="acceso-rapido" data-ir="tablero"><span class="ico">${icono('cama', 19)}</span>Registrar entrada</button>
          <button class="acceso-rapido" data-ir="estancias"><span class="ico">${icono('carro', 19)}</span>Ver estancias</button>
          <button class="acceso-rapido" data-ir="gastos"><span class="ico">${icono('recibo', 19)}</span>Registrar gasto</button>
          <button class="acceso-rapido" data-ir="reportes"><span class="ico">${icono('grafica', 19)}</span>Ver reportes</button>
          <button class="acceso-rapido" data-ir="inventario"><span class="ico">${icono('paquete', 19)}</span>Inventario</button>
          <button class="acceso-rapido" data-ir="habitaciones"><span class="ico">${icono('puerta', 19)}</span>Precios y tarifas</button>
        </div>
      </div>

      <div class="panel">
        <h3>Requiere su atención</h3>
        <div id="dashboard-alertas">${htmlListaAlertas(d.alertas)}</div>
      </div>
    </div>`;

  seccion.querySelectorAll('[data-ir]').forEach((boton) => {
    boton.addEventListener('click', () => mostrarSeccion(boton.dataset.ir));
  });
}

// ============================================================
// Alertas (campana + modal + lista)
// ============================================================
async function refrescarAlertas() {
  const respuesta = await api('/alertas');
  if (!respuesta.success) return;
  App.alertas = respuesta.data;
  App.totalAlertas = respuesta.data.total;
  const globo = document.getElementById('globo-alertas');
  globo.textContent = App.totalAlertas;
  globo.classList.toggle('oculto', App.totalAlertas === 0);
}

function htmlListaAlertas(alertas) {
  const piezas = [];
  alertas.tiempo_excedido.forEach((a) => {
    piezas.push(`<div class="alerta-item"><span class="ico">${icono('reloj', 16)}</span><div>
      <strong>${escapar(a.habitacion_nombre)}</strong> — tiempo excedido (${escapar(a.placa) ? 'placa ' + escapar(a.placa) : 'sin placa'})
      <div class="detalle">Debió salir a las ${formatoHora(a.hora_salida_prevista)} · lleva ${formatoMinutos(a.minutos_excedidos)} de más</div>
    </div></div>`);
  });
  alertas.limpieza_pendiente.forEach((a) => {
    piezas.push(`<div class="alerta-item amarilla"><span class="ico">${icono('limpieza', 16)}</span><div>
      <strong>${escapar(a.habitacion_nombre)}</strong> — sin limpiar
      <div class="detalle">Lleva ${formatoMinutos(a.minutos)} en limpieza</div>
    </div></div>`);
  });
  alertas.bajo_stock.forEach((a) => {
    piezas.push(`<div class="alerta-item azul"><span class="ico">${icono('paquete', 16)}</span><div>
      <strong>${escapar(a.nombre)}</strong> — bajo stock
      <div class="detalle">Quedan ${a.stock} unidades (mínimo ${a.stock_minimo})</div>
    </div></div>`);
  });
  return piezas.length
    ? `<div class="lista-alertas">${piezas.join('')}</div>`
    : '<div class="vacio" style="padding:18px"><span class="ico">' + icono('check', 24) + '</span>Sin alertas activas</div>';
}

async function modalAlertas() {
  await refrescarAlertas();
  abrirModal({
    titulo: `Alertas activas (${App.totalAlertas})`,
    ancho: true,
    cuerpo: htmlListaAlertas(App.alertas || { tiempo_excedido: [], limpieza_pendiente: [], bajo_stock: [], total: 0 }),
    pie: '<button class="boton secundario" id="ma-cerrar">Cerrar</button>'
  });
  document.getElementById('ma-cerrar').addEventListener('click', cerrarModal);
}
