#!/usr/bin/env node
/**
 * What remains of the 2026-11-10 design review of the Custom Elements Manifest integration after
 * the fixes that `run.mjs` covers (scenarios R1 to R6).
 *
 * A "limit" is behavior that is by design and that the Angular documentation states. The scenario
 * shows that it still holds, so that a change to it is noticed. A "measurement" reports numbers
 * for the manifests that this application configures.
 *
 * Usage: node regression/claims.mjs [scenario-name-filter]
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import {
  BASE_COMPILER_OPTIONS,
  appDir,
  compile,
  createCachingHost,
  manifest,
  ngc,
  require,
  tmpDir,
  ts,
  tsconfig,
  writeProject,
} from './lib.mjs';

/** A standalone component source. `decorator` adds fields to `@Component`, such as `schemas`. */
function componentSource(template, { members = '', decorator = '', imports = '' } = {}) {
  return `
    import {Component${imports}} from '@angular/core';

    @Component({selector: 'app-test', template: \`${template}\`${decorator}})
    export class TestComponent {
      ${members}
    }
  `;
}

/**
 * Type-checks standalone TypeScript lines in this application's module-resolution context and
 * returns the diagnostics of each line. This is how a type would behave inside a type-check block.
 */
function typeProbe(lines) {
  const fileName = path.join(appDir, '__claims_probe__.ts');
  const text = lines.join('\n');
  const options = ts.convertCompilerOptionsFromJson(
    { ...BASE_COMPILER_OPTIONS, noEmit: true },
    appDir,
  ).options;
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, languageVersion, ...rest) =>
    name === fileName
      ? ts.createSourceFile(name, text, languageVersion, true)
      : getSourceFile(name, languageVersion, ...rest);
  const fileExists = host.fileExists.bind(host);
  host.fileExists = (name) => name === fileName || fileExists(name);
  const readFile = host.readFile.bind(host);
  host.readFile = (name) => (name === fileName ? text : readFile(name));
  const program = ts.createProgram({ rootNames: [fileName], options, host });
  const source = program.getSourceFile(fileName);
  const byLine = lines.map(() => []);
  for (const diagnostic of program.getSemanticDiagnostics(source)) {
    const { line } = source.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
    byLine[line].push(`TS${diagnostic.code}`);
  }
  return byLine;
}

/**
 * Lets a scenario read the compiler's manifest index. The compiler exposes its template type
 * checker only when this internal option is set.
 */
const EXPOSE_TYPE_CHECKER = { _enableTemplateTypeChecker: true };

/** The manifest index the compiler built for a program, after type validation. */
function manifestIndexOf(program) {
  return program.compiler.getTemplateTypeChecker().getCustomElementsManifestIndex();
}

function percent(count, total) {
  return total === 0 ? 'n/a' : `${Math.round((100 * count) / total)}%`;
}

