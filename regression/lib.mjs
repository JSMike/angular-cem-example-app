/**
 * Shared helpers for the compiler scenarios in this directory.
 *
 * Scenario projects are written under `regression/.tmp/<name>` and compiled with the Angular
 * compiler installed in this application, so they exercise the same local build as the demo.
 * Projects live inside this repository so `@angular/core` resolves from `node_modules`.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const regressionDir = path.dirname(fileURLToPath(import.meta.url));
export const appDir = path.dirname(regressionDir);
export const tmpDir = path.join(regressionDir, '.tmp');
export const require = createRequire(path.join(appDir, 'package.json'));
export const ngc = await import(require.resolve('@angular/compiler-cli'));
export const ts = require('typescript');

export const BASE_COMPILER_OPTIONS = {
  strict: true,
  target: 'ES2022',
  module: 'preserve',
  moduleResolution: 'bundler',
  lib: ['es2022', 'dom'],
  types: [],
  skipLibCheck: true,
  experimentalDecorators: true,
  outDir: './out',
};

/** A manifest declaring one custom element with the given fields and module path. */
export function manifest(tagName, className, fields, modulePath = 'element.js') {
  return {
    schemaVersion: '2.1.0',
    modules: [
      {
        kind: 'javascript-module',
        path: modulePath,
        declarations: [
          { kind: 'class', name: className, customElement: true, tagName, members: fields },
        ],
        exports: [
          { kind: 'custom-element-definition', name: tagName, declaration: { name: className } },
          { kind: 'js', name: className, declaration: { name: className } },
        ],
      },
    ],
  };
}

export function component(template, members = '') {
  return `
    import {Component} from '@angular/core';

    @Component({selector: 'app-test', template: \`${template}\`})
    export class TestComponent {
      ${members}
    }
  `;
}

export function tsconfig(angularCompilerOptions, extra = {}) {
  return {
    compilerOptions: BASE_COMPILER_OPTIONS,
    angularCompilerOptions: { strictTemplates: true, ...angularCompilerOptions },
    ...extra,
  };
}

/** Writes a scenario project. Object values are serialized as JSON. */
export function writeProject(name, files) {
  const dir = path.join(tmpDir, name);
  rmSync(dir, { recursive: true, force: true });
  writeFiles(dir, files);
  return dir;
}

export function writeFiles(dir, files) {
  for (const [file, content] of Object.entries(files)) {
    const filePath = path.join(dir, file);
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(
      filePath,
      typeof content === 'string' ? content : JSON.stringify(content, null, 2),
    );
  }
}

/**
 * A compiler host that reuses unchanged source files, as build tools do in watch mode. New
 * `SourceFile` objects for unchanged declarations would make every rebuild a fresh compilation.
 */
export function createCachingHost(options) {
  const host = ngc.createCompilerHost({ options });
  const cache = new Map();
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const text = host.readFile(fileName);
    const cached = cache.get(fileName);
    if (cached !== undefined && cached.text === text) {
      return cached.sourceFile;
    }
    const sourceFile = getSourceFile(fileName, languageVersion, onError, shouldCreate);
    if (sourceFile !== undefined) {
      cache.set(fileName, { text, sourceFile });
    }
    return sourceFile;
  };
  return host;
}

/**
 * Compiles a project and returns its diagnostics. Pass the previous result to build
 * incrementally with the same host, as `ng serve` does after a file change.
 */
export function compile(tsconfigPath, { previous = null, emit = false } = {}) {
  const config = ngc.readConfiguration(tsconfigPath);
  assert.deepEqual(config.errors, [], 'tsconfig should parse');
  const host = previous?.host ?? createCachingHost(config.options);
  const program = new ngc.NgtscProgram(
    config.rootNames,
    config.options,
    host,
    previous?.program ?? undefined,
  );
  const diagnostics = [
    ...program.getNgOptionDiagnostics(),
    ...program.getTsSemanticDiagnostics(),
    ...program.getNgSemanticDiagnostics(),
  ];
  if (emit) {
    program.emit();
  }
  return { program, host, diagnostics: diagnostics.map(describeDiagnostic) };
}

export function describeDiagnostic(diagnostic) {
  const code =
    diagnostic.code < 0 ? `NG${String(-diagnostic.code).slice(2)}` : `TS${diagnostic.code}`;
  return {
    code,
    category: ts.DiagnosticCategory[diagnostic.category],
    file: diagnostic.file ? path.basename(diagnostic.file.fileName) : null,
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '),
  };
}

export function format(diagnostics) {
  return diagnostics.length === 0
    ? '  (no diagnostics)'
    : diagnostics
        .map((d) => `  ${d.category} ${d.code}${d.file ? ` ${d.file}` : ''}: ${d.message}`)
        .join('\n');
}

export function errors(diagnostics) {
  return diagnostics.filter((d) => d.category === 'Error');
}

export function templateDiagnostics(diagnostics) {
  return diagnostics.filter((d) => d.file !== null);
}

export function expectNoErrors(diagnostics, context) {
  assert.equal(
    errors(diagnostics).length,
    0,
    `${context}: expected no errors, got\n${format(diagnostics)}`,
  );
}

export function expectDiagnostic(diagnostics, code, text, context) {
  assert.ok(
    diagnostics.some((d) => d.code === code && d.message.includes(text)),
    `${context}: expected ${code} containing ${JSON.stringify(text)}, got\n${format(diagnostics)}`,
  );
}
