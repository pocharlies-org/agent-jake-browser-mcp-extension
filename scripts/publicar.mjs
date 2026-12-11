// Publica la extension de agent-jake en el almacen versionado (INFRA-1727).
//
//   node scripts/publicar.mjs [--dry-run] [--dist <dir>]
//
// Deja dos objetos en el bucket privado de OVH (API S3, path-style):
//   extension/builds/<build>/agent-jake-browser-extension.zip   inmutable, uno por build
//   extension/latest.json                                        puntero que lee el servidor
// El zip va primero y el puntero al final: cuando latest.json anuncia una build, su zip ya esta.
// El numero de build lo calcula nextBuild — max(ultimo publicado, commits del tronco) + 1 — y el
// ultimo publicado se lee del propio almacen; si no se puede determinar, este script FALLA.
//
// Requiere S3_BUCKET + AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY del subusuario acotado al prefijo
// extension/* (nunca el compartido k8s-objectstore). Opcionales: S3_ENDPOINT, S3_REGION,
// AGENT_JAKE_SERVED_LATEST.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { zipSync } from 'fflate';

import { nextBuild } from './lib/next-build.mjs';

export const LATEST_KEY = 'extension/latest.json';
export const ZIP_NAME = 'agent-jake-browser-extension.zip';
export const zipKey = (build) => `extension/builds/${build}/${ZIP_NAME}`;
const LATEST_SERVIDO = 'https://browser-mcp.lan.e-dani.com/download/latest.json';

/** Lo que valida published-extension.ts del servidor: los cuatro campos + zipSha256 (aditivo). */
export function latestJson({ version, build, sha, zipSha256, publishedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') }) {
  return JSON.stringify({ version, build, sha, publishedAt, zipSha256 }) + '\n';
}

/** El manifest del zip reporta el mismo numero que latest.json: <version del package>.<build>. */
export function estamparVersion(version, build) {
  return `${String(version).split('.').slice(0, 3).join('.')}.${build}`;
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', args, { encoding: 'utf-8' }).trim();

/** El dist compilado, con el manifest estampado y sin config.json (el servidor inyecta el suyo). */
export function empaquetar(dist, manifest) {
  const entries = {};
  const añadir = (dir, prefijo) => {
    for (const nombre of readdirSync(dir).sort()) {
      const ruta = join(dir, nombre), relativa = prefijo + nombre;
      if (statSync(ruta).isDirectory()) añadir(ruta, relativa + '/');
      else if (relativa !== 'config.json') entries[relativa] = new Uint8Array(readFileSync(ruta));
    }
  };
  añadir(dist, '');
  entries['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest, null, 2) + '\n');
  return Buffer.from(zipSync(entries));
}

function clienteS3() {
  const { S3_BUCKET, S3_ENDPOINT, S3_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY } = process.env;
  if (!S3_BUCKET) throw new Error('falta S3_BUCKET: sin bucket no hay donde publicar');
  if (!AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY) {
    throw new Error('faltan AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY del subusuario S3 de publicación');
  }
  return {
    bucket: S3_BUCKET,
    s3: new S3Client({
      region: S3_REGION || 'sbg',
      endpoint: S3_ENDPOINT || 'https://s3.sbg.io.cloud.ovh.net',
      forcePathStyle: true,
      credentials: { accessKeyId: AWS_ACCESS_KEY_ID, secretAccessKey: AWS_SECRET_ACCESS_KEY },
    }),
  };
}

const esAusente = (e) => e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404;

const entero = (v, que) => {
  if (!Number.isInteger(v) || v < 0) throw new Error(`${que} ilegible: ${JSON.stringify(v)}`);
  return v;
};

async function leerJsonS3(s3, bucket, clave, que) {
  let objeto;
  try {
    objeto = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: clave }));
  } catch (e) {
    if (esAusente(e)) return null;
    throw new Error(`no se pudo leer ${que} (s3://${bucket}/${clave}): ${e.message}`);
  }
  try {
    return JSON.parse(await objeto.Body.transformToString());
  } catch {
    throw new Error(`${que} (s3://${bucket}/${clave}) existe pero no es JSON válido: no se publica`);
  }
}

async function leerJsonUrl(url, que) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!res?.ok) return null;
  try {
    return await res.json();
  } catch {
    throw new Error(`${que} (${url}) responde pero no es JSON válido: no se publica`);
  }
}

