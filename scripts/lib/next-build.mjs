// Calculo del numero de build con el que se publica la extension (INFRA-1727).
//
// Una extension instalada compara este numero para decidirse a actualizarse. Publicar un numero
// menor deja el zip nuevo servido y a las instaladas sin enterarse: lo servido el 11-12 era la
// build 255 mientras el contador por commits del tronco iba por 74. De ahi que el build no sea
// el contador del repo, sino max(ultimo publicado, contador) + 1.
//
// `lastPublishedBuild` llega del almacén (s3://<bucket>/extension/latest.json); 0 = almacen vacio.
export function nextBuild(lastPublishedBuild, commitCount) {
  const ultimo = enteroPosible(lastPublishedBuild, 'ultimo build publicado');
  const commits = enteroPosible(commitCount, 'commits del tronco');
  return Math.max(ultimo, commits) + 1;
}

function enteroPosible(valor, que) {
  if (!Number.isInteger(valor) || valor < 0) {
    throw new Error(`${que} ilegible o fuera de rango: ${JSON.stringify(valor)}`);
  }
  return valor;
}
