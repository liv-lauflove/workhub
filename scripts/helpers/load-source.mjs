import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = process.cwd();
const requireProject = createRequire(path.join(root, 'package.json'));
const ts = requireProject('typescript');

export function loadSource(relative, dependencies = {}, cache = new Map()) {
  const file = path.join(root, relative);
  if (cache.has(file)) {
    return cache.get(file);
  }

  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;

  const sourceModule = { exports: {} };
  cache.set(file, sourceModule.exports);

  const requireSource = (name) => {
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    if (name === 'zod') return requireProject(name);
    if (name === 'server-only') return {};
    if (name.startsWith('node:')) return createRequire(import.meta.url)(name);
    if (name.startsWith('.')) {
      const resolved = path.resolve(path.dirname(file), name);
      const targetTs = resolved.endsWith('.ts') ? resolved : `${resolved}.ts`;
      if (fs.existsSync(targetTs)) {
        return loadSource(path.relative(root, targetTs), dependencies, cache);
      }
    }
    if (name.startsWith('@/')) {
      const target = path.join(root, name.replace(/^@\//, 'src/'));
      const targetTs = target.endsWith('.ts') ? target : `${target}.ts`;
      if (fs.existsSync(targetTs)) {
        return loadSource(path.relative(root, targetTs), dependencies, cache);
      }
    }
    throw new Error(`Unexpected test dependency (${relative}): ${name}`);
  };

  new Function('require', 'module', 'exports', output)(
    requireSource,
    sourceModule,
    sourceModule.exports
  );
  cache.set(file, sourceModule.exports);
  return sourceModule.exports;
}