const scenarios = [
  {
    name: 'type-coverage',
    kind: 'measurement',
    claim:
      'How many properties and events of the configured manifests Angular can type-check, and ' +
      'where each type comes from.',
    run() {
      const entries = ngc.readConfiguration(path.join(appDir, 'tsconfig.app.json')).options
        .customElementsManifests;
      const columns = [
        'elements',
        'classes',
        'properties',
        'fromManifest',
        'fromClass',
        'untyped',
        'classOnly',
        'events',
        'eventsTyped',
      ];
      const total = Object.fromEntries(columns.map((column) => [column, 0]));
      // Two builds of Angular that print the same fingerprint load the manifests identically.
      const fingerprint = createHash('sha256');
      const rows = entries.map((entry, index) => {
        const absoluteEntry = entry.startsWith('.') ? path.resolve(appDir, entry) : entry;
        const dir = writeProject(`${this.name}-${index}`, {
          'tsconfig.json': tsconfig({
            ...EXPOSE_TYPE_CHECKER,
            customElementsManifests: [absoluteEntry],
            customElementsManifestsDiagnostics: 'verbose',
          }),
          'test.ts': componentSource('<div></div>'),
        });
        const { program, diagnostics } = compile(path.join(dir, 'tsconfig.json'));
        fingerprint.update(JSON.stringify([manifestIndexOf(program)?.schemas ?? [], diagnostics]));
        const row = Object.fromEntries(columns.map((column) => [column, 0]));
        for (const schema of manifestIndexOf(program)?.schemas ?? []) {
          row.elements++;
          row.classes += schema.instanceCheckType === undefined ? 0 : 1;
          for (const property of schema.properties) {
            if (property.fromElementClass) {
              row.classOnly++;
              continue;
            }
            row.properties++;
            if (property.checkType !== undefined) {
              row.fromManifest++;
            } else if (property.classCheckType !== undefined) {
              row.fromClass++;
            } else {
              row.untyped++;
            }
          }
          row.events += schema.events.length;
          row.eventsTyped += schema.events.filter((e) => e.checkType !== undefined).length;
        }
        for (const column of columns) {
          total[column] += row[column];
        }
        return { entry, ...row };
      });
      const line = (label, r) =>
        `${label.padEnd(68)} elements ${String(r.elements).padStart(3)}` +
        ` (class ${String(r.classes).padStart(3)})` +
        `  properties ${String(r.properties).padStart(4)}:` +
        ` manifest type ${String(r.fromManifest).padStart(4)},` +
        ` class type ${String(r.fromClass).padStart(3)},` +
        ` unchecked ${String(r.untyped).padStart(3)}` +
        `  class-only ${String(r.classOnly).padStart(4)}` +
        `  events typed ${String(r.eventsTyped).padStart(3)}/${String(r.events).padEnd(3)}`;
      return {
        reproduced: true,
        evidence: [
          ...rows.map((r) => line(r.entry, r)),
          line('TOTAL', total),
          `${percent(total.fromManifest + total.fromClass, total.properties)} of the manifest ` +
            `properties are type-checked, ${percent(total.eventsTyped, total.events)} of the events`,
          `fingerprint of every schema and warning: ${fingerprint.digest('hex').slice(0, 16)}`,
        ],
      };
    },
  },
  {
    name: 'runtime-property-name-depends-on-config',
    kind: 'limit',
    claim:
      'Documented under "Generated code": a template compiled without the manifest, such as ' +
      'one compiled at runtime, sets `readOnly` where the ahead-of-time compiled template sets ' +
      'the declared `readonly`.',
    run() {
      const files = {
        'custom-elements.json': manifest('exact-input', 'ExactInput', [
          { kind: 'field', name: 'readonly', type: { text: 'boolean' } },
        ]),
      };
      const emitted = (name, angularCompilerOptions, decorator, imports) => {
        const dir = writeProject(name, {
          ...files,
          'tsconfig.json': tsconfig(angularCompilerOptions),
          'test.ts': componentSource('<exact-input [readonly]="flag"></exact-input>', {
            members: 'flag = true;',
            decorator,
            imports,
          }),
        });
        compile(path.join(dir, 'tsconfig.json'), { emit: true });
        const output = readFileSync(path.join(dir, 'out/test.js'), 'utf8');
        return /ɵɵ(?:domProperty|property)\("([^"]+)"/.exec(output)?.[1];
      };
      const withManifest = emitted(
        `${this.name}-with`,
        { customElementsManifests: ['./custom-elements.json'] },
        '',
        '',
      );
      // What a library compiled without the option, or a JIT-compiled template, produces.
      const withoutManifest = emitted(
        `${this.name}-without`,
        {},
        ', schemas: [CUSTOM_ELEMENTS_SCHEMA]',
        ', CUSTOM_ELEMENTS_SCHEMA',
      );
      return {
        reproduced: withManifest === 'readonly' && withoutManifest === 'readOnly',
        evidence: [
          `compiled with the manifest:    sets "${withManifest}"`,
          `compiled without the manifest: sets "${withoutManifest}"`,
        ],
      };
    },
  },
  {
    name: 'used-elements-with-an-element-class',
    kind: 'measurement',
    claim:
      'Which manifest elements used by this application have an element class that Angular can ' +
      'read. The others keep the member list of their manifest, and `HTMLElementTagNameMap` ' +
      'would cover about half of them.',
    run() {
      const config = ngc.readConfiguration(path.join(appDir, 'tsconfig.app.json'));
      const program = new ngc.NgtscProgram(
        config.rootNames,
        { ...config.options, ...EXPOSE_TYPE_CHECKER },
        createCachingHost(config.options),
      );
      const index = manifestIndexOf(program);
      const tsProgram = program.getTsProgram();
      const checker = tsProgram.getTypeChecker();
      const used = new Set();
      for (const sourceFile of tsProgram.getSourceFiles()) {
        if (sourceFile.isDeclarationFile || sourceFile.fileName.includes('node_modules')) {
          continue;
        }
        const htmlPath = sourceFile.fileName.replace(/\.ts$/, '.html');
        const text = sourceFile.text + (existsSync(htmlPath) ? readFileSync(htmlPath, 'utf8') : '');
        for (const [, tagName] of text.matchAll(/<([a-z][a-z0-9]*-[a-z0-9-]+)/g)) {
          if (index.getSchema(tagName) !== null) {
            used.add(tagName);
          }
        }
      }
      const map = checker.getDeclaredTypeOfSymbol(
        checker.resolveName('HTMLElementTagNameMap', undefined, ts.SymbolFlags.Type, false),
      );
      const withClass = [];
      const viaMap = [];
      const neither = [];
      for (const tagName of [...used].sort()) {
        if (index.getSchema(tagName).instanceCheckType !== undefined) {
          withClass.push(tagName);
        } else if (map.getProperty(tagName) !== undefined) {
          viaMap.push(tagName);
        } else {
          neither.push(tagName);
        }
      }
      return {
        reproduced: true,
        evidence: [
          `${used.size} manifest elements used in templates`,
          `class located through the manifest (${withClass.length}): ${withClass.join(', ')}`,
          `no manifest class, but in HTMLElementTagNameMap (${viaMap.length}): ${viaMap.join(', ')}`,
          `in neither (${neither.length}): ${neither.join(', ')}`,
        ],
      };
    },
  },
  {
    name: 'class-member-assignments-fail-open',
    kind: 'limit',
    claim:
      'The TypeScript behavior that class-backed property checks rely on: an assignment to a ' +
      'member of the element class checks the value and covers inherited members. Angular only ' +
      'writes such an assignment after it resolved the class and the member, because TypeScript ' +
      'accepts every value for a member of a class that it cannot resolve.',
    run() {
      const probe = typeProbe([
        'var button = null! as import("@spectrum-web-components/button").Button;',
        'button["variant"] = "bogus";',
        'button["variant"] = "accent";',
        'button["disabled"] = "yes";',
        'button["notAMember"] = 123;',
        'var missingModule = null! as import("@does/not-exist").Button;',
        'missingModule["variant"] = 123;',
      ]);
      const expected = [[], ['TS2322'], [], ['TS2322'], ['TS7053'], ['TS2307'], []];
      const shown = (line) => probe[line].join(', ') || 'no error';
      return {
        reproduced: JSON.stringify(probe) === JSON.stringify(expected),
        evidence: [
          `invalid value: ${shown(1)}; valid value: ${shown(2)}`,
          `inherited member, invalid value: ${shown(3)}`,
          `unknown member: ${shown(4)}`,
          `unresolvable module: type ${shown(5)}, assignment ${shown(6)}`,
        ],
      };
    },
  },
];

