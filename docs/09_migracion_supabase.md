# 09 · Migración a Supabase (PostgreSQL)

Guía para mover AutoHoteles ByTe de MySQL (Aiven) a **Supabase**, que es PostgreSQL.

El sistema soporta **los dos motores a la vez**: se elige con la variable `DB_MOTOR`. Mientras se valida Supabase, MySQL sigue funcionando sin tocar nada, y se puede volver atrás cambiando una sola variable.

---

## Qué se hizo para que esto sea posible

MySQL y PostgreSQL no hablan igual. En vez de reescribir las 237 consultas del sistema —con el riesgo que eso supone en el código que maneja dinero— se añadió una **capa de traducción** (`db/pool-postgres.js`) que expone exactamente la misma interfaz que `mysql2` y convierte al vuelo:

| MySQL | PostgreSQL |
|---|---|
| `?` | `$1`, `$2`, … (respetando los `?` dentro de textos) |
| `` `tabla` `` | `tabla` |
| `IN (?)` con lista | `IN ($1, $2, …)` |
| `VALUES ?` (lotes) | `VALUES ($1,$2),($3,$4)` |
| `resultado.insertId` | `… RETURNING id` |
| `affectedRows` | `rowCount` |
| `DATE(x)` | `CAST(x AS date)` |
| `DATE_FORMAT(x,'%Y-%m')` | `TO_CHAR(x,'YYYY-MM')` |
| `YEAR(x)` | `EXTRACT(YEAR FROM x)` |
| `DATE_SUB(x, INTERVAL 5 DAY)` | `(x - INTERVAL '5 day')` |
| `UNIX_TIMESTAMP()` | `EXTRACT(EPOCH FROM NOW())` |
| `DATABASE()` | `current_schema()` |
| `INSERT IGNORE` | `INSERT … ON CONFLICT DO NOTHING` |
| `SET FOREIGN_KEY_CHECKS = 0/1` | `SET session_replication_role = 'replica'/'origin'` |

Los tipos llegan igual que con MySQL: los `NUMERIC` como número y las fechas como texto `'YYYY-MM-DD HH:MM:SS'` en hora de Guatemala, **sin conversión de zona horaria** (el sistema nunca convierte zonas: la hora GT se guarda tal cual).

Además se ajustaron tres cosas en el código, de forma compatible con ambos motores:

- Cinco `GROUP BY` del catálogo de consultas (PostgreSQL exige que toda columna no agregada esté agrupada; añadirlas también es válido en MySQL).
- La tabla de sesiones: con MySQL la crea `express-mysql-session` (`session_id`/`expires`) y con PostgreSQL `connect-pg-simple` (`sid`/`expire`). Los dos sitios que la consultan eligen según el motor.
- Tras restaurar un respaldo en PostgreSQL se reajustan las **secuencias** de identidad; sin eso, el primer registro nuevo chocaría con una clave duplicada.

---

## Paso 1 · Crear la base en Supabase

1. Cree un proyecto en [supabase.com](https://supabase.com) y guarde la contraseña de la base.
2. En **Project Settings → Database → Connection string**, use la del **Session pooler**, no la conexión directa: la directa solo responde por IPv6 y muchas plataformas (Render incluida) salen por IPv4.

De esa cadena salen los datos que se necesitan:

```
postgresql://postgres.abcdefghijkl:CONTRASEÑA@aws-0-us-east-1.pooler.supabase.com:5432/postgres
             └──────── usuario ────────┘ └───┘  └──────────── host ─────────────┘ └──┘ └──┘
                                      contraseña                                 puerto  base
```

## Paso 2 · Cargar el esquema

Con las variables de Supabase en el `.env` (o exportadas en la terminal):

```
DB_MOTOR=postgres
DB_HOST=aws-0-us-east-1.pooler.supabase.com
DB_PORT=5432
DB_USER=postgres.abcdefghijkl
DB_PASSWORD=la-contraseña-del-proyecto
DB_NAME=postgres
DB_SSL=1
```

```bash
npm run db:importar:pg -- --confirmar
```

Ese comando genera `db/schema.postgres.sql` a partir de `db/schema.sql` (para que nunca quede atrasado), crea las tablas, carga los datos de ejemplo y ajusta las secuencias.

> **Ojo:** es destructivo, borra y recrea las tablas. Para una base que ya tiene datos reales, vea el paso 4.

## Paso 3 · Apuntar la aplicación

En Render, en **Environment**, cambie las variables a las de arriba (lo esencial es añadir `DB_MOTOR=postgres`) y despliegue. Si algo sale mal, se vuelve a MySQL quitando `DB_MOTOR` y restaurando las variables anteriores: el código es el mismo.

## Paso 4 · Llevar los datos reales

Sin herramientas externas, usando el propio módulo de **Respaldos** del superadmin:

1. Con el sistema todavía en MySQL (Aiven encendido), entre como superadmin → **Respaldos → Descargar respaldo completo**. Se descarga un JSON con las 17 tablas.
2. Cambie la aplicación a Supabase (pasos 2 y 3).
3. Entre de nuevo como superadmin → **Respaldos → Elegir archivo** → marque la casilla y escriba `RESTAURAR`.

La restauración reemplaza todo lo que cargó el seed por sus datos reales y deja las secuencias listas para seguir operando. Está cubierto por las pruebas automáticas en los dos motores.

---

## Verificación

La suite completa corre contra cualquiera de los dos motores:

```bash
npm test
```

Resultado al preparar esta migración: **259/259 en PostgreSQL 16 (Docker)**, **259/259 contra el Supabase real del proyecto** (región us-east-2, Session pooler) y **259/259 en MySQL/MariaDB**, con el mismo código.

Para probar en local sin tocar la nube, con Docker:

```bash
docker run -d --name autohotel-pg -e POSTGRES_PASSWORD=pruebas -e POSTGRES_DB=autohotel_saas -p 5433:5432 postgres:16
```

y luego las variables `DB_MOTOR=postgres`, `DB_HOST=127.0.0.1`, `DB_PORT=5433`, `DB_USER=postgres`, `DB_PASSWORD=pruebas`, `DB_NAME=autohotel_saas` (sin `DB_SSL`).

---

## Limitaciones conocidas

- **Use el Session pooler de Supabase**: el host `aws-0-<región>.pooler.supabase.com` en el **puerto 5432**. El panel de Supabase ofrece por defecto el *Transaction pooler* (puerto **6543**), que no garantiza el estado de sesión que necesitan las transacciones con `SET` (restauración de respaldos).
- **No hace falta el complemento "Dedicated IPv4" de pago.** La conexión *directa* (`db.<ref>.supabase.co`) es solo IPv6 y no sirve ni desde Render ni desde una red doméstica sin IPv6; el *shared pooler* acepta IPv4 sin costo. Comprobado: el host directo no resuelve ninguna dirección IPv4 y el pooler sí (13.59.95.192).
- La restauración de respaldos ejecuta `SET session_replication_role`, que requiere un rol con privilegios. El usuario `postgres` del proyecto lo tiene; un rol restringido no podría restaurar.
- `db/schema.postgres.sql` es **generado**: no editarlo a mano. Cambie `db/schema.sql` y vuelva a ejecutar `npm run db:traducir:pg`.
