import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { unzipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { nextBuild } from '../scripts/lib/next-build.mjs';
import { LATEST_KEY, empaquetar, estamparVersion, latestJson, ultimoBuildPublicado } from '../scripts/publicar.mjs';

// INFRA-1727 C1: lo servido el 11-12 era la build 255 y el contador por commits del tronco iba
// por 74. Una extension instalada compara el numero de build para decidirse a actualizarse, asi
// que publicar 74 dejaba el zip nuevo servido y a las instaladas sin enterarse.
describe('nextBuild: el build publicado nunca es menor que el ultimo (INFRA-1727)', () => {
  it('con el ultimo publicado en 255 y 74 commits, calcula un build estrictamente mayor que 255', () => {
    const build = nextBuild(255, 74);
    expect(build).toBeGreaterThan(255);
    expect(build).toBe(256);
  });

  it('empate: el contador iguala al publicado y aun asi sube', () => {
    expect(nextBuild(255, 255)).toBe(256);
  });

  it('con el contador del repo por delante, sigue subiendo de uno en uno', () => {
    expect(nextBuild(255, 300)).toBe(301);
  });

  it('almacen vacio (sin latest.json): 0 + contador', () => {
    expect(nextBuild(0, 74)).toBe(75);
  });

  it('un ultimo publicado ilegible no se traduce en un numero a ciegas: falla', () => {
    for (const ultimo of [null, undefined, NaN, -1, 2.5, '255', {}]) {
      expect(() => nextBuild(ultimo as number, 74)).toThrow(/ultimo build publicado/);
    }
    for (const commits of [null, undefined, NaN, -1, 1.5, '74']) {
      expect(() => nextBuild(255, commits as number)).toThrow(/commits del tronco/);
    }
  });

  it('dos publicaciones seguidas dan dos builds crecientes, ninguno menor que la anterior (C3)', () => {
    let publicado = 255;
    const primero = nextBuild(publicado, 74);
    publicado = primero;
    const segundo = nextBuild(publicado, 75);
    expect(primero).toBeGreaterThan(255);
    expect(segundo).toBeGreaterThan(primero);
  });
});

// Lo que lee el servidor (published-extension.ts) y lo que estampa el manifest del zip.
describe('latest.json y la version del manifest (INFRA-1727 C2)', () => {
  it('latest.json conserva los cuatro campos que valida el servidor y anade zipSha256', () => {
    const leido = JSON.parse(latestJson({ version: '2.4.0.256', build: 256, sha: '02f2c51', zipSha256: 'aa' }));
    expect(leido).toEqual({
      version: '2.4.0.256',
      build: 256,
      sha: '02f2c51',
      publishedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
      zipSha256: 'aa',
    });
  });

  it('la version del manifest se estampa <version>.<build> sin acumular sufijos', () => {
    expect(estamparVersion('2.4.0', 256)).toBe('2.4.0.256');
    expect(estamparVersion('2.4.0.118', 256)).toBe('2.4.0.256');
  });
});

describe('el zip que se sube (INFRA-1727 C2)', () => {
  const dist = (() => {
    const dir = mkdtempSync(join(tmpdir(), 'dist-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ manifest_version: 3, version: '2.4.0' }));
    writeFileSync(join(dir, 'assets', 'a.js'), 'console.log(1)');
    writeFileSync(join(dir, 'config.json'), '{"connectionId":"aleatorio"}');
    return dir;
  })();

  it('lleva el manifest estampado y todo el dist, y suelta config.json', () => {
    const zip = unzipSync(new Uint8Array(empaquetar(dist, { manifest_version: 3, version: '2.4.0.256' })));
    expect(Object.keys(zip).sort()).toEqual(['assets/a.js', 'manifest.json']);
    expect(JSON.parse(Buffer.from(zip['manifest.json']).toString()).version).toBe('2.4.0.256');
  });
});

describe('latest.json ilegible o ausente: no se publica (INFRA-1727)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const s3SinNada = {
    send: async () => {
      throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
    },
  };
  const s3Con = (latest: unknown) => ({
    send: async () => ({ Body: { transformToString: async () => JSON.stringify(latest) } }),
  });

  it('sin latest.json en el almacén y sin respuesta del servidor, falla en vez de publicar a ciegas', async () => {
    vi.stubEnv('AGENT_JAKE_SERVED_LATEST', 'http://127.0.0.1:1/latest.json');
    await expect(ultimoBuildPublicado(s3SinNada, 'agent-jake-pocharlies')).rejects.toThrow(/No se publica/);
  });

  it('el latest.json del almacén manda sobre el servido', async () => {
    expect(await ultimoBuildPublicado(s3Con({ build: 300 }), 'b')).toEqual({ build: 300, fuente: 's3://b/extension/latest.json' });
  });

  it('con el almacén vacío (nace así), el último publicado es el que sirve el servidor', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ build: 255 }) }));
    const ultimo = await ultimoBuildPublicado(s3SinNada, 'agent-jake-pocharlies');
    expect(ultimo.build).toBe(255);
    expect(nextBuild(ultimo.build, 74)).toBe(256);
  });

  it('403 del almacén (OVH sin ListBucket responde así a una clave inexistente) vale como vacío', async () => {
    const denegado = {
      send: async () => {
        throw Object.assign(new Error('AccessDenied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } });
      },
    };
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ build: 255 }) }));
    const ultimo = await ultimoBuildPublicado(denegado, 'agent-jake-pocharlies');
    expect(ultimo.build).toBe(255);
    expect(ultimo.fuente).toBe('https://browser-mcp.lan.e-dani.com/download/latest.json');
  });

  it('un latest.json que no es JSON en el almacén aborta la publicación', async () => {
    const roto = { send: async () => ({ Body: { transformToString: async () => '{no es json' } }) };
    await expect(ultimoBuildPublicado(roto, 'b')).rejects.toThrow(/no es JSON válido/);
  });

  it('la clave del zip es inmutable por build y el puntero es latest.json', () => {
    expect(LATEST_KEY).toBe('extension/latest.json');
    expect(latestJson({ version: '2.4.0.256', build: 256, sha: 'abc', zipSha256: 'aa' })).toContain('"zipSha256":"aa"');
  });
});