const filter = process.argv[2];
const selected = scenarios.filter((scenario) => !filter || scenario.name.includes(filter));
const version = require('@angular/compiler-cli/package.json').version;
console.log(`@angular/compiler-cli ${version}\n`);

let limits = 0;
let reproduced = 0;
let crashed = 0;
for (const scenario of selected) {
  try {
    const result = await scenario.run();
    if (scenario.kind === 'limit') {
      limits++;
      reproduced += result.reproduced ? 1 : 0;
    }
    const label =
      scenario.kind === 'measurement'
        ? 'MEASUREMENT   '
        : result.reproduced
          ? 'LIMIT HOLDS   '
          : 'LIMIT CHANGED ';
    console.log(`${label} ${scenario.name}`);
    console.log(`  ${scenario.claim}`);
    for (const line of result.evidence) {
      console.log(`    ${line}`);
    }
  } catch (error) {
    crashed++;
    console.log(`ERROR          ${scenario.name}`);
    console.log(
      String(error.stack ?? error)
        .split('\n')
        .map((line) => `    ${line}`)
        .join('\n'),
    );
  }
  console.log();
}
if (existsSync(tmpDir) && crashed === 0) {
  rmSync(tmpDir, { recursive: true, force: true });
}
console.log(`${reproduced}/${limits} documented limits hold`);
process.exitCode = crashed === 0 && reproduced === limits ? 0 : 1;
