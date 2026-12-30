#!/usr/bin/env node
/**
 * Compiler regression scenarios for the Custom Elements Manifest integration.
 *
 * Each scenario writes a small project under `regression/.tmp/<name>` and compiles it with the
 * Angular compiler installed in this application, so the checks exercise the same local build as
 * the demo. Projects live inside this repository so `@angular/core` resolves from `node_modules`.
 *
 * Usage: node regression/run.mjs [scenario-name-filter]
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import {
  appDir,
  compile,
  component,
  createCachingHost,
  describeDiagnostic,
  errors,
  expectDiagnostic,
  expectNoErrors,
  format,
  manifest,
  ngc,
  require,
  templateDiagnostics,
  tmpDir,
  tsconfig,
  writeFiles,
  writeProject,
} from './lib.mjs';

/** Warning codes of the manifest loader. */
const CEM_WARNING = /^NG40(09|1[0-5])$/;

/**
 * Writes a project with a package that declares `<review-element>`: a manifest with `fields`, and
 * a declaration of its class `ReviewElement` with the members in `classBody`.
 */
function reviewElementProject(name, classBody, { fields = [], prelude = '', heritage } = {}) {
  const packageDir = 'node_modules/@regression/review-elements';
  return writeProject(name, {
    'tsconfig.json': tsconfig({ customElementsManifests: ['@regression/review-elements'] }),
    [`${packageDir}/package.json`]: {
      name: '@regression/review-elements',
      types: './element.d.ts',
      customElements: './custom-elements.json',
    },
    [`${packageDir}/element.d.ts`]:
      `${prelude}\n` +
      `export declare class ReviewElement extends ${heritage ?? 'HTMLElement'} { ${classBody} }`,
    [`${packageDir}/custom-elements.json`]: manifest('review-element', 'ReviewElement', fields),
    'test.ts': component('<review-element></review-element>'),
  });
}

/** Compiles the project in `dir` with `template` and returns the diagnostics. */
function diagnoseTemplate(dir, template) {
  writeFiles(dir, { 'test.ts': component(template) });
  return compile(path.join(dir, 'tsconfig.json')).diagnostics;
}

