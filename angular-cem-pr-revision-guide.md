# Revision of angular/angular#69957: changes and how to check them

This guide lists what changed in the Angular checkout after the 2026-11-10 design review of
[angular/angular#69957](https://github.com/angular/angular/pull/69957), and how to check each change
in this application before the pull request is updated.

Verified on 2026-11-14 with `@angular/compiler-cli` `22.4.0-next.0+sha-11ca294`, built from
`../angular`. This includes the
[fixes after the review of the revision](#fixes-after-the-review-of-the-revision), the
[rebase onto main](#rebase-onto-main), the
[fixes after the second review pass](#fixes-after-the-second-review-pass), and
[faster manifest loading](#faster-manifest-loading).

## Where the work is

In the Angular checkout, the branch `custom-elements-manifest-support-revised` holds the revision
as four commits on top of `551c446d98`, the `main` of angular/angular on 2026-11-12.

On 2026-11-14 it was force-pushed to the branch of the pull request,
`custom-elements-manifest-support` in the fork, and the description of the pull request was
rewritten. [Pushed to the pull request](#pushed-to-the-pull-request) has the details. The local
branch `custom-elements-manifest-support` still points at the original commit `aa4fd8f5f8`, which
is based on `860832591d`. Don't push from it.

| Commit       | Header                                                                               | Contents                                                                                         |
| ------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `168f06646b` | `feat(compiler): type-check web components via Custom Elements Manifests`            | The option, the loader, schema and type checks, diagnostics, the incremental cache, and the docs |
| `424119868d` | `feat(compiler): set the properties of custom elements by their declared names`      | Generated code, the runtime instructions, the linker, and their tests                            |
| `851afacd68` | `feat(language-service): use Custom Elements Manifests in completions and hovers`    | Completions, hovers, and the adapter                                                             |
| `11ca294181` | `feat(vscode-extension): update diagnostics when a Custom Elements Manifest changes` | The resource watchers, the session changes, and the tsconfig schema                              |

`pnpm ng-dev commit-message validate-range upstream/main custom-elements-manifest-support-revised`
accepts all four messages. `upstream/main` is a local ref at `551c446d98`. The checkout has no
remote for angular/angular, so I fetched `main` by URL.

Four backup branches keep earlier states. Delete them when you no longer need the comparisons.

| Branch                                                | Commit       | State                                                     |
| ----------------------------------------------------- | ------------ | --------------------------------------------------------- |
| `custom-elements-manifest-support-revised-v1`         | `f9510e71f7` | The first revision, which the first two reviews read      |
| `custom-elements-manifest-support-revised-pre-rebase` | `e942749ba9` | The revision with the review fixes, before the rebase     |
| `custom-elements-manifest-support-revised-pre-pass2`  | `f61027f1d9` | The rebased revision, which the second review pass read   |
| `custom-elements-manifest-support-revised-pre-dedupe` | `614aabf596` | The revision with the second-pass fixes, before change 22 |

`git range-diff 860832591d..custom-elements-manifest-support-revised-pre-rebase upstream/main..custom-elements-manifest-support-revised`
shows what the rebase changed in each commit.

The changes in this application are uncommitted: `README.md`, `package.json`, `regression/`, this
guide, and `src/app/review-claims/`.

## Run every check

Build Angular and install it here, as [the README](./README.md#build-and-install-the-angular-feature)
describes:

```bash
(cd ../angular && pnpm install --frozen-lockfile && pnpm build)
npm ci --force
```

Then run:

| Command                                                 | Expected result                                            |
| ------------------------------------------------------- | ---------------------------------------------------------- |
| `npm run test:regression`                               | `26/26 scenarios passed`                                   |
| `npm run test:claims`                                   | `2/2 documented limits hold`, and the coverage table below |
| `./node_modules/.bin/ngc -p tsconfig.app.json --noEmit` | Exit code 0 and 10 warnings: 9 `NG4015` and 1 `NG4011`     |
| `npm test -- --watch=false`                             | 4 files and 10 tests pass                                  |
| `npm run build`                                         | Succeeds, with the same 10 manifest warnings               |

Pass part of a scenario name to run one scenario, for example `npm run test:regression -- spectrum`.
Each scenario writes its project to `regression/.tmp/<name>` and removes it when every scenario
passes. To keep a project for inspection, make its scenario fail or copy its files from
[`regression/run.mjs`](./regression/run.mjs).

## Changes

Scenario names refer to [`regression/run.mjs`](./regression/run.mjs). Paths are in the Angular
checkout.

### 1. `CUSTOM_ELEMENTS_SCHEMA` allows undeclared properties again

**Before:** a manifest took precedence over the schema, so a binding to a property that the
manifest omitted was an `NG8002` error with no way to allow it short of `NO_ERRORS_SCHEMA`.

**Now:** on a manifest tag, a binding to an undeclared property is `NG8002` only without the schema.
The values of declared properties, attributes, and events are checked either way. The `NG8002`
message has a third hint that names the schema.

**Where:** `packages/compiler/src/schema/dom_element_schema_registry.ts` (`hasProperty`) and
`packages/compiler-cli/src/ngtsc/typecheck/src/dom.ts`.

**Check:** `schema-allows-undeclared-properties-on-manifest-tags`. By hand, add
`<sl-button [nope]="1"></sl-button>` to a template: `ngc` reports `NG8002` with three hints. Add
`schemas: [CUSTOM_ELEMENTS_SCHEMA]` to that component: the error goes away, and
`<sl-button [disabled]="'yes'">` still reports `TS2322`.

### 2. The element class supplies omitted members and unusable types

**Before:** Angular knew only the members that the manifest listed, and checked a value only when
the manifest's type text was usable. The published Spectrum button manifest rejected `disabled`,
`href`, `target`, `download`, `rel`, `size`, and `label` on `sp-button`, and didn't check
`[variant]`.

**Now:** when the manifest's package publishes TypeScript declarations for the element class:

- The public writable properties of the class are known properties. Methods, read-only members,
  accessors without a setter, and names that start with an underscore are excluded. A field that the
  manifest declares `readonly`, `private`, `protected`, or `static` stays unbindable.
- A manifest property without a usable type is checked as an assignment to the member of the class.
  The attribute that the manifest links to the property is checked against the values that the
  member accepts, when they are a union of string literals.
- A usable manifest type still takes precedence.
- A property whose type the class provides produces no `NG4011` or `NG4013` warning.
- The Language Service doesn't suggest properties that only the class declares.

**Where:** `packages/compiler-cli/src/ngtsc/custom_elements_manifest/src/element_class.ts` (new),
`type_program.ts`, `type_resolver.ts` (`projectSchemas`), and `manifest_members.ts` in the same
directory. The flag for class-only properties is `fromElementClass` in
`packages/compiler/src/schema/custom_elements_manifest_schema.ts`.

**Check:** `element-class-adds-members-and-types` uses a fixture package, and
`spectrum-button-inherits-members-from-its-class` uses the published Spectrum manifest. In
`npm run test:claims`, the `type-coverage` rows show a `class type` and a `class-only` count for each
manifest.

**Check in the editor:** on `<sl-button [`, completions list `variant` and the other manifest
properties, and don't list `hasUpdated` or `isUpdatePending`, which only the Lit base class declares.
Binding `[hasUpdated]="true"` is not an error. I did not run this check.

**Known limits:**

- When TypeScript can't resolve the type of a class member, the binding is not checked. See
  [fix 12](#12-a-class-member-with-an-unresolved-type-keeps-the-manifests-warning).
- The class applies only when the manifest entry names a package and the class resolves, as for
  local references. In this application that is 408 of 693 elements. The others keep the member list
  of their manifest, which is what change 1 is for.
- Events have no class fallback.

### 3. Standard library types and references without offsets

**Before:** every name in a type needed a `type.references` entry, including `CustomEvent`, and a
reference without `start` and `end` had to name the whole type text. UI5 typed 0 of 188 events.

**Now:**

- A name without a reference is accepted when a default library file of the project, such as
  `lib.dom.d.ts`, declares a global type with that name. Other global types still need
  `package: "global:"`.
- A reference without offsets applies to every occurrence of its name. References without offsets
  that give different sources for one name make the type unusable.
- Only the name of a type can go without a reference. Method names and index signature parameters
  can't, so function-like syntax is still rejected.

**Where:** `check_type.ts` (`computeCheckType`, `findReferenceTarget`), `load_context.ts`
(`libraryTypeIsAvailable`), and `type_resolver.ts` in
`packages/compiler-cli/src/ngtsc/custom_elements_manifest/src`.

**Check:** `standard-library-types-need-no-reference` and `ui5-events-are-typed`. By hand, in a
template that uses UI5, write `<ui5-list (selection-change)="x = $event.detail.selectedItems">` with
`x = 0`: `ngc` reports `TS2322`.

**Risk to review:** a name without a reference always means the standard library type. A library
that names its own type `Selection` or `CloseEvent` and omits the reference is checked against the
DOM type. The Angular documentation says so, and the fix is a corrected manifest listed first.

### 4. A rebuild reuses the manifest load result

**Before:** only the Language Service supplied a cache. The 17 manifests of this application added
about 1.4 s to a fresh build and to every rebuild.

**Now:** every `NgCompiler` keeps its load result and hands it to the compiler of the next
incremental build through the compilation ticket. The loader reuses it when the files it depends on
are unchanged. The Language Service uses the same path, and its adapter hook is gone.

Measured here, as the median of five builds:

| Build                    | Before | Now              |
| ------------------------ | ------ | ---------------- |
| Fresh                    | +1.4 s | +1.2 s           |
| Rebuild, nothing changed | +1.5 s | +0.04 to +0.09 s |

Until [change 22](#22-each-distinct-manifest-type-is-validated-once) a fresh build cost +1.7 s,
more than before the revision, because Angular now validates more types and reads the element
classes. The rebuild figure is from five runs with `sha-963d1b8`, the build before the commit
messages changed, which gave 43 to 91 ms. Eight
runs with `sha-614aabf` gave 36 to 77 ms, and change 22 does not touch the path that a rebuild
takes.

**Where:** `packages/compiler-cli/src/ngtsc/core/src/compiler.ts` (`customElementsManifestCache` on
`NgCompiler` and on the tickets) and `custom_elements_manifest/src/loader.ts` (`storeCacheEntry`,
`readValidCacheEntry`, `groupMissingPaths`).

**Check:** `rebuild-reuses-manifest-load` prints both numbers and fails when a rebuild costs more
than a quarter of a fresh load. `rebuild-after-global-type-added` and
`rebuild-after-package-declaration-fixed` show that a reused result is still dropped when a file it
depends on changes.

**Known limit:** Angular can't reuse the result when the build tool resolves modules itself. The
Angular CLI does that for projects that use `fileReplacements`, so those rebuilds still reload the
manifests. This limit was already in the loader.

**Check with the CLI:** run `npm start`, edit a template, and compare the rebuild time with the
`aa4fd8f` build. I did not run this check.

### 5. One warning for each dependency manifest

**Before:** each manifest reported one warning for each kind of problem, with examples. This
application printed 20 warnings, all about files in `node_modules`.

**Now:** in the default `summary` mode, a manifest in `node_modules` reports one `NG4015` warning with
the number of problems of each kind:

```text
NG4015: Custom Elements Manifest '@cds/core' ('…/custom-elements.json'): this dependency's manifest
has 291 problems (223 unusable types, 68 unresolved type references) that limit template checks.
Angular skips only the affected checks. To list each one, set
"customElementsManifestsDiagnostics": "verbose" in angularCompilerOptions.
```

A manifest of the application keeps one warning for each kind, with examples. A manifest with a
single problem reports that problem itself. `verbose` mode is unchanged.

**Where:** `custom_elements_manifest/src/manifest_diagnostics.ts` (`declarationWarningDiagnostics`),
and `ErrorCode.CONFIG_CUSTOM_ELEMENTS_MANIFEST_DEPENDENCY_PROBLEMS` in
`packages/compiler-cli/src/ngtsc/diagnostics/src/error_code.ts`.

**Check:** `dependency-manifest-warnings-are-summarized` and `demo-app-diagnostics-baseline`. By
hand, run `ngc` and read the 10 warnings, then set
`"customElementsManifestsDiagnostics": "verbose"` in `tsconfig.json` and run it again for 1,068.

### 6. `[readonly]` is checked against a manifest property `readOnly`

**Before:** when a manifest declared only `readOnly`, `[readonly]` passed the name check through
Angular's DOM mapping, but its value wasn't checked.

**Now:** the value check uses the same property name as the name check and the generated code.

**Where:** `packages/compiler/src/typecheck/ops/inputs.ts`.

**Check:** `value-check-follows-property-name-mapping`.

### 7. Exact property names: documented difference between AOT and JIT

No behavior changed. The Angular documentation now states that a template compiled at runtime sets
`readOnly` where the ahead-of-time compiled template sets a declared `readonly`, and names the six
affected property names.

**Check:** `runtime-property-name-depends-on-config` in `npm run test:claims`, and
[`exact-property-names.spec.ts`](./src/app/review-claims/exact-property-names.spec.ts) in `npm test`.

### 8. Changes that affected projects without manifests

- The span that the pull request added to every interpolation in type-check blocks is removed, and
  the four `span_comments_spec.ts` expectations are back to their original text. No manifest test
  needed it.
- The two formatting-only hunks, in `incremental/src/state.ts` and
  `core/src/render3/interfaces/i18n.ts`, are reverted. The one in `state.ts` is back since
  [change 23](#23-two-files-did-not-pass-the-format-check), because the format check requires it.
- `normalizeTagName` still lowercases only ASCII letters. Without a manifest this has no observable
  effect, because no built-in tag has other letters.
- The VS Code server changes are unchanged: it still publishes compiler option diagnostics on every
  project's `tsconfig.json`, and still ignores a `didChange` notification whose version isn't newer.
  They are in their own commit with both effects named in the message.

### 9. Tests

- `loader_spec.ts`: four summary tests became one table-driven test and one test of the fallbacks.
  New tests cover the element class, standard library types, the dependency summary, and a missing
  package that is installed later.
- `type_validation_spec.ts`: two tests that counted host reads became one test of the results.
- `template_typecheck_spec.ts`: the tests of generated property names moved to
  `custom_elements_manifest_property_names_spec.ts`. The translated-interpolation test is removed,
  because the `exact_property_names` compliance golden covers it.
- `compiler_spec.ts`: a new test covers reuse of the manifests across incremental compilations.

The cache tests and the message-wording assertions are otherwise unchanged.

## Fixes after the review of the revision

Two reviews read the first revision, `f9510e71f7`. One reproduced four defects with a script, and
the other suggested three cleanups and listed limits. Changes 10 to 14 fix what they found, change
15 lists the cleanups, and the last part lists what I checked and left unchanged.

### 10. A binding to a class member is checked as an assignment

**Review finding:** for `get value(): string | number; set value(v: string)`, `[value]="123"` passed,
because the binding was checked against the getter's type.

**Before:** a class-backed property had the check type `Class["name"]`, which is the type that
reading the property returns. A setter that accepted more than the getter returned turned the check
off, and a setter that accepted less let wrong values through.

**Now:** the property carries the type of the class in a new schema field, `classCheckType`, and the
type-check block assigns the value to the member: `var _t1 = null! as (Class); _t1["name"] = value;`.
TypeScript applies the type that the setter accepts. A linked attribute takes its string literal
values from the same type.

**Where:** `packages/compiler/src/schema/custom_elements_manifest_schema.ts` (`classCheckType`),
`packages/compiler/src/typecheck/ops/inputs.ts` (`emitCheckedAssignment`), and
`custom_elements_manifest/src/type_resolver.ts` (`propertyType`, `attributeType`).

**Check:** `class-member-checks-apply-the-setter-type`. In `npm run test:claims`,
`class-member-assignments-fail-open` shows the TypeScript behavior that the assignment relies on.

### 11. An `HTMLElement` property that the class declares again is known

**Review finding:** a class that declares `popover: 'auto' | 'manual' | null` still got `NG8002` for
`[popover]`, because Angular's DOM schema has no `popover`. A class that narrows `dir` to
`'ltr' | 'rtl'` accepted any string.

**Before:** every name that TypeScript's `HTMLElement` declares was left to the DOM schema, even
when the class declared it again.

**Now:** only the members that the class inherits from `HTMLElement` unchanged are left to the DOM
schema. A member that the class or one of its base classes declares again is a property of the
element, checked against the class.

**Where:** `custom_elements_manifest/src/element_class.ts` (`ownNames`,
`isDeclaredOnlyByHTMLElement`) and `type_program.ts`.

**Check:** `class-redeclared-dom-properties-are-known`. In this application the count of properties
known only from the class went from 1,245 to 1,365. Since the rebase the scenario uses `role`,
because `main` added `popover` to the DOM schema.

### 12. A class member with an unresolved type keeps the manifest's warning

**Review finding:** when the declaration of a class member imports a type from a package that is
not installed, TypeScript treats the type as `any`. Angular used the member anyway, accepted every
value, and dropped the warning about the manifest's own unusable type.

**Now:** a class member supplies a type only when every type that its declaration names resolves,
including the names inside type aliases that it uses. Otherwise the binding stays unchecked and the
`NG4013` or `NG4011` warning about the manifest's type is reported as before.

**Where:** `custom_elements_manifest/src/element_class.ts` (`namesUnresolvedType`, `resolves`).

**Check:** `unresolved-class-member-type-keeps-the-manifest-warning`.

**Known limits:**

- The check reads declarations and resolves names. It does not compute the member's type, because
  that took 2 s for a single type in this application: Calcite's `IconName`, a union computed from
  the keys of its icon set. It follows type aliases, `import()` types, and the type arguments of
  base classes ([changes 16 and 17](#fixes-after-the-second-review-pass)). It does not look inside
  an interface or class that the type names, so an unresolved type of one of their members is
  not detected.
- A property that only the class declares has no manifest type to warn about. With an unresolved
  type it is known and unchecked, without a warning.

### 13. A rebuild notices an installed package that a class imports

**Review finding:** with an element class that extends a class from a package that is not
installed, installing the package had no effect until a fresh build. The incremental build reused
the cached manifests and still reported `NG8002` for the inherited properties.

**Cause:** TypeScript looks up no file inside a directory that does not exist, so the cache had
recorded nothing about `node_modules/<package>`.

**Now:** the loader records the directories that type validation asked for and did not find. A
cached result is dropped when one of them exists.

**Where:** `custom_elements_manifest/src/type_host.ts` (`directoryExists`), `load_context.ts`
(`missingDirectories`), and `loader.ts` (`groupMissingPaths`).

**Check:** `rebuild-notices-an-installed-class-dependency`.

### 14. A type declared in a component file can't replace a standard type

**Review finding (listed as a limit):** the names that a manifest uses without a reference were
written into type-check blocks as they are. Angular writes the type-check block of a component
class that is not exported into the component's file. A type with the same name in that file, such
as the `Event` that `@angular/router` exports, then replaced the standard type.

I reproduced this as false errors on a valid template: `TS2741` for a property typed `Date` and
`TS2345` for an event typed `CustomEvent<string>`, in a file that declares its own `Date` and
`CustomEvent`.

**Now:** a global name in a check type is written as `globalThis.<Name>`. This applies to names
without a reference and to `global:` references. The syntax rules are still checked on the text
without the prefix, so the rule against qualified names in a manifest's type text is unchanged.

A type that names a global that does not exist is no longer type-checked during loading. It was
rejected either way, and TypeScript searches every global name for a spelling suggestion when a
`globalThis.<Name>` type is missing, which added 1.5 s to a load here.

**Where:** `custom_elements_manifest/src/check_type.ts` (`computeCheckType`) and `type_resolver.ts`
(`resolveTypeReferences`).

**Check:** `global-types-survive-local-declarations`.

### 15. Cleanups

- `freshCompilationTicket` takes the manifest cache as an optional last parameter, and
  `incrementalFromCompilerTicket` calls it instead of building the ticket itself
  (`packages/compiler-cli/src/ngtsc/core/src/compiler.ts`).
- The redundant condition in `storeCacheEntry` is simplified (`loader.ts`).
- The Angular documentation says under "Generated code" that a library update that adds a public
  property to an element class can change the property that Angular sets.

### Checked and left unchanged

- **Failed lookups recorded as missing files.** A review suggested that a path in TypeScript's
  failed lookups can exist, which would drop the cache on every rebuild. In this application the
  loader records 26,470 missing files and none of them exists, and the seven rebuilds of the
  measurement all reused the cached result. I found no TypeScript code path that reports an
  existing file as a failed lookup.
- **Test trimming.** Still limited, as [change 9](#9-tests) says.

## Rebase onto main

The branch was rebased from `860832591d` onto `551c446d98`, 703 commits later. `main` is now
version `22.4.0-next.0`, and `22.3.0` is at `rc.0`, so this feature can first ship in `22.4.0`.

### Minimum version

A partial declaration with `customElementPropertyNames` now has `minVersion: "22.4.0"`, in place of
`22.3.0`. This changed `packages/compiler/src/render3/partial/component.ts`,
`custom_elements_manifest_property_names_spec.ts`, the golden partial file, the sentence in the
Angular documentation, and the message of the second commit.

**Check:** `partial-declaration-requires-linker-22.4`.

### Conflicts

| File                                                                                         | Resolution                                                                                                                                              |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `adev/src/content/tools/cli/template-typecheck.md`                                           | `main` split the table of strictness flags in two. Kept its tables and added our sentence about manifest events to the `strictUnclaimedEventNames` row. |
| `public_options.ts`, `ngtsc/core/src/compiler.ts`, `typecheck/testing/index.ts`              | `main` added `strictNgTemplateTypes` in the same places. Kept both options.                                                                             |
| `typecheck/src/context.ts`, `compiler/src/typecheck/ops/inputs.ts`, `test/ngtsc/hmr_spec.ts` | Import lists. Kept both sides, without the selectorless types that `main` removed.                                                                      |
| `typecheck/src/dom.ts`                                                                       | `main` reports `NG8002` with the tag name without its namespace. Our hint for manifest tags comes before that branch.                                   |
| `typecheck/test/type_check_block_spec.ts`                                                    | `main` moved these tests to `packages/compiler/test/typecheck`. Our 12 tests moved there.                                                               |

The third and fourth commits applied without conflicts.

### Changes that main required

- **Full-file compliance goldens.** `main` compares the whole generated file. `test.js` and
  `test.local.js` of the `exact_property_names` case went from 102 lines each to 386 and 391.
- **The compiler preprocessor.** `main` has a prototype preprocessor in
  `packages/compiler-cli/preprocessor` and runs the shared test suites against it. It doesn't read
  manifests. The 70 specs of this feature in the shared suites are listed in
  `ngp_known_failures.ts`. For the compliance case, the list of known compliance failures is back,
  as `main` had it until it became empty. The rebase also added two lines to the preprocessor's
  type-check configs, which [change 21](#21-the-branch-no-longer-changes-the-preprocessor-package)
  removed again.
- **`popover`.** `main` added `popover` to the DOM schema. The test of
  [fix 11](#11-an-htmlelement-property-that-the-class-declares-again-is-known) and the scenario
  `class-redeclared-dom-properties-are-known` now use `role`, which the schema still lacks.

### Size

Against its base, the branch went from 113 files and +15,961 / −234 lines to 119 files and
+16,628 / −225. The goldens account for 573 of the 667 added lines, and the list of known failures
for 94.

## Fixes after the second review pass

Three reviews read the rebased revision, `f61027f1d9`. All three found that a class member typed
`import("…").Name` was trusted when the module exists and `Name` does not. The others are from one
review each. I reproduced each finding with this application's build before changing the code, and
the last part lists what I checked and left unchanged.

All of the changes are in the first commit.

### 16. An `import()` type that names a missing export keeps the manifest's warning

**Review finding:** for a member typed `import("./types").Missing`, where the module exists but
does not export `Missing`, TypeScript treats the type as `any`. Angular used the member, accepted
every value, and dropped the warning about the manifest's type. `typeof import("./types").missing`
behaved the same way. Declaration files that `tsc` writes use this form for types of other files.

**Cause:** [fix 12](#12-a-class-member-with-an-unresolved-type-keeps-the-manifests-warning) checked
that the module of an `import()` type resolves, but not the name after it.

**Now:** the name is looked up among the exports of the module, through namespaces and re-exports,
and then checked like any other name. The lookup does not ask TypeScript for the symbol at the
name, because TypeScript computes the type of the whole `import()` type to answer that, which is
the cost that fix 12 avoids.

**Where:** `custom_elements_manifest/src/element_class.ts` (`importResolves`).

**Check:** `import-type-naming-a-missing-export-keeps-the-manifest-warning`.

### 17. An unresolved type argument of a base class keeps the manifest's warning

**Review finding:** with `class Base<T> { value: T }` and an element class that extends
`Base<Missing>`, the declaration of `value` names only `T`, which resolves. The type that the
element class passes for `T` did not.

**Now:** when a member's type names a type parameter of a class, Angular checks the type arguments
in the `extends` clauses of the element class and its base classes, and the defaults of the type
parameters that get no argument. If one of them names an unresolved type, the members that use a
class type parameter supply no type. Members that don't use one are unaffected.

**Where:** `custom_elements_manifest/src/element_class.ts` (`heritageNamesUnresolvedType`).

**Check:** `unresolved-type-argument-keeps-the-manifest-warning`.

**Known limit:** the check does not track which type parameter received the unresolved type. One
unresolved argument turns off the class type of every member that uses any class type parameter.

### 18. A class member typed `any` keeps the manifest's warning

**Review finding:** a member without a type annotation counted as checkable. In a declaration file
its type is `any`.

**Now:** a class member supplies no type when its annotation is `any`, or when it has no annotation
and TypeScript infers `any`. An assignment to `any` checks nothing, so the warning about the
manifest's unusable type is worth keeping. A member without an annotation whose type TypeScript
infers from an initializer, as in a class that is compiled from source, still supplies its type.

**Where:** `custom_elements_manifest/src/element_class.ts` (`hasCheckType`, `writeTypeNodes`).

**Check:** `any-typed-class-member-keeps-the-manifest-warning`.

### 19. Static attribute values of an accessor on a generic base class are checked

**Review finding:** with `class Base<T> { get size(): T; set size(value: T) }` and an element class
that extends `Base<'small' | 'large'>`, `[size]="'huge'"` was reported and `size="huge"` was not.

**Cause:** the values of a linked attribute were read from the setter's annotation, which is `T`.
The property binding was already correct, because the type-check block assigns to the member.

**Now:** the values come from the type of the member on the element class, where `T` is replaced.
The setter's annotation is used only when it differs from the getter's.

**Where:** `custom_elements_manifest/src/element_class.ts` (`writeType`).

**Check:** `generic-accessor-checks-static-attribute-values`.

**Known limit:** for an accessor of a generic base class whose setter and getter have different
types, the attribute values are not checked. Property bindings are.

### 20. A local `HTMLElement` can't replace the global one

**Review finding:** for a class whose typings omit that it extends `HTMLElement`, Angular types a
local reference as the class combined with `HTMLElement`, and wrote that name without `globalThis`.
In a component file that declares its own `HTMLElement`, a valid template got `TS2339` for
`addEventListener` and `TS2345` where the reference was passed on. This is the same problem as
[fix 14](#14-a-type-declared-in-a-component-file-cant-replace-a-standard-type), in the one type
that the loader adds itself.

**Now:** the combined type is `(Class) & globalThis.HTMLElement`.

**Where:** `custom_elements_manifest/src/type_program.ts` (`elementCheckType`).

**Check:** `local-htmlelement-does-not-replace-the-global`.

### 21. The branch no longer changes the preprocessor package

**Review finding:** `TypeCheckingConfig.customElementsManifestIndex` was a required field, so the
two type-check configs in `packages/compiler-cli/preprocessor` had to set it to `null`. That
package's README says that pull requests for it from outside the Angular team will be closed.

**Now:** the field is optional, and the branch has no change under
`packages/compiler-cli/preprocessor`. The three test configs that set the field to `null` no longer
do. The known-failure entries stay, because they are in `file_system/testing`, and the shared
suites fail under the preprocessor without them.

**Where:** `packages/compiler/src/typecheck/api.ts`, and the two readers that compare with `null`
in `typecheck/src/checker.ts` and `compiler/src/typecheck/ops/inputs.ts`.

**Check:** `git diff upstream/main custom-elements-manifest-support-revised --stat -- packages/compiler-cli/preprocessor`
prints nothing, and the preprocessor targets in [Angular tests](#angular-tests) pass.

### Checked and left unchanged after the second pass

- **Completions for an `HTMLElement` property that the class declares again.** A review said that
  such a property is offered as `tabIndex` and that the `tabindex` spelling disappears. Angular
  lists `tabIndex` for every element, also without a manifest:
  `new DomElementSchemaRegistry().allKnownAttributesOfElement('div')` contains `tabIndex` and
  `className`, and neither `tabindex` nor `class`. The map that should turn property names into
  attribute names is built with its keys and values in the same order as its source, so it changes
  nothing. That is in `main` and not part of this branch.
- **`CUSTOM_ELEMENTS_SCHEMA` applies to every tag with a dash.** A component that needs the schema
  for one library gets no `NG8002` for a misspelled property of another. This follows the decision
  in [change 1](#1-custom_elements_schema-allows-undeclared-properties-again), and declared
  properties are still type-checked.
- **Test size.** Two of the reviews noted it again. Tests are 10,141 of the 16,850 added lines
  (60%). The largest blocks are `loader_spec.ts` (2,489 lines, about 640 of them cache tests),
  `template_typecheck_spec.ts` (1,509), `manifest_parser_spec.ts` (1,353), the two full-file
  compliance goldens that `main` requires (777), and `resource_watchers_spec.ts` (574). This pass
  added 105 lines of tests and put the `HTMLElement` check into an existing test. A larger cut
  means choosing which coverage to give up, so it is left for you to decide.

### Size after the second pass

The branch is 115 files and +16,850 / −225 lines against `main`, from 119 files and +16,628 / −225.
The fixes add 222 lines, of which 105 are tests, and four files are no longer touched.

## Faster manifest loading

After the second pass you asked why the manifests add 1.7 s to a fresh build, and whether a faster
path exists. Change 22 is the path that I measured and you approved. Change 23 is a formatting
problem that I found while making it. Both are in the first commit.

### 22. Each distinct manifest type is validated once

**Before:** the 17 manifests here declare 9,290 types, and only 910 of them are distinct. `boolean`
appears 2,664 times and `string` 1,699 times. Angular parsed each of them twice to check its
syntax. It then gave each usable one its own alias in the TypeScript program that type-checks
manifest types, which made 8,418 aliases.

**Now:**

- While Angular reads a manifest, it parses each distinct type text once. The parsed texts are
  released when the manifest is read.
- The program that type-checks manifest types has one alias for each distinct type, across all
  manifests. Here that is 916. Each member that uses the type gets the result, and a warning still
  names the member.
- The type of an element class and the same type on a member stay apart, because Angular reads the
  class members of the first only.

The result of a load is unchanged. Only the time is:

| Build                                  | Before, `sha-614aabf` | Now              |
| -------------------------------------- | --------------------- | ---------------- |
| Fresh, with the files already parsed   | +1.69 s               | +1.19 s          |
| Fresh, as the first build of a process | +1.96 s               | +1.51 s          |
| Rebuild, nothing changed               | +0.04 to +0.08 s      | +0.04 to +0.09 s |

The fresh figures are medians of three measurements with nothing else running. The first row is
what `rebuild-reuses-manifest-load` prints.

A project with one library gains less, because creating the second program has a fixed cost of
about 0.1 s. Configured alone, Shoelace went from 0.25 s to 0.22 s, UI5 from 0.40 s to 0.35 s, and
Calcite from 0.45 s to 0.33 s.

**Where:** `custom_elements_manifest/src/type_program.ts` (`inspectTypes`, `DistinctType`),
`type_text.ts` (`parseTypeText`), `check_type.ts` (`computeCheckType`), and `schema.ts`
(`ParseContext.parsedTypes`).

**Check:**

- `npm run test:regression -- rebuild-reuses` prints about 1,200 ms for a fresh build. With
  `sha-614aabf` it printed about 1,700 ms.
- `npm run test:claims -- type-coverage` now ends with a fingerprint of every schema and every
  verbose warning of the 17 manifests. On this machine it is `3c33912fafe1ba76` with both builds.
  To print it for the old build, check out `custom-elements-manifest-support-revised-pre-dedupe`
  in `../angular`, run `pnpm build`, and run `npm ci --force` here.
- The other results in [Run every check](#run-every-check) are the same as before.
- In `loader_spec.ts`, "should read the element class when a member has the same type" fails when
  an element class and a member share one result. I made that change temporarily to confirm it.

**Not done:** Angular still validates every element of every configured manifest. This application
uses 35 of the 693. Validating only those took +0.4 s in a prototype, but it means loading names
first and types after the templates are parsed, which complicates the cache and the Language
Service. I left it for a follow-up.

### 23. Two files did not pass the format check

**Found:** CI runs `pnpm ng-dev format changed --check` on every file that a pull request changes.
On the branch it failed for two files:

- `incremental/src/state.ts`. The formatter rewrites a union type at the end of the file, in lines
  that `main` has and the branch does not otherwise change. The original pull request included
  that rewrite. The first revision dropped it.
- `custom_elements_manifest/src/manifest_members.ts`. One destructuring assignment from the first
  revision was wrapped differently from what the formatter writes.

I had not run the format check in the earlier passes.

**Now:** both files are formatted, and the check passes for all 115 files of the branch.

**Check:** in `../angular`, `pnpm ng-dev format changed --check upstream/main` reports that all
files are correctly formatted.

### Size after this change

The branch is 115 files and +16,910 / −228 lines against `main`, from +16,850 / −225. Of the 57
net lines, 37 are the source of change 22, 18 are its test, and 2 are the formatting.

## Pushed to the pull request

On 2026-11-14 you asked for the force push and the new description.

- **Push.** `custom-elements-manifest-support-revised` is now the head of
  [angular/angular#69957](https://github.com/angular/angular/pull/69957), as `11ca294181`. The pull
  request shows four commits, 115 files, and +16,910 / −228 lines, and GitHub reports no conflict
  with `main`.
- **Commit messages.** The first push failed the `cla/google` check, because each commit message
  ended with a `Co-Authored-By` line for Claude and Google's check requires a signed agreement from
  every listed co-author. You said the commits should not have a co-author, so I removed the line
  from the four messages and pushed again. The trees are identical, which is why the commit IDs in
  this guide changed without new test runs. `cla/google` passes.
- **Description.** It is rewritten for the current design and is about 6,700 characters shorter.
  `gh pr edit` fails with an error about classic projects, so I used
  `gh api -X PATCH repos/angular/angular/pulls/69957 -F body=@<file>`.
- **This application.** Its changes were committed on 2026-12-29, after the pull request was closed.

## Coverage of the configured manifests

From `npm run test:claims -- type-coverage`, which gives the same numbers before and after
[change 22](#22-each-distinct-manifest-type-is-validated-once):

| Measure                                   | Before         | Now            |
| ----------------------------------------- | -------------- | -------------- |
| Manifest properties that are type-checked | 3,521 of 4,590 | 4,258 of 4,590 |
| of which through the element class        | 0              | 599            |
| Properties known only from the class      | 0              | 1,365          |
| Events with a typed `$event`              | 200 of 710     | 420 of 710     |
| Warnings in a default build               | 20             | 10             |

The 332 properties that are still unchecked are in Clarity, Fluent UI, Nord, and PatternFly, whose
element classes Angular can't read from the manifest.

## Angular tests

On the tip of `custom-elements-manifest-support-revised` (`11ca294181`), these targets pass:

```text
//packages/compiler/test:test
//packages/compiler/test/typecheck:test
//packages/compiler-cli:compiler_options_api
//packages/compiler-cli:error_code_api
//packages/compiler-cli/linker/test:test
//packages/compiler-cli/linker/babel/test:test
//packages/compiler-cli/src/ngtsc/core/test:test
//packages/compiler-cli/src/ngtsc/custom_elements_manifest/test:test
//packages/compiler-cli/src/ngtsc/incremental/test:test
//packages/compiler-cli/src/ngtsc/typecheck/test:test
//packages/compiler-cli/test/compliance/declaration-only:declaration-only
//packages/compiler-cli/test/compliance/full:full
//packages/compiler-cli/test/compliance/linked:linked
//packages/compiler-cli/test/compliance/local:local
//packages/compiler-cli/test/compliance/test_cases:all
//packages/compiler-cli/test/ngtsc:ngtsc
//packages/core/test/render3:render3
//packages/language-service/test:test
//packages/language-service/test/legacy:legacy
//vscode-ng-language-service/integration/lsp:test
//vscode-ng-language-service/server/src/tests:test
```

So do the targets that run the shared suites against the preprocessor:

```text
//packages/compiler-cli/preprocessor:all
//packages/compiler-cli/src/ngtsc/core/test:test_ngp
//packages/compiler-cli/src/ngtsc/typecheck/test:test_ngp
//packages/compiler-cli/test/compliance/codegen:codegen_ngp
//packages/compiler-cli/test/compliance/declaration-only:declaration-only_ngp
//packages/compiler-cli/test/compliance/full:full_ngp
//packages/compiler-cli/test/compliance/local:local_ngp
//packages/compiler-cli/test/ngtsc:ngtsc_ngp
```

The first three commits were also checked out and tested on their own. All pass.

| Commit       | Targets                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------- |
| `168f06646b` | Both lists without the four editor targets                                                   |
| `424119868d` | Both lists without the four editor targets, and `//packages/language-service/test:test`      |
| `851afacd68` | The two `//packages/language-service` targets and `//packages/compiler-cli/test/ngtsc:ngtsc` |

The sweeps ran on the commits `b52ed0ba63`, `49f3c61155`, `854a7d1dbf`, and `963d1b8f58`. The
commits in the table have the same trees and differ only in their messages, as
[Pushed to the pull request](#pushed-to-the-pull-request) explains.

Run these sweeps on their own. This machine has 31 GB of memory, and a sweep that ran beside
`npm run build` and the scenarios here filled it: five targets timed out or failed without a defect
in the code, and passed when run alone. `pnpm bazel shutdown` between sweeps releases the memory.

## What I did not verify

- Language Service behavior in VS Code, including completions for class-only properties.
- `npm start` rebuild times with the Angular CLI.
- The three routes in a browser.
