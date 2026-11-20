// ============================================================
// Restablecer la contraseña de un usuario (rescate del admin).
//
// Uso:
//   node scripts/restablecer-password.js <usuario> "<nueva contraseña>"
//
// Trabaja contra la base de datos configurada en el .env (o en las
// variables de entorno que se le pasen, para apuntar a la nube).
// Genera el hash bcrypt con las mismas rondas que la aplicación, así
// que la contraseña queda guardada exactamente igual que si se
// hubiera cambiado desde el panel. Si el usuario está desactivado,
// lo reactiva (si no, no podría entrar aunque acierte la clave).
//
// La contraseña NUNCA se imprime ni se guarda en ningún archivo.
// ============================================================

require('dotenv').config();
const fs = require('fs');
const bcrypt = require('bcrypt');
const mysql = require('mysql2/promise');
const { LIMITES } = require('../config/constantes');

const [, , usuarioArg, passwordArg] = process.argv;

if (!usuarioArg || !passwordArg) {
  console.error('Uso: node scripts/restablecer-password.js <usuario> "<nueva contraseña>"');
  process.exit(1);
}
if (passwordArg.length < 6) {
  console.error('La contraseña debe tener al menos 6 caracteres.');
  process.exit(1);
}

(async () => {
  const conexion = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: process.env.DB_SSL === '1'
      ? { rejectUnauthorized: true, ...(process.env.DB_SSL_CA ? { ca: fs.readFileSync(process.env.DB_SSL_CA) } : {}) }
      : undefined
  });

  try {
    const usuario = String(usuarioArg).toLowerCase();
    const [filas] = await conexion.query(
      'SELECT id, nombre, rol, activo FROM usuarios WHERE usuario = ? LIMIT 1',
      [usuario]
    );

    if (!filas.length) {
      console.error(`No existe ningún usuario "${usuario}" en ${process.env.DB_NAME}.`);
      const [lista] = await conexion.query(
        "SELECT usuario, rol, activo FROM usuarios WHERE rol = 'superadmin'"
      );
      if (lista.length) {
        console.error('Superadmins registrados: ' +
          lista.map((u) => `${u.usuario}${u.activo ? '' : ' (desactivado)'}`).join(', '));
      } else {
        console.error('ATENCIÓN: esta base de datos no tiene ningún superadmin.');
      }
      process.exitCode = 1;
      return;
    }

    const encontrado = filas[0];
    const hash = await bcrypt.hash(passwordArg, LIMITES.RONDAS_BCRYPT);
    await conexion.query(
      'UPDATE usuarios SET password_hash = ?, activo = 1 WHERE id = ?',
      [hash, encontrado.id]
    );

    console.log(`Contraseña restablecida para "${usuario}" (${encontrado.nombre}, rol ${encontrado.rol}).`);
    if (!encontrado.activo) console.log('El usuario estaba desactivado: se reactivó.');
    console.log(`Base de datos: ${process.env.DB_NAME} en ${process.env.DB_HOST}`);
    console.log('Ya puede iniciar sesión con la contraseña que acaba de escribir.');
  } finally {
    await conexion.end();
  }
})().catch((error) => {
  console.error('Error:', error.message);
  process.exit(1);
});