const scenarios = [
  {
    name: 'partial-declaration-requires-linker-22.4',
    finding: '#1',
    description:
      'Partial declarations carrying exact manifest property names require a linker that reads ' +
      'them; 22.3.x linkers would drop the names and remap `readonly` to `readOnly`.',
    run() {
      const dir = writeProject(this.name, {
        'tsconfig.json': tsconfig({
          compilationMode: 'partial',
          customElementsManifests: ['./custom-elements.json'],
        }),
        'custom-elements.json': manifest('exact-input', 'ExactInput', [
          { kind: 'field', name: 'readonly', type: { text: 'boolean' } },
        ]),
        'test.ts': component('<exact-input [readonly]="true"></exact-input>'),
      });
      const { diagnostics } = compile(path.join(dir, 'tsconfig.json'), { emit: true });
      expectNoErrors(diagnostics, 'partial compilation');
      const output = readFileSync(path.join(dir, 'out/test.js'), 'utf8');
      assert.match(output, /customElementPropertyNames: \{ "exact-input": \["readonly"\] \}/);
      const minVersion = /ɵɵngDeclareComponent\(\{ minVersion: "([^"]+)"/.exec(output)?.[1];
      assert.equal(minVersion, '22.4.0', 'partial component minVersion');
    },
  },
  {
    name: 'bare-json-entry-suggests-path',
    finding: '#4',
    description:
      'A bare `custom-elements.json` entry is a module specifier, like tsconfig `extends`. When ' +
      'the project file exists, NG4007 suggests the `./` form.',
    run() {
      const files = {
        'custom-elements.json': manifest('bare-element', 'BareElement', []),
        'test.ts': component('<bare-element></bare-element>'),
      };
      const bare = writeProject(this.name, {
        ...files,
        'tsconfig.json': tsconfig({ customElementsManifests: ['custom-elements.json'] }),
      });
      const { diagnostics } = compile(path.join(bare, 'tsconfig.json'));
      expectDiagnostic(diagnostics, 'NG4007', `', use './custom-elements.json'.`, 'bare entry');

      const relative = writeProject(`${this.name}-relative`, {
        ...files,
        'tsconfig.json': tsconfig({ customElementsManifests: ['./custom-elements.json'] }),
      });
      expectNoErrors(compile(path.join(relative, 'tsconfig.json')).diagnostics, './ entry');
    },
  },
  {
    name: 'inherited-relative-entry-names-project-directory',
    finding: '#5',
    description:
      'Relative entries inherited through `extends` resolve against the final project directory, ' +
      'as for every other angularCompilerOptions value. NG4007 names that directory.',
    run() {
      const dir = writeProject(this.name, {
        'tsconfig.base.json': tsconfig({ customElementsManifests: ['./custom-elements.json'] }),
        'custom-elements.json': manifest('shared-element', 'SharedElement', []),
        'projects/app/tsconfig.json': { extends: '../../tsconfig.base.json', include: ['*.ts'] },
        'projects/app/test.ts': component('<shared-element></shared-element>'),
      });
      const { diagnostics } = compile(path.join(dir, 'projects/app/tsconfig.json'));
      expectDiagnostic(
        diagnostics,
        'NG4007',
        `Relative entries resolve against the project directory '${path.join(dir, 'projects/app')}', ` +
          `including entries inherited through "extends".`,
        'inherited entry',
      );
    },
  },
  {
    name: 'element-class-without-htmlelement-heritage',
    finding: '#3',
    description:
      'A package class whose typings omit its HTMLElement heritage still types local references, ' +
      'and native DOM events on the element do not report missing `addEventListener`.',
    run() {
      const dir = writeProject(this.name, {
        'tsconfig.json': tsconfig({ customElementsManifests: ['@regression/plain-elements'] }),
        'node_modules/@regression/plain-elements/package.json': {
          name: '@regression/plain-elements',
          types: './element.d.ts',
          customElements: './custom-elements.json',
        },
        'node_modules/@regression/plain-elements/element.d.ts': `export declare class PlainButton {
          count: number;
        }`,
        'node_modules/@regression/plain-elements/custom-elements.json': manifest(
          'plain-button',
          'PlainButton',
          [{ kind: 'field', name: 'count', type: { text: 'number' } }],
        ),
        'test.ts': component(
          '<plain-button #button (click)="onClick($event)">{{ button.count.toFixed() }}</plain-button>',
          'onClick(event: MouseEvent) {}',
        ),
      });
      expectNoErrors(compile(path.join(dir, 'tsconfig.json')).diagnostics, 'native click');

      // Native event typing still applies to the same element.
      writeFiles(dir, {
        'test.ts': component(
          '<plain-button (click)="onKey($event)"></plain-button>',
          'onKey(event: KeyboardEvent) {}',
        ),
      });
      const { diagnostics } = compile(path.join(dir, 'tsconfig.json'));
      // The DOM library types `click` as MouseEvent or PointerEvent, depending on its version.
      expectDiagnostic(
        diagnostics,
        'TS2345',
        `is not assignable to parameter of type 'KeyboardEvent'`,
        'mistyped native click handler',
      );
    },
  },
  {
    name: 'rebuild-after-global-type-added',
    finding: '#2',
    description:
      'A manifest property typed with a `global:` reference is unchecked until the global exists. ' +
      'Adding it in a file the component does not import must recheck the component on rebuild.',
    run() {
      const dir = writeProject(this.name, {
        'tsconfig.json': tsconfig({ customElementsManifests: ['./custom-elements.json'] }),
        'custom-elements.json': manifest('late-element', 'LateElement', [
          {
            kind: 'field',
            name: 'config',
            type: {
              text: 'LateConfig',
              references: [{ name: 'LateConfig', package: 'global:', start: 0, end: 10 }],
            },
          },
        ]),
        'globals.ts': 'export {};\n',
        'test.ts': component('<late-element [config]="config"></late-element>', 'config = 1;'),
      });
      const tsconfigPath = path.join(dir, 'tsconfig.json');
      const first = compile(tsconfigPath);
      expectDiagnostic(first.diagnostics, 'NG4011', `'LateConfig'`, 'first build');
      assert.deepEqual(templateDiagnostics(first.diagnostics), [], 'first build template');

      writeFiles(dir, {
        'globals.ts': 'export {};\ndeclare global {\n  interface LateConfig { mode: string; }\n}\n',
      });
      const expected = `Type 'number' is not assignable to type 'LateConfig'.`;
      // Control: a fresh build of the changed project reports the error.
      const fresh = compile(tsconfigPath);
      expectDiagnostic(templateDiagnostics(fresh.diagnostics), 'TS2322', expected, 'fresh build');
      const second = compile(tsconfigPath, { previous: first });
      expectDiagnostic(
        templateDiagnostics(second.diagnostics),
        'TS2322',
        expected,
        'incremental rebuild',
      );
    },
  },
  {
    name: 'rebuild-after-package-declaration-fixed',
    finding: '#2',
    description:
      'A type reference into package declarations outside the application program is unusable ' +
      'until the package exports it. Fixing the package must recheck unchanged templates.',
    run() {
      const packageDir = 'node_modules/@regression/typed-elements';
      const dir = writeProject(this.name, {
        'tsconfig.json': tsconfig({ customElementsManifests: ['@regression/typed-elements'] }),
        [`${packageDir}/package.json`]: {
          name: '@regression/typed-elements',
          types: './element.d.ts',
          customElements: './custom-elements.json',
        },
        [`${packageDir}/element.d.ts`]:
          'export declare class TypedElement extends HTMLElement {}\n',
        [`${packageDir}/custom-elements.json`]: manifest('typed-element', 'TypedElement', [
          {
            kind: 'field',
            name: 'mode',
            type: { text: 'Mode', references: [{ name: 'Mode', module: 'element.js' }] },
          },
        ]),
        'test.ts': component(`<typed-element [mode]="'c'"></typed-element>`),
      });
      const tsconfigPath = path.join(dir, 'tsconfig.json');
      const first = compile(tsconfigPath);
      expectDiagnostic(first.diagnostics, 'NG4011', `'Mode'`, 'first build');
      assert.deepEqual(templateDiagnostics(first.diagnostics), [], 'first build template');

      writeFiles(dir, {
        [`${packageDir}/element.d.ts`]:
          "export type Mode = 'a' | 'b';\nexport declare class TypedElement extends HTMLElement {}\n",
      });
      const expected = `Type '"c"' is not assignable to type 'Mode'.`;
      // Control: a fresh build of the changed project reports the error.
      const fresh = compile(tsconfigPath);
      expectDiagnostic(templateDiagnostics(fresh.diagnostics), 'TS2322', expected, 'fresh build');
      const second = compile(tsconfigPath, { previous: first });
      expectDiagnostic(
        templateDiagnostics(second.diagnostics),
        'TS2322',
        expected,
        'incremental rebuild',
      );
    },
  },
  {
    name: 'unclaimed-event-names-accept-manifest-events',
    finding: 'new',
    description:
      'With `strictUnclaimedEventNames`, events that a manifest declares are not reported as ' +
      'unclaimed, on the element or on an ancestor with a directive. Other names still are.',
    run() {
      const declaredManifest = manifest('count-box', 'CountBox', []);
      declaredManifest.modules[0].declarations[0].events = [
        {
          name: 'countChange',
          type: { text: 'Event', references: [{ name: 'Event', package: 'global:' }] },
        },
      ];
      const testComponent = (template) => `
        import {Component, Directive} from '@angular/core';

        @Directive({selector: '[some-dir]'})
        export class SomeDir {}

        @Component({selector: 'app-test', template: \`${template}\`, imports: [SomeDir]})
        export class TestComponent {
          handle(event: Event) {}
        }
      `;
      const dir = writeProject(this.name, {
        'tsconfig.json': tsconfig({
          customElementsManifests: ['./custom-elements.json'],
          strictUnclaimedEventNames: true,
        }),
        'custom-elements.json': declaredManifest,
        'test.ts': testComponent(
          '<count-box some-dir (countChange)="handle($event)"></count-box>' +
            '<div some-dir (countChange)="handle($event)"><count-box></count-box></div>',
        ),
      });
      expectNoErrors(compile(path.join(dir, 'tsconfig.json')).diagnostics, 'declared event');

      writeFiles(dir, {
        'test.ts': testComponent('<count-box some-dir (countChnage)="handle($event)"></count-box>'),
      });
      expectDiagnostic(
        compile(path.join(dir, 'tsconfig.json')).diagnostics,
        'NG8030',
        `Event 'countChnage' is not emitted`,
        'misspelled event',
      );
    },
  },
  {
    name: 'value-check-follows-property-name-mapping',
    finding: 'R1',
    description:
      'A manifest that declares only the camelCase property `readOnly` types `[readonly]` too, ' +
      'because Angular maps that binding to `readOnly`.',
    run() {
      const dir = writeProject(this.name, {
        'tsconfig.json': tsconfig({ customElementsManifests: ['./custom-elements.json'] }),
        'custom-elements.json': manifest('text-field', 'TextField', [
          { kind: 'field', name: 'readOnly', type: { text: 'boolean' } },
        ]),
        'test.ts': component(`<text-field [readonly]="'yes'" [readOnly]="true"></text-field>`),
      });
      const { diagnostics } = compile(path.join(dir, 'tsconfig.json'));
      assert.equal(errors(diagnostics).length, 1, `one error\n${format(diagnostics)}`);
      expectDiagnostic(
        diagnostics,
        'TS2322',
        `Type 'string' is not assignable to type 'boolean'`,
        '[readonly] with a string',
      );
    },
  },
  {
    name: 'schema-allows-undeclared-properties-on-manifest-tags',
    finding: 'R2',
    description:
      'CUSTOM_ELEMENTS_SCHEMA allows properties that a manifest omits, such as inherited ones, ' +
      'and bindings to declared properties are still type-checked.',
    run() {
      const files = (decorator, imports) => ({
        'tsconfig.json': tsconfig({ customElementsManifests: ['./custom-elements.json'] }),
        'custom-elements.json': manifest('partial-button', 'PartialButton', [
          { kind: 'field', name: 'pending', type: { text: 'boolean' } },
        ]),
        'test.ts': `
          import {Component${imports}} from '@angular/core';

          @Component({
            selector: 'app-test',
            template: '<partial-button [inherited]="1" [pending]="1"></partial-button>'${decorator}
          })
          export class TestComponent {}
        `,
      });

      const closed = writeProject(`${this.name}-closed`, files('', ''));
      const withoutSchema = compile(path.join(closed, 'tsconfig.json')).diagnostics;
      expectDiagnostic(withoutSchema, 'NG8002', `Can't bind to 'inherited'`, 'without the schema');
      expectDiagnostic(
        withoutSchema,
        'NG8002',
        `add 'CUSTOM_ELEMENTS_SCHEMA' to the '@Component.schemas'`,
        'hint in the error',
      );

      const open = writeProject(
        `${this.name}-open`,
        files(', schemas: [CUSTOM_ELEMENTS_SCHEMA]', ', CUSTOM_ELEMENTS_SCHEMA'),
      );
      const withSchema = compile(path.join(open, 'tsconfig.json')).diagnostics;
      assert.deepEqual(
        errors(withSchema).map((d) => d.code),
        ['TS2322'],
        `only the value error remains\n${format(withSchema)}`,
      );
    },
  },
  {
    name: 'element-class-adds-members-and-types',
    finding: 'R3',
    description:
      'When a package publishes declarations for an element class, its public writable ' +
      'properties are known even if the manifest omits them, and they type properties and ' +
      'linked attributes whose manifest type is unusable.',
    run() {
      const packageDir = 'node_modules/@regression/class-elements';
      const dir = writeProject(this.name, {
        'tsconfig.json': tsconfig({ customElementsManifests: ['@regression/class-elements'] }),
        [`${packageDir}/package.json`]: {
          name: '@regression/class-elements',
          types: './element.d.ts',
          customElements: './custom-elements.json',
        },
        [`${packageDir}/element.d.ts`]: `
          export type Variant = 'primary' | 'secondary';
          declare class ButtonBase extends HTMLElement {
            disabled: boolean;
            readonly form: object;
            focusFirst(): void;
          }
          export declare class ClassButton extends ButtonBase {
            label: string;
            variant: Variant;
            size: 'small' | 'large';
          }`,
        // The manifest omits the inherited \`disabled\`, gives \`variant\` a name without a
        // reference, and gives \`size\` no type.
        [`${packageDir}/custom-elements.json`]: {
          schemaVersion: '2.1.0',
          modules: [
            {
              kind: 'javascript-module',
              path: 'element.js',
              declarations: [
                {
                  kind: 'class',
                  name: 'ClassButton',
                  customElement: true,
                  tagName: 'class-button',
                  members: [
                    { kind: 'field', name: 'label', type: { text: 'string' } },
                    {
                      kind: 'field',
                      name: 'variant',
                      attribute: 'variant',
                      type: { text: 'Variant' },
                    },
                    { kind: 'field', name: 'size' },
                  ],
                  attributes: [{ name: 'variant', fieldName: 'variant' }],
                },
              ],
              exports: [
                { kind: 'js', name: 'ClassButton', declaration: { name: 'ClassButton' } },
                {
                  kind: 'custom-element-definition',
                  name: 'class-button',
                  declaration: { name: 'ClassButton' },
                },
              ],
            },
          ],
        },
        'test.ts': component(
          '<class-button [disabled]="true" [variant]="\'primary\'" [size]="size" ' +
            'variant="secondary" label="Go"></class-button>',
          `size: 'small' | 'large' = 'small';`,
        ),
      });
      const tsconfigPath = path.join(dir, 'tsconfig.json');
      const valid = compile(tsconfigPath).diagnostics;
      assert.deepEqual(valid, [], `valid bindings and no manifest warnings\n${format(valid)}`);

      const rejected = (template, code, text) => {
        writeFiles(dir, { 'test.ts': component(template) });
        expectDiagnostic(compile(tsconfigPath).diagnostics, code, text, template);
      };
      rejected(`<class-button [disabled]="'yes'"></class-button>`, 'TS2322', `type 'boolean'`);
      rejected(`<class-button [variant]="'bogus'"></class-button>`, 'TS2322', `'"bogus"'`);
      rejected(`<class-button variant="bogus"></class-button>`, 'TS2322', `'"bogus"'`);
      rejected(`<class-button [size]="'huge'"></class-button>`, 'TS2322', `'"huge"'`);
      // Read-only members, methods, and unknown names are still not bindable.
      rejected(`<class-button [form]="{}"></class-button>`, 'NG8002', `Can't bind to 'form'`);
      rejected(`<class-button [focusFirst]="1"></class-button>`, 'NG8002', `'focusFirst'`);
      rejected(`<class-button [labl]="'Go'"></class-button>`, 'NG8002', `Can't bind to 'labl'`);
    },
  },
  {
    name: 'spectrum-button-inherits-members-from-its-class',
    finding: 'R3',
    description:
      'The published Spectrum button manifest omits the members that `sp-button` inherits and ' +
      'names `ButtonVariants` without a reference. The published `Button` class supplies both.',
    run() {
      const inherited = ['disabled', 'href', 'target', 'download', 'rel', 'size', 'label'];
      const dir = writeProject(this.name, {
        'tsconfig.json': tsconfig({
          customElementsManifests: ['@spectrum-web-components/button'],
        }),
        'test.ts': component(
          '<sp-button ' + inherited.map((name) => `[${name}]="value"`).join(' ') + '></sp-button>',
          'value: any;',
        ),
      });
      const tsconfigPath = path.join(dir, 'tsconfig.json');
      expectNoErrors(compile(tsconfigPath).diagnostics, 'inherited members');

      writeFiles(dir, {
        'test.ts': component(`<sp-button [variant]="'bogus'" [disabled]="'yes'"></sp-button>`),
      });
      const { diagnostics } = compile(tsconfigPath);
      expectDiagnostic(diagnostics, 'TS2322', `type 'ButtonVariants'`, 'invalid variant');
      expectDiagnostic(diagnostics, 'TS2322', `type 'boolean'`, 'invalid inherited member');
    },
  },
  {
    name: 'standard-library-types-need-no-reference',
    finding: 'R4',
    description:
      'Types of the TypeScript standard library, such as `CustomEvent`, need no ' +
      '`type.references` entry, and a reference without offsets covers its name inside a ' +
      'larger type. Names that are neither stay unusable.',
    run() {
      const packageDir = 'node_modules/@regression/event-elements';
      const event = (name, text, references) => ({
        name,
        type: { text, ...(references === undefined ? {} : { references }) },
      });
      const dir = writeProject(this.name, {
        'tsconfig.json': tsconfig({
          customElementsManifests: ['@regression/event-elements'],
          customElementsManifestsDiagnostics: 'verbose',
        }),
        [`${packageDir}/package.json`]: {
          name: '@regression/event-elements',
          types: './element.d.ts',
          customElements: './custom-elements.json',
        },
        [`${packageDir}/element.d.ts`]: `
          export interface PickDetail { item: string; }
          export declare class EventElement extends HTMLElement {}`,
        [`${packageDir}/custom-elements.json`]: {
          schemaVersion: '2.1.0',
          modules: [
            {
              kind: 'javascript-module',
              path: 'element.js',
              declarations: [
                {
                  kind: 'class',
                  name: 'EventElement',
                  customElement: true,
                  tagName: 'event-element',
                  events: [
                    event('opened', 'CustomEvent<{at: Date}>'),
                    event('picked', 'CustomEvent<PickDetail>', [
                      { name: 'PickDetail', module: 'element.js' },
                    ]),
                    event('closed', 'CustomEvent<CloseDetail>'),
                  ],
                },
              ],
              exports: [
                { kind: 'js', name: 'EventElement', declaration: { name: 'EventElement' } },
                {
                  kind: 'custom-element-definition',
                  name: 'event-element',
                  declaration: { name: 'EventElement' },
                },
              ],
            },
          ],
        },
        'test.ts': component(
          '<event-element (opened)="at = $event.detail.at" (picked)="item = $event.detail.item" ' +
            '(closed)="onClosed($event)"></event-element>',
          'at = new Date(0); item = ""; onClosed(event: Event) {}',
        ),
      });
      const tsconfigPath = path.join(dir, 'tsconfig.json');
      const { diagnostics } = compile(tsconfigPath);
      expectNoErrors(diagnostics, 'typed event payloads');
      // `CloseDetail` has no reference and is not a standard library type.
      const warnings = diagnostics.filter((d) => d.category === 'Warning');
      assert.equal(warnings.length, 1, `one warning\n${format(diagnostics)}`);
      expectDiagnostic(
        warnings,
        'NG4013',
        `'CloseDetail' has no "type.references" entry and is not a type of TypeScript's ` +
          `standard library. $event has the native DOM event type.`,
        'unusable event type',
      );

      writeFiles(dir, {
        'test.ts': component(
          '<event-element (picked)="count = $event.detail.item"></event-element>',
          'count = 0;',
        ),
      });
      expectDiagnostic(
        compile(tsconfigPath).diagnostics,
        'TS2322',
        `Type 'string' is not assignable to type 'number'`,
        'mistyped event payload',
      );
    },
  },
  {
    name: 'ui5-events-are-typed',
    finding: 'R4',
    description:
      'UI5 declares events as `CustomEvent<Detail>` with a reference that has no offsets. ' +
      '`$event` has that type instead of the native `Event`.',
    run() {
      const dir = writeProject(this.name, {
        'tsconfig.json': tsconfig({ customElementsManifests: ['@ui5/webcomponents'] }),
        'test.ts': component(
          '<ui5-list (selection-change)="selected = $event.detail.selectedItems.length"></ui5-list>',
          'selected = 0;',
        ),
      });
      const tsconfigPath = path.join(dir, 'tsconfig.json');
      expectNoErrors(compile(tsconfigPath).diagnostics, 'typed UI5 event');

      writeFiles(dir, {
        'test.ts': component(
          '<ui5-list (selection-change)="selected = $event.detail.selectedItems"></ui5-list>',
          'selected = 0;',
        ),
      });
      expectDiagnostic(
        compile(tsconfigPath).diagnostics,
        'TS2322',
        `is not assignable to type 'number'`,
        'mistyped UI5 event payload',
      );
    },
  },
  {
    name: 'rebuild-reuses-manifest-load',
    finding: 'R5',
    description:
      'An incremental rebuild with unchanged files reuses the manifest load result of the ' +
      'previous compiler instead of loading and validating every manifest again.',
    run() {
      const config = ngc.readConfiguration(path.join(appDir, 'tsconfig.app.json'));
      const { customElementsManifests: _removed, ...withoutManifests } = config.options;
      const host = createCachingHost(config.options);
      const construct = (options, previous) => {
        const start = performance.now();
        const program = new ngc.NgtscProgram(config.rootNames, options, host, previous);
        return { program, ms: performance.now() - start };
      };
      const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
      // Fill the host's source file cache so that later constructions differ only by manifests.
      let previousWith = construct(config.options).program;
      let previousWithout = construct(withoutManifests).program;
      const fresh = { with: [], without: [] };
      const rebuild = { with: [], without: [] };
      for (let i = 0; i < 5; i++) {
        fresh.with.push(construct(config.options).ms);
        fresh.without.push(construct(withoutManifests).ms);
        const nextWith = construct(config.options, previousWith);
        rebuild.with.push(nextWith.ms);
        previousWith = nextWith.program;
        const nextWithout = construct(withoutManifests, previousWithout);
        rebuild.without.push(nextWithout.ms);
        previousWithout = nextWithout.program;
      }
      const freshCost = median(fresh.with) - median(fresh.without);
      const rebuildCost = median(rebuild.with) - median(rebuild.without);
      assert.ok(
        rebuildCost < freshCost / 4,
        `rebuild adds ${rebuildCost.toFixed(0)} ms, fresh build adds ${freshCost.toFixed(0)} ms`,
      );
      return `manifests add ${freshCost.toFixed(0)} ms to a fresh build and ${rebuildCost.toFixed(0)} ms to a rebuild`;
    },
  },
  {
    name: 'dependency-manifest-warnings-are-summarized',
    finding: 'R6',
    description:
      'By default each manifest in node_modules reports at most one warning, with the number of ' +
      'problems of each kind. Verbose mode lists every problem.',
    run() {
      const isManifestWarning = (d) => d.category === 'Warning' && CEM_WARNING.test(d.code);
      const summary = compile(path.join(appDir, 'tsconfig.app.json')).diagnostics.filter(
        isManifestWarning,
      );
      const perManifest = new Map();
      for (const warning of summary) {
        const manifestPath = /\('([^']+)'\)|Manifest '([^']+)'/.exec(warning.message);
        const key = manifestPath?.[1] ?? manifestPath?.[2] ?? warning.message;
        perManifest.set(key, [...(perManifest.get(key) ?? []), warning]);
      }
      for (const [manifestPath, warnings] of perManifest) {
        if (manifestPath.includes('node_modules')) {
          assert.equal(warnings.length, 1, `one warning for ${manifestPath}\n${format(warnings)}`);
        }
      }
      assert.ok(
        summary.some((d) => d.code === 'NG4015'),
        `a dependency summary\n${format(summary)}`,
      );

      const dir = writeProject(this.name, {
        'tsconfig.json': {
          extends: path.join(appDir, 'tsconfig.app.json'),
          angularCompilerOptions: { customElementsManifestsDiagnostics: 'verbose' },
          files: [path.join(appDir, 'src/main.ts')],
          include: [],
        },
      });
      const config = ngc.readConfiguration(path.join(dir, 'tsconfig.json'));
      const entries = ngc.readConfiguration(path.join(appDir, 'tsconfig.app.json')).options
        .customElementsManifests;
      const program = new ngc.NgtscProgram(
        config.rootNames,
        {
          ...config.options,
          basePath: appDir,
          customElementsManifests: entries.map((entry) =>
            entry.startsWith('.') ? path.resolve(appDir, entry) : entry,
          ),
        },
        createCachingHost(config.options),
      );
      const verbose = program.getNgOptionDiagnostics().map(describeDiagnostic);
      assert.ok(
        verbose.length > summary.length && verbose.every((d) => d.code !== 'NG4015'),
        `verbose lists ${verbose.length} problems, summary ${summary.length}`,
      );
      return `${summary.length} warnings by default, ${verbose.length} in verbose mode`;
    },
  },
  {
    name: 'class-member-checks-apply-the-setter-type',
    finding: 'R7',
    description:
      'A binding to a property that the element class types is checked as an assignment to ' +
      'the property. An accessor whose setter and getter have different types accepts what ' +
      'its setter accepts.',
    run() {
      const dir = reviewElementProject(
        this.name,
        `get narrow(): string | number;
         set narrow(value: string);
         get wide(): string;
         set wide(value: string | number);`,
      );
      const valid = diagnoseTemplate(
        dir,
        `<review-element [narrow]="'a'" [wide]="1"></review-element>`,
      );
      assert.deepEqual(valid, [], `values that each setter accepts\n${format(valid)}`);
      // The getter returns numbers, but the setter doesn't accept them.
      expectDiagnostic(
        diagnoseTemplate(dir, `<review-element [narrow]="1"></review-element>`),
        'TS2322',
        `Type 'number' is not assignable to type 'string'`,
        'setter narrower than getter',
      );
      expectDiagnostic(
        diagnoseTemplate(dir, `<review-element [wide]="true"></review-element>`),
        'TS2322',
        `Type 'boolean' is not assignable to type 'string | number'`,
        'setter wider than getter',
      );
    },
  },
  {
    name: 'class-redeclared-dom-properties-are-known',
    finding: 'R8',
    description:
      'A property of HTMLElement that the element class declares again is a property of the ' +
      'element: its narrower type is checked, and it is known even when the DOM schema of ' +
      'Angular lacks it, as for `role`.',
    run() {
      const dir = reviewElementProject(
        this.name,
        `dir: 'ltr' | 'rtl';
         role: 'button' | 'link' | null;`,
      );
      // \`title\` is only inherited, so the DOM schema still covers it.
      const valid = diagnoseTemplate(
        dir,
        `<review-element [dir]="'rtl'" [role]="'link'" [title]="'t'"></review-element>`,
      );
      assert.deepEqual(valid, [], `redeclared and inherited properties\n${format(valid)}`);
      expectDiagnostic(
        diagnoseTemplate(dir, `<review-element [dir]="'up'"></review-element>`),
        'TS2322',
        `'"up"'`,
        'narrowed dir',
      );
      expectDiagnostic(
        diagnoseTemplate(dir, `<review-element [role]="'tab'"></review-element>`),
        'TS2322',
        `'"tab"'`,
        'role',
      );
      // Without the declaration in the class, the DOM schema decides, and it has no \`role\`.
      const inherited = reviewElementProject(`${this.name}-inherited`, `dir: 'ltr' | 'rtl';`);
      expectDiagnostic(
        diagnoseTemplate(inherited, `<review-element [role]="'link'"></review-element>`),
        'NG8002',
        `Can't bind to 'role'`,
        'inherited role',
      );
    },
  },
  {
    name: 'unresolved-class-member-type-keeps-the-manifest-warning',
    finding: 'R9',
    description:
      'When TypeScript cannot resolve the type of a class member, the class does not replace ' +
      'the unusable manifest type: the binding stays unchecked and the warning about the ' +
      'manifest type is still reported.',
    run() {
      const fields = [{ kind: 'field', name: 'placement', type: { text: 'Placement' } }];
      const template = `<review-element [placement]="123"></review-element>`;
      const broken = diagnoseTemplate(
        reviewElementProject(`${this.name}-broken`, 'placement: Placement;', {
          fields,
          prelude: `import type {Placement} from '@regression/not-installed';`,
        }),
        template,
      );
      expectNoErrors(broken, 'the binding is not checked');
      expectDiagnostic(
        broken,
        'NG4013',
        `the type "Placement" of the property 'placement' on 'review-element' cannot be used`,
        'unresolved class member type',
      );
      // With a type that resolves, the class replaces the manifest type and nothing is reported.
      const resolved = diagnoseTemplate(
        reviewElementProject(`${this.name}-resolved`, 'placement: Placement;', {
          fields,
          prelude: `type Placement = 'top' | 'bottom';`,
        }),
        template,
      );
      assert.deepEqual(
        resolved.map((d) => d.code),
        ['TS2322'],
        `the class types the property\n${format(resolved)}`,
      );
    },
  },
  {
    name: 'rebuild-notices-an-installed-class-dependency',
    finding: 'R10',
    description:
      'An incremental build reloads the manifests when a package that an element class ' +
      'imports is installed. TypeScript looks up no file of a missing package directory, so ' +
      'the directory itself is a dependency of the cached result.',
    run() {
      const dir = reviewElementProject(this.name, '', {
        prelude: `import {Base} from '@regression/late-base';`,
        heritage: 'Base',
      });
      const tsconfigPath = path.join(dir, 'tsconfig.json');
      writeFiles(dir, {
        'test.ts': component(`<review-element [inherited]="'a'"></review-element>`),
      });
      // Compilers hand one cache object on to the next, so read its entry after each build.
      const cached = (result) => result.program.compiler.customElementsManifestCache.entry;
      const before = compile(tsconfigPath);
      const entryBefore = cached(before);
      expectDiagnostic(before.diagnostics, 'NG8002', `Can't bind to 'inherited'`, 'not installed');

      writeFiles(dir, {
        'node_modules/@regression/late-base/package.json': {
          name: '@regression/late-base',
          types: './index.d.ts',
        },
        'node_modules/@regression/late-base/index.d.ts':
          'export declare class Base extends HTMLElement { inherited: string; }',
      });
      const after = compile(tsconfigPath, { previous: before });
      assert.deepEqual(
        after.diagnostics,
        [],
        `incremental build after the install\n${format(after.diagnostics)}`,
      );
      // The install replaced the cached result. Without a change, the next build reuses it.
      const entryAfter = cached(after);
      assert.notEqual(entryAfter, entryBefore, 'the install reloads the manifests');
      const unchanged = compile(tsconfigPath, { previous: after });
      assert.equal(cached(unchanged), entryAfter, 'an unchanged rebuild reuses the result');
    },
  },
  {
    name: 'global-types-survive-local-declarations',
    finding: 'R11',
    description:
      'A standard library type that a manifest names stays that type when the component file ' +
      'declares a type with the same name. Angular writes the type-check block of a class ' +
      'that is not exported into the component file, where the local declaration is in scope.',
    run() {
      const declaration = manifest('shadow-element', 'ShadowElement', [
        { kind: 'field', name: 'when', type: { text: 'Date' } },
      ]);
      declaration.modules[0].declarations[0].events = [
        { name: 'pick', type: { text: 'CustomEvent<string>' } },
      ];
      const source = (template) => `
        import {Component} from '@angular/core';
        type Date = {local: true};
        type CustomEvent<T> = {local: T};
        @Component({selector: 'app-test', template: \`${template}\`})
        class TestComponent {
          now = new globalThis.Date();
          text = '';
          onPick(event: globalThis.CustomEvent<string>) {}
        }
        export const used = TestComponent;
      `;
      const dir = writeProject(this.name, {
        'tsconfig.json': tsconfig({ customElementsManifests: ['./custom-elements.json'] }),
        'custom-elements.json': declaration,
        'test.ts': source('<shadow-element [when]="now" (pick)="onPick($event)"></shadow-element>'),
      });
      const tsconfigPath = path.join(dir, 'tsconfig.json');
      const valid = compile(tsconfigPath).diagnostics;
      assert.deepEqual(valid, [], `values of the standard types\n${format(valid)}`);
      // The check is still against the standard \`Date\`.
      writeFiles(dir, { 'test.ts': source('<shadow-element [when]="text"></shadow-element>') });
      expectDiagnostic(
        compile(tsconfigPath).diagnostics,
        'TS2322',
        `Type 'string' is not assignable to type 'Date'`,
        'wrong value',
      );
    },
  },
  {
    name: 'import-type-naming-a-missing-export-keeps-the-manifest-warning',
    finding: 'R12',
    description:
      'A class member typed `import("./types").Name` replaces an unusable manifest type only ' +
      'when the module exports `Name`. TypeScript treats a missing export as `any`, so the ' +
      'binding stays unchecked and the warning about the manifest type is still reported.',
    run() {
      const fields = [{ kind: 'field', name: 'placement', type: { text: 'Placement' } }];
      const template = `<review-element [placement]="123"></review-element>`;
      const types = {
        'node_modules/@regression/review-elements/types.d.ts': `export type Real = 'top' | 'bottom';\nexport declare const real: 'top';`,
      };
      const diagnose = (name, memberType) => {
        const dir = reviewElementProject(`${this.name}-${name}`, `placement: ${memberType};`, {
          fields,
        });
        writeFiles(dir, types);
        return diagnoseTemplate(dir, template);
      };
      for (const [name, memberType] of [
        ['type', `import("./types").Missing`],
        ['typeof', `typeof import("./types").missing`],
      ]) {
        const broken = diagnose(name, memberType);
        expectNoErrors(broken, `${memberType}: the binding is not checked`);
        expectDiagnostic(
          broken,
          'NG4013',
          `the type "Placement" of the property 'placement' on 'review-element' cannot be used`,
          memberType,
        );
      }
      // Names that the module exports type the property, and nothing else is reported.
      for (const [name, memberType] of [
        ['real-type', `import("./types").Real`],
        ['real-typeof', `typeof import("./types").real`],
      ]) {
        const resolved = diagnose(name, memberType);
        assert.deepEqual(
          resolved.map((d) => d.code),
          ['TS2322'],
          `${memberType}: the class types the property\n${format(resolved)}`,
        );
      }
    },
  },
  {
    name: 'unresolved-type-argument-keeps-the-manifest-warning',
    finding: 'R13',
    description:
      'A member that a generic base class types with a type parameter replaces an unusable ' +
      'manifest type only when the element class passes a type that resolves.',
    run() {
      const fields = [{ kind: 'field', name: 'placement', type: { text: 'Placement' } }];
      const template = `<review-element [placement]="123"></review-element>`;
      const base = `declare class Base<T> extends HTMLElement { placement: T; label: string; }`;
      const broken = diagnoseTemplate(
        reviewElementProject(`${this.name}-broken`, '', {
          fields,
          prelude: `import type {Missing} from '@regression/not-installed';\n${base}`,
          heritage: 'Base<Missing>',
        }),
        template,
      );
      expectNoErrors(broken, 'the binding is not checked');
      expectDiagnostic(
        broken,
        'NG4013',
        `the type "Placement" of the property 'placement' on 'review-element' cannot be used`,
        'unresolved type argument',
      );
      // Members that don't use the type parameter are still checked against the class.
      const resolvedDir = reviewElementProject(`${this.name}-resolved`, '', {
        fields,
        prelude: base,
        heritage: `Base<'top' | 'bottom'>`,
      });
      assert.deepEqual(
        diagnoseTemplate(resolvedDir, template).map((d) => d.code),
        ['TS2322'],
        'a resolved type argument types the property',
      );
      const brokenDir = path.join(tmpDir, `${this.name}-broken`);
      expectDiagnostic(
        diagnoseTemplate(brokenDir, `<review-element [label]="123"></review-element>`),
        'TS2322',
        `Type 'number' is not assignable to type 'string'`,
        'member without the type parameter',
      );
    },
  },
  {
    name: 'any-typed-class-member-keeps-the-manifest-warning',
    finding: 'R14',
    description:
      'A class member whose type is `any`, written or implied by a missing annotation, does ' +
      'not replace an unusable manifest type, because an assignment to `any` checks nothing.',
    run() {
      const fields = [{ kind: 'field', name: 'placement', type: { text: 'Placement' } }];
      for (const [name, member] of [
        ['explicit', 'placement: any;'],
        ['implicit', 'placement;'],
      ]) {
        const diagnostics = diagnoseTemplate(
          reviewElementProject(`${this.name}-${name}`, member, { fields }),
          `<review-element [placement]="123"></review-element>`,
        );
        expectNoErrors(diagnostics, `${member} the binding is not checked`);
        expectDiagnostic(
          diagnostics,
          'NG4013',
          `the type "Placement" of the property 'placement' on 'review-element' cannot be used`,
          member,
        );
      }
    },
  },
  {
    name: 'generic-accessor-checks-static-attribute-values',
    finding: 'R15',
    description:
      'A static attribute value is checked against the values of the property that the ' +
      'attribute sets, also when the property is an accessor of a generic base class and its ' +
      'type is a type parameter.',
    run() {
      const fields = [{ kind: 'field', name: 'size', type: { text: 'Size' } }];
      const dir = reviewElementProject(this.name, '', {
        fields,
        prelude: 'declare class Base<T> extends HTMLElement { get size(): T; set size(value: T); }',
        heritage: `Base<'small' | 'large'>`,
      });
      const declaration = manifest('review-element', 'ReviewElement', fields);
      declaration.modules[0].declarations[0].attributes = [{ name: 'size', fieldName: 'size' }];
      writeFiles(dir, {
        'node_modules/@regression/review-elements/custom-elements.json': declaration,
      });
      const valid = diagnoseTemplate(dir, `<review-element size="large"></review-element>`);
      assert.deepEqual(valid, [], `a value of the type argument\n${format(valid)}`);
      expectDiagnostic(
        diagnoseTemplate(dir, `<review-element size="huge"></review-element>`),
        'TS2322',
        `Type '"huge"' is not assignable to type '"small" | "large"'`,
        'static attribute',
      );
    },
  },
  {
    name: 'local-htmlelement-does-not-replace-the-global',
    finding: 'R16',
    description:
      'A local reference to an element whose class omits its `HTMLElement` heritage is typed ' +
      'as the class combined with the global `HTMLElement`, also when the component file ' +
      'declares its own `HTMLElement`.',
    run() {
      const packageDir = 'node_modules/@regression/plain-elements';
      const source = (local) => `
        import {Component} from '@angular/core';
        ${local}
        @Component({
          selector: 'app-test',
          template: \`<plain-element #el [count]="1" (click)="use(el)"></plain-element>\`,
        })
        class TestComponent {
          use(element: globalThis.HTMLElement) {}
        }
        export const used = TestComponent;
      `;
      const dir = writeProject(this.name, {
        'tsconfig.json': tsconfig({ customElementsManifests: ['@regression/plain-elements'] }),
        [`${packageDir}/package.json`]: {
          name: '@regression/plain-elements',
          types: './element.d.ts',
          customElements: './custom-elements.json',
        },
        [`${packageDir}/element.d.ts`]: 'export declare class PlainElement { count: number; }',
        [`${packageDir}/custom-elements.json`]: manifest('plain-element', 'PlainElement', [
          { kind: 'field', name: 'count', type: { text: 'number' } },
        ]),
        'test.ts': source(''),
      });
      const tsconfigPath = path.join(dir, 'tsconfig.json');
      for (const local of [
        '',
        'type HTMLElement = {local: true};',
        'class HTMLElement { local = true; }',
      ]) {
        writeFiles(dir, { 'test.ts': source(local) });
        const diagnostics = compile(tsconfigPath).diagnostics;
        assert.deepEqual(diagnostics, [], `${local || 'no local type'}\n${format(diagnostics)}`);
      }
    },
  },
  {
    name: 'demo-app-diagnostics-baseline',
    finding: '#10',
    description:
      'All manifests are validated in one type-checking program. The demo keeps its documented ' +
      'baseline: 10 summarized CEM warnings and no errors.',
    run() {
      const start = performance.now();
      const { diagnostics } = compile(path.join(appDir, 'tsconfig.app.json'));
      const elapsed = performance.now() - start;
      expectNoErrors(diagnostics, 'demo app');
      const cemWarnings = diagnostics.filter(
        (d) => d.category === 'Warning' && CEM_WARNING.test(d.code),
      );
      assert.equal(cemWarnings.length, 10, `CEM warnings\n${format(cemWarnings)}`);
      return `${elapsed.toFixed(0)} ms to diagnose`;
    },
  },
];

const filter = process.argv[2];
const selected = scenarios.filter((scenario) => !filter || scenario.name.includes(filter));
const version = require('@angular/compiler-cli/package.json').version;
console.log(`@angular/compiler-cli ${version}\n`);

let failures = 0;
for (const scenario of selected) {
  try {
    const note = await scenario.run();
    console.log(`PASS ${scenario.finding} ${scenario.name}${note ? ` (${note})` : ''}`);
  } catch (error) {
    failures++;
    console.log(`FAIL ${scenario.finding} ${scenario.name}`);
    console.log(`  ${scenario.description}`);
    console.log(
      String(error instanceof assert.AssertionError ? error.message : error.stack)
        .split('\n')
        .map((line) => `    ${line}`)
        .join('\n'),
    );
  }
}
if (existsSync(tmpDir) && failures === 0) {
  rmSync(tmpDir, { recursive: true, force: true });
}
console.log(`\n${selected.length - failures}/${selected.length} scenarios passed`);
process.exitCode = failures === 0 ? 0 : 1;
