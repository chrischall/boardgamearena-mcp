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

  it('decodes character references once: numeric and named, a double-escaped one keeps one level', () => {
    expect(wikiToText('Tom&#39;s &quot;car&quot; &lt;b&gt; &amp;lt;').text).toBe('Tom\'s "car" <b> &lt;');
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

describe('wikiToText on adversarial lines (the wiki is player-written)', () => {
  const fast = (label: string, wikitext: string) =>
    it(`${label} parses in under 100 ms`, () => {
      const t = performance.now();
      wikiToText(wikitext);
      expect(performance.now() - t).toBeLessThan(100);
    });
  fast('"==" + 20000 spaces + "x"', '==' + ' '.repeat(20000) + 'x');
  fast('"=" + 20000 spaces + "x"', '=' + ' '.repeat(20000) + 'x');
  fast('"[[" x 32000', '[['.repeat(32000));
  fast('"[//x" x 32000', '[//x'.repeat(32000));
  fast('"[//a " x 32000', '[//a '.repeat(32000));
  fast('"<a" x 32000', '<a'.repeat(32000));
  fast('"= a" + 20000 spaces + "b =" (a level-1 heading)', '= a' + ' '.repeat(20000) + 'b =');
  fast('a table cell of "a=b" x 32000', '|' + 'a=b'.repeat(32000));

  it('headings keep their meaning: the level is the shorter run of =, capped at 6', () => {
    expect(wikiToText('===A==').sections).toEqual([{ title: '=A', level: 2 }]);
    expect(wikiToText('== A ===').sections).toEqual([{ title: 'A =', level: 2 }]);
    expect(wikiToText('======== A ========').sections).toEqual([{ title: '== A ==', level: 6 }]);
    expect(wikiToText('==a==b==').sections).toEqual([{ title: 'a==b', level: 2 }]);
    expect(wikiToText('====').sections).toEqual([{ title: '', level: 2 }]);
    expect(wikiToText('===').sections).toEqual([{ title: '=', level: 1 }]);
    expect(wikiToText('= Top =').sections).toEqual([{ title: 'Top', level: 1 }]);
    expect(wikiToText('==').sections).toEqual([{ title: '', level: 1 }]);
    expect(wikiToText('=').sections).toEqual([]);
    expect(wikiToText(' == A ==').sections).toEqual([]);
  });
});
