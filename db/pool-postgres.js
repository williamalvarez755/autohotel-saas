// ============================================================
// Adaptador de PostgreSQL (Supabase) con la MISMA interfaz que
// mysql2/promise.
//
// Por qué un adaptador y no reescribir las consultas: el sistema
// tiene 237 consultas repartidas en los servicios. Reescribirlas
// una por una multiplicaría el riesgo de introducir errores en la
// lógica de dinero. El adaptador traduce lo que cambia entre los
// dos motores y deja el código de negocio intacto:
//
//   ?            → $1, $2, …            (respetando las cadenas)
//   `tabla`      → tabla                (backticks no existen)
//   IN (?)       → IN ($1, $2, …)       (array expandido)
//   VALUES ?     → VALUES ($1,$2),(…)   (inserción por lotes)
//   INSERT …     → … RETURNING id       (para obtener insertId)
//   rowCount     → affectedRows / changedRows
//   FOREIGN_KEY_CHECKS = 0/1 → session_replication_role
//
// Devuelve siempre [filas, campos] como mysql2, y los DECIMAL y
// las fechas llegan como en MySQL (números y texto 'YYYY-MM-DD
// HH:MM:SS'), que es lo que espera todo el código.
// ============================================================

const { Pool, types } = require('pg');

// --- Tipos: que lleguen igual que con mysql2 -----------------
// NUMERIC → número JS (mysql2 usa decimalNumbers: true)
types.setTypeParser(1700, (valor) => (valor === null ? null : Number(valor)));
// BIGINT → número (los conteos de COUNT(*) llegan como texto si no)
types.setTypeParser(20, (valor) => (valor === null ? null : Number(valor)));
// TIMESTAMP sin zona → texto plano 'YYYY-MM-DD HH:MM:SS' (hora GT,
// igual que dateStrings de mysql2: el sistema NUNCA convierte zonas)
types.setTypeParser(1114, (valor) => (valor === null ? null : String(valor).slice(0, 19)));
// DATE → 'YYYY-MM-DD'
types.setTypeParser(1082, (valor) => valor);

/**
 * Funciones y modismos de MySQL que PostgreSQL escribe distinto.
 * Son los pocos casos que usa el sistema; cualquier otro se vería
 * de inmediato porque PostgreSQL devuelve un error claro.
 */
function traducirFunciones(texto) {
  // INSERT IGNORE → INSERT … ON CONFLICT DO NOTHING (ignora duplicados)
  if (/INSERT\s+IGNORE\s+INTO/i.test(texto)) {
    texto = texto.replace(/INSERT\s+IGNORE\s+INTO/gi, 'INSERT INTO')
      .replace(/;?\s*$/, ' ON CONFLICT DO NOTHING');
  }
  return texto
    // DATE_FORMAT(x, '%Y-%m') → TO_CHAR(x, 'YYYY-MM')
    .replace(/DATE_FORMAT\(([^,]+),\s*'([^']+)'\)/gi, (todo, expr, formato) => {
      const patron = formato
        .replace(/%Y/g, 'YYYY').replace(/%m/g, 'MM').replace(/%d/g, 'DD')
        .replace(/%H/g, 'HH24').replace(/%i/g, 'MI').replace(/%s/g, 'SS');
      return `TO_CHAR(${expr}, '${patron}')`;
    })
    // YEAR(x) → EXTRACT(YEAR FROM x)
    .replace(/\bYEAR\(([^()]+)\)/gi, 'EXTRACT(YEAR FROM $1)')
    // DATE(x) → CAST(x AS date)   (DATE_FORMAT ya fue traducido antes)
    .replace(/\bDATE\(([^()]+)\)/gi, 'CAST($1 AS date)')
    // UNIX_TIMESTAMP() → segundos desde la época
    .replace(/UNIX_TIMESTAMP\(\)/gi, 'EXTRACT(EPOCH FROM NOW())')
    // DATABASE() (esquema actual en MySQL) → current_schema() en PostgreSQL
    .replace(/\bDATABASE\(\)/gi, 'current_schema()')
    .replace(/\bUTC_TIMESTAMP\(\)/gi, "(NOW() AT TIME ZONE 'UTC')")
    .replace(/\bIFNULL\(/gi, 'COALESCE(')
    // DATE_SUB(x, INTERVAL n U) → (x - INTERVAL 'n u')  (y DATE_ADD)
    .replace(/\bDATE_SUB\(([^,]+),\s*(INTERVAL[^)]+)\)/gi, '($1 - $2)')
    .replace(/\bDATE_ADD\(([^,]+),\s*(INTERVAL[^)]+)\)/gi, '($1 + $2)')
    // INTERVAL 30 DAY → INTERVAL '30 day'
    .replace(/\bINTERVAL\s+(\d+)\s+(DAY|HOUR|MINUTE|SECOND|MONTH|YEAR)\b/gi,
      (todo, n, unidad) => `INTERVAL '${n} ${unidad.toLowerCase()}'`);
}

/**
 * Traduce una consulta de MySQL a PostgreSQL.
 * Devuelve { texto, valores }.
 */
