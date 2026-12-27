import { execFileSync } from 'node:child_process'
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sourceManifest from '../package.json' with { type: 'json' }

const root = fileURLToPath(new URL('../', import.meta.url))
const staging = await mkdtemp(join(tmpdir(), 'decision-model-build-'))

const CLIENT_EXTERNALS = ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'] as const

const manifest = {
  name: sourceManifest.name,
  version: sourceManifest.version,
  private: sourceManifest.private,
  type: sourceManifest.type,
  description: sourceManifest.description,
  exports: {
    '.': './index.js',
    './client': './client.js',
    './locale/*.json': './locale/*.json',
    './icon': './icon.svg',
  },
  engines: {
    node: sourceManifest.engines.node,
    dsh: sourceManifest.engines.dsh,
  },
  dsh: {
    bundle: { patch: './cordis.patch.yml' },
    client: {
      platform: 'web',
      immediately: true,
    },
  },
}

async function bundle(target: 'server' | 'client'): Promise<string> {
  const output = join(staging, `${target}.js`)
  execFileSync(
    process.execPath,
    [
      '--no-env-file',
      'build',
      `src/${target}/index.ts`,
      '--packages=bundle',
      '--sourcemap=none',
      `--target=${target === 'server' ? 'node' : 'browser'}`,
      `--format=${target === 'server' ? 'esm' : 'cjs'}`,
      `--outfile=${output}`,
      ...(target === 'client' ? ['--production', ...CLIENT_EXTERNALS.map((name) => `--external=${name}`)] : []),
    ],
    { cwd: root, stdio: 'inherit' },
  )
  const text = await readFile(output, 'utf8')
  const imports = new Bun.Transpiler({ loader: 'js' }).scanImports(text)
  if (target === 'server') {
    for (const dep of imports) {
      if (!dep.path.startsWith('node:')) {
        throw new Error(`Unexpected server runtime import (host packages must not be imported at runtime): ${dep.path}`)
      }
    }
  } else {
    for (const dep of imports) {
      if (!CLIENT_EXTERNALS.includes(dep.path as (typeof CLIENT_EXTERNALS)[number])) {
        throw new Error(`Unexpected client runtime import: ${dep.path}`)
      }
    }
  }
  return text
}

try {
  const serverText = await bundle('server')
  const clientText = await bundle('client')

  const registeredClient = `window.__ModuleLoader__.load({
  id: ${JSON.stringify(manifest.name)},
  factory(require) {
    const module = { exports: {} };
    const exports = module.exports;
${clientText}
    return module.exports;
  },
});
`

  const dist = join(root, 'dist')
  await rm(dist, { recursive: true, force: true })
  await mkdir(dist, { recursive: true })
  await writeFile(join(dist, 'index.js'), serverText)
  await writeFile(join(dist, 'client.js'), registeredClient)
  await writeFile(join(dist, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  await cp(join(root, 'assets'), dist, { recursive: true })
  await copyFile(join(root, 'README.md'), join(dist, 'README.md')).catch(() => {})
  await copyFile(join(root, 'README.zh-CN.md'), join(dist, 'README.zh-CN.md')).catch(() => {})
  await copyFile(join(root, 'LICENSE'), join(dist, 'LICENSE')).catch(() => {})
  console.log(`Built ${manifest.name}@${manifest.version} -> dist/`)
} finally {
  await rm(staging, { recursive: true, force: true })
}
