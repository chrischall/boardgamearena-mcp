import { describe, expect, it } from 'vitest';
import { pickSection, wikiToText } from '../src/wiki.js';

// Synthetic wikitext in the shapes BGA's game-help pages use (headings, bold/italic,
// templates, file and page links, tables). Not copied page text.

describe('wikiToText', () => {
  it('turns headings into markdown and lists them as sections', () => {
    const { text, sections } = wikiToText('==Overview==\nRace cars.\n=== Setup ===\nDeal 7.\n');
    expect(text).toBe('## Overview\nRace cars.\n### Setup\nDeal 7.');
    expect(sections).toEqual([
      { title: 'Overview', level: 2 },
      { title: 'Setup', level: 3 },
    ]);
  });

  it('drops markup but keeps the words', () => {
    const { text } = wikiToText(
      "'''Bold''' and ''italic'' <u>under</u> [[File:car.png]] [[Gamehelpheat|the rules]] [[Plain]] [https://x.example/a a link] &nbsp;x<br>y",
    );
    expect(text).toBe('Bold and italic under  the rules Plain a link  x\ny');
  });

  it('a template becomes its last plain parameter (nested too)', () => {
    expect(wikiToText("3 x {{card|color=steelblue|'''4'''}}").text).toBe('3 x 4');
    expect(wikiToText('{{outer|{{inner|5}}}} {{icon|size=2}}').text).toBe('5');
  });

  it('a table becomes one line per row, cells joined', () => {
    const { text } = wikiToText(
      '{| class="wikitable"\n|+ Steps\n|-\n! Step !! Status\n|-\n| Shift || \n|-\n| style="x" | React || Situational\n|}',
    );
    expect(text).toBe('Steps\nStep | Status\nShift\nReact | Situational');
  });
});

describe('pickSection', () => {
  const { text } = wikiToText('==A==\na\n===A1===\na1\n==B==\nb\n');
  it('returns a heading with its subsections, up to the next heading of its level', () => {
    expect(pickSection(text, 'a')).toBe('## A\na\n### A1\na1');
    expect(pickSection(text, 'A1')).toBe('### A1\na1');
  });
  it('undefined when no heading matches', () => {
    expect(pickSection(text, 'zzz')).toBeUndefined();
  });
});