function traducir(sql, parametros = []) {
  let texto = String(sql);

  // Caso especial: desactivar/activar las llaves foráneas
  if (/SET\s+FOREIGN_KEY_CHECKS\s*=\s*0/i.test(texto)) {
    return { texto: "SET session_replication_role = 'replica'", valores: [] };
  }
  if (/SET\s+FOREIGN_KEY_CHECKS\s*=\s*1/i.test(texto)) {
    return { texto: "SET session_replication_role = 'origin'", valores: [] };
  }

  texto = texto.replace(/`/g, '');
  texto = traducirFunciones(texto);

  const valores = [];
  let indice = 0;
  let resultado = '';
  let dentroDeCadena = false;
  let comilla = '';

  for (let i = 0; i < texto.length; i += 1) {
    const ch = texto[i];

    // No tocar los signos de interrogación dentro de literales
    if (!dentroDeCadena && (ch === "'" || ch === '"')) {
      dentroDeCadena = true;
      comilla = ch;
      resultado += ch;
      continue;
    }
    if (dentroDeCadena) {
      if (ch === comilla && texto[i - 1] !== '\\') dentroDeCadena = false;
      resultado += ch;
      continue;
    }

    if (ch !== '?') { resultado += ch; continue; }

    const valor = parametros[indice];
    indice += 1;

    // VALUES ?  → lotes:  ($1,$2),($3,$4)
    const esLote = /VALUES\s*$/i.test(resultado) &&
      Array.isArray(valor) && valor.length && Array.isArray(valor[0]);
    if (esLote) {
      const grupos = valor.map((fila) => {
        const marcas = fila.map((v) => { valores.push(v); return '$' + valores.length; });
        return '(' + marcas.join(', ') + ')';
      });
      resultado += grupos.join(', ');
      continue;
    }

    // IN (?) con lista → IN ($1, $2, …)
    if (Array.isArray(valor)) {
      if (!valor.length) { resultado += 'NULL'; continue; } // lista vacía: no coincide con nada
      const marcas = valor.map((v) => { valores.push(v); return '$' + valores.length; });
      resultado += marcas.join(', ');
      continue;
    }

    valores.push(valor);
    resultado += '$' + valores.length;
  }

  return { texto: resultado, valores };
}

/** Añade RETURNING id a los INSERT para poder devolver insertId. */
function conRetorno(texto) {
  if (!/^\s*INSERT\s/i.test(texto)) return texto;
  if (/\bRETURNING\b/i.test(texto)) return texto;
  return texto.replace(/;?\s*$/, ' RETURNING id');
}

/** Da forma de resultado de mysql2 a la respuesta de pg. */
function comoMysql(respuesta, textoOriginal) {
  const esLectura = /^\s*(SELECT|WITH|SHOW)/i.test(textoOriginal);
  if (esLectura) return [respuesta.rows, respuesta.fields];

  const resumen = {
    affectedRows: respuesta.rowCount || 0,
    changedRows: respuesta.rowCount || 0,
    insertId: respuesta.rows && respuesta.rows[0] && respuesta.rows[0].id !== undefined
      ? respuesta.rows[0].id
      : 0
  };
  return [resumen, respuesta.fields];
}

/** Ejecuta una consulta traducida sobre un cliente de pg. */
async function ejecutar(cliente, sql, parametros) {
  const { texto, valores } = traducir(sql, parametros);
  let consulta = texto;
  let necesitaRetorno = false;
  if (/^\s*INSERT\s/i.test(texto) && !/\bRETURNING\b/i.test(texto)) {
    consulta = conRetorno(texto);
    necesitaRetorno = true;
  }
  try {
    const respuesta = await cliente.query(consulta, valores);
    return comoMysql(respuesta, texto);
  } catch (error) {
    // Hay tablas sin columna id (p. ej. políticas por tipo): se
    // reintenta sin RETURNING antes de dar el error por bueno.
    if (necesitaRetorno && /column "id" does not exist/i.test(error.message)) {
      const respuesta = await cliente.query(texto, valores);
      return comoMysql(respuesta, texto);
    }
    error.message = `${error.message}\nSQL: ${consulta.slice(0, 300)}`;
    throw error;
  }
}

/** Envuelve un cliente de pg con la interfaz de conexión de mysql2. */
function envolverCliente(cliente) {
  return {
    query: (sql, parametros) => ejecutar(cliente, sql, parametros),
    execute: (sql, parametros) => ejecutar(cliente, sql, parametros),
    beginTransaction: () => cliente.query('BEGIN'),
    commit: () => cliente.query('COMMIT'),
    rollback: () => cliente.query('ROLLBACK'),
    release: () => cliente.release(),
    ping: () => cliente.query('SELECT 1')
  };
}

/** Crea el pool con la interfaz que espera el resto del sistema. */
function crearPool(config) {
  const pool = new Pool({
    host: config.host,
    port: config.puerto,
    user: config.usuario,
    password: config.password,
    database: config.nombre,
    max: 10,
    // Supabase exige TLS; con su certificado propio basta con no
    // rechazar el no verificado si no se aporta la CA.
    ssl: config.ssl
      ? (config.sslCa ? { ca: config.sslCa } : { rejectUnauthorized: false })
      : false
  });

  // Las fechas se guardan en hora de Guatemala como texto; la sesión
  // se fija en UTC para que PostgreSQL no desplace nada.
  pool.on('connect', (cliente) => { cliente.query("SET TIME ZONE 'UTC'"); });

  return {
    query: async (sql, parametros) => {
      const cliente = await pool.connect();
      try {
        return await ejecutar(cliente, sql, parametros);
      } finally {
        cliente.release();
      }
    },
    getConnection: async () => envolverCliente(await pool.connect()),
    end: () => pool.end(),
    interno: pool
  };
}

module.exports = { crearPool, traducir, traducirFunciones };
