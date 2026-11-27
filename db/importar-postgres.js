// ============================================================
// Importador del esquema y los datos iniciales hacia PostgreSQL
// (Supabase o cualquier PostgreSQL).
//
// Uso:  node db/importar-postgres.js --confirmar
//       npm run db:importar:pg -- --confirmar
//
// - Genera primero schema.postgres.sql desde schema.sql, para que
//   el esquema de PostgreSQL nunca quede atrasado.
// - Traduce el seed de MySQL al vuelo (es casi SQL estándar).
// - Al terminar ajusta las SECUENCIAS de identidad: el seed inserta
//   ids explícitos y, sin este paso, el primer registro nuevo
//   chocaría con una clave duplicada.
// - ¡DESTRUCTIVO!: borra y recrea las tablas, por eso exige
//   --confirmar.
// ============================================================

const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const config = require('../config/config');
const { traducirFunciones } = require('./pool-postgres');

const TABLAS_CON_ID = [
  'usuarios', 'hoteles', 'suscripciones', 'pagos_servicio', 'habitaciones',
  'tarifas', 'extras_habitacion', 'productos', 'turnos_caja', 'estancias',
  'pedidos', 'cobros', 'retiros_caja', 'movimientos_inventario', 'reservas',
  'auditoria', 'politicas_retencion'
];

/** Adapta el seed de MySQL a PostgreSQL (es casi SQL estándar). */
function traducirSeed(sql) {
  // El seed usa la variable @ahora (hora de Guatemala = UTC-6). En
  // PostgreSQL no hay variables de sesión así: se sustituye por la
  // expresión equivalente, que da el mismo valor.
  const AHORA_GT = "((NOW() AT TIME ZONE 'UTC') - INTERVAL '6 hours')";

  return sql
    .replace(/^\s*SET NAMES[^;]*;/gim, '')
    .replace(/^\s*SET FOREIGN_KEY_CHECKS[^;]*;/gim, '')
    .replace(/^\s*SET\s+@\w+\s*=[^;]*;/gim, '')   // definición de variables
    .replace(/CREATE DATABASE[\s\S]*?;/gi, '')
    .replace(/^\s*USE\s+[^;]+;/gim, '')
    .replace(/`/g, '')
    .replace(/@ahora/gi, AHORA_GT)
    .replace(/UTC_TIMESTAMP\(\)\s*-\s*INTERVAL\s+6\s+HOUR/gi, AHORA_GT)
    .replace(/\bINTERVAL\s+(\d+)\s+(DAY|HOUR|MINUTE|MONTH|YEAR)\b/gi,
      (t, n, u) => `INTERVAL '${n} ${u.toLowerCase()}'`)
    .replace(/\\'/g, "''")             // escape de comilla: MySQL \' → SQL ''
    // Las mismas funciones que traduce el adaptador en caliente
    // (DATE_FORMAT, YEAR, DATE…), para no duplicar las reglas.
    .split('\n').map((l) => traducirFunciones(l)).join('\n');
}

/** Quita los comentarios que preceden a una sentencia, para poder
 *  reconocer con qué palabra clave empieza de verdad. */
function sinComentarios(sentencia) {
  return sentencia
    .split(/\r?\n/)
    .filter((l) => !/^\s*--/.test(l))
    .join('\n')
    .trim();
}

/** Divide un archivo .sql en sentencias, respetando las cadenas. */
function dividir(sql) {
  const sentencias = [];
  let actual = '';
  let enCadena = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    // Un comentario de línea se copia entero: puede contener ';'
    if (!enCadena && ch === '-' && sql[i + 1] === '-') {
      const fin = sql.indexOf('\n', i);
      const corte = fin === -1 ? sql.length : fin + 1;
      actual += sql.slice(i, corte);
      i = corte - 1;
      continue;
    }
    if (ch === "'") {
      // '' dentro de una cadena es una comilla escapada
      if (enCadena && sql[i + 1] === "'") { actual += "''"; i += 1; continue; }
      enCadena = !enCadena;
    }
    if (ch === ';' && !enCadena) {
      if (actual.trim()) sentencias.push(actual.trim());
      actual = '';
      continue;
    }
    actual += ch;
  }
  if (actual.trim()) sentencias.push(actual.trim());
  return sentencias;
}

async function importar() {
  if (!process.argv.includes('--confirmar')) {
    console.log('Este script BORRA y recrea todas las tablas de:');
    console.log(`  ${config.bd.usuario}@${config.bd.host}:${config.bd.puerto}/${config.bd.nombre}`);
    console.log('Si está seguro:  npm run db:importar:pg -- --confirmar');
    process.exit(1);
  }

  // 1) Esquema al día
  require('./traducir-a-postgres.js');

  const schema = fs.readFileSync(path.join(__dirname, 'schema.postgres.sql'), 'utf8');
  const seed = traducirSeed(fs.readFileSync(path.join(__dirname, 'seed.sql'), 'utf8'));

  const cliente = new Client({
    host: config.bd.host,
    port: config.bd.puerto,
    user: config.bd.usuario,
    password: config.bd.password,
    database: config.bd.nombre,
    ssl: config.bd.ssl
      ? (config.bd.sslCa ? { ca: config.bd.sslCa } : { rejectUnauthorized: false })
      : false
  });

  await cliente.connect();
  console.log(`Conectado a ${config.bd.host}:${config.bd.puerto}/${config.bd.nombre}`);

  try {
    // 2) Esquema (cada sentencia por separado: así el error señala la línea)
    let n = 0;
    for (const cruda of dividir(schema)) {
      const sentencia = sinComentarios(cruda);
      if (!/^(CREATE|DROP|ALTER|COMMENT)/i.test(sentencia)) continue;
      try {
        await cliente.query(sentencia);
        n += 1;
      } catch (error) {
        console.error('\nFalló esta sentencia del esquema:\n' + sentencia.slice(0, 400));
        throw error;
      }
    }
    console.log(`Esquema aplicado (${n} sentencias).`);

    // 3) Datos iniciales
    let filas = 0;
    for (const cruda of dividir(seed)) {
      const sentencia = sinComentarios(cruda);
      if (!/^INSERT/i.test(sentencia)) continue;
      try {
        const r = await cliente.query(sentencia);
        filas += r.rowCount || 0;
      } catch (error) {
        console.error('\nFalló este INSERT del seed:\n' + sentencia.slice(0, 400));
        throw error;
      }
    }
    console.log(`Datos iniciales insertados (${filas} filas).`);

    // 4) Secuencias al día (el seed trae ids explícitos)
    for (const tabla of TABLAS_CON_ID) {
      await cliente.query(
        `SELECT setval(
           pg_get_serial_sequence('${tabla}', 'id'),
           COALESCE((SELECT MAX(id) FROM ${tabla}), 1),
           true)`
      );
    }
    console.log('Secuencias de identidad ajustadas.');
    console.log('\nListo: la base PostgreSQL quedó con el esquema y los datos de ejemplo.');
  } finally {
    await cliente.end();
  }
}

importar().catch((error) => {
  console.error('\nError en la importación:', error.message);
  process.exit(1);
});
