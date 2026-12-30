import { CUSTOM_ELEMENTS_SCHEMA, ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';

/**
 * Reproduces a finding of the 2026-11-10 design review: the property that `[readonly]` sets on a
 * manifest-declared element depends on how the template was compiled. Shoelace's manifest declares
 * the lowercase `readonly` property of `sl-input`, so the ahead-of-time compiled template sets it
 * exactly, while a template compiled at runtime applies Angular's DOM mapping to `readOnly`.
 *
 * The stand-in element records which property was set. It replaces the real `sl-input`, which this
 * file does not import.
 */
const assigned: string[] = [];

class RecordingInput extends HTMLElement {
  set readonly(_value: boolean) {
    assigned.push('readonly');
  }

  set readOnly(_value: boolean) {
    assigned.push('readOnly');
  }
}

const TEMPLATE = '<sl-input [readonly]="true"></sl-input>';

@Component({
  selector: 'app-readonly-host',
  template: TEMPLATE,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class ReadonlyHost {}

describe('exact manifest property names', () => {
  beforeAll(() => {
    if (customElements.get('sl-input') === undefined) {
      customElements.define('sl-input', RecordingInput);
    }
  });

  beforeEach(() => {
    assigned.length = 0;
  });

  it('sets the manifest property from a template compiled ahead of time', async () => {
    const fixture = TestBed.createComponent(ReadonlyHost);
    await fixture.whenStable();

    expect(assigned).toEqual(['readonly']);
  });

  it('sets the DOM-mapped property from the same template compiled at runtime', async () => {
    TestBed.overrideComponent(ReadonlyHost, {
      set: { template: TEMPLATE, schemas: [CUSTOM_ELEMENTS_SCHEMA] },
    });
    const fixture = TestBed.createComponent(ReadonlyHost);
    await fixture.whenStable();

    expect(assigned).toEqual(['readOnly']);
  });
});