/**
 * Ultimo build publicado. La fuente de verdad es el almacen; estando vacio (nace asi), el ultimo
 * publicado es el que sigue sirviendo el servidor desde el PVC. Sin ninguna de las dos no se
 * publica: un numero a ciegas deja a las extensiones instaladas sin actualizarse.
 * shortcut: el puente con el /download del servidor sobra en cuanto el bucket es la unica fuente.
 */
export async function ultimoBuildPublicado(s3, bucket) {
  const delAlmacen = await leerJsonS3(s3, bucket, LATEST_KEY, 'latest.json del almacén');
  if (delAlmacen) return { build: entero(delAlmacen.build, 'build del latest.json del almacén'), fuente: `s3://${bucket}/${LATEST_KEY}` };
  const url = process.env.AGENT_JAKE_SERVED_LATEST || LATEST_SERVIDO;
  const servido = await leerJsonUrl(url, 'latest.json servido');
  if (servido) return { build: entero(servido.build, 'build del latest.json servido'), fuente: url };
  throw new Error(
    `no se pudo determinar el último build publicado (sin s3://${bucket}/${LATEST_KEY} y sin respuesta de ${url}): ` +
      'publicar un número a ciegas dejaría a las extensiones instaladas sin actualizarse. No se publica.',
  );
}

async function shaDelZipEnAlmacen(s3, bucket, clave) {
  try {
    const cabecera = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: clave }));
    if (cabecera.metadata?.zipsha256) return cabecera.metadata.zipsha256;
    const objeto = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: clave }));
    return sha256(Buffer.from(await objeto.Body.transformToByteArray()));
  } catch (e) {
    if (esAusente(e)) return null;
    throw new Error(`no se pudo consultar s3://${bucket}/${clave}: ${e.message}`);
  }
}

async function publicar({ dry, dist }) {
  for (const fichero of ['.env', '.env.local']) {
    if (existsSync(fichero)) throw new Error(`${fichero} en el repo: su nWS_TOKEN acabaría en el zip público; publica desde un checkout limpio`);
  }
  const { s3, bucket } = clienteS3();
  const commits = Number(git('rev-list', '--count', 'HEAD'));
  const sha = git('rev-parse', '--short', '7', 'HEAD');
  const ultimo = await ultimoBuildPublicado(s3, bucket);
  const build = nextBuild(ultimo.build, commits);

  const manifestRuta = join(dist, 'manifest.json');
  if (!existsSync(manifestRuta)) throw new Error(`no hay ${manifestRuta}: falta npm run build`);
  const manifest = JSON.parse(readFileSync(manifestRuta, 'utf-8'));
  const version = estamparVersion(JSON.parse(readFileSync('package.json', 'utf-8')).version, build);
  manifest.version = version;

  const zip = empaquetar(dist, manifest);
  const zipSha256 = sha256(zip);
  const clave = zipKey(build);
  console.log(`publicar: último publicado ${ultimo.build} (${ultimo.fuente}), ${commits} commits → build ${build}, versión ${version}, zipSha256 ${zipSha256}`);

  const existente = await shaDelZipEnAlmacen(s3, bucket, clave);
  if (existente && existente !== zipSha256) {
    throw new Error(`s3://${bucket}/${clave} ya existe con otro zip (${existente} ≠ ${zipSha256}): dos troncos no pueden publicar el mismo build`);
  }
  if (dry) {
    console.log(`dry-run: no se sube nada (build ${build}, sha ${sha})`);
    return { build, version, zipSha256 };
  }

  // El zip primero: cuando el puntero anuncie la build, su zip ya está servible.
  await s3.send(new PutObjectCommand({
    Bucket: bucket, Key: clave, Body: zip, ContentType: 'application/zip', Metadata: { zipsha256: zipSha256 },
  }));
  const vuelta = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: clave }));
  if (sha256(Buffer.from(await vuelta.Body.transformToByteArray())) !== zipSha256) {
    throw new Error(`el zip re-descargado de s3://${bucket}/${clave} no coincide con el subido`);
  }
  await s3.send(new PutObjectCommand({
    Bucket: bucket, Key: LATEST_KEY, ContentType: 'application/json', CacheControl: 'no-cache',
    Body: latestJson({ version, build, sha, zipSha256 }),
  }));
  console.log(`publicada la build ${build} (${sha}) en s3://${bucket}/${clave}`);
  return { build, version, zipSha256 };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--dist');
  publicar({ dry: argv.includes('--dry-run'), dist: i === -1 ? 'dist' : argv[i + 1] })
    .catch((e) => { console.error(`publicar: ${e.message}`); process.exit(1); });
}
